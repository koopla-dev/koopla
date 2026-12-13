package webhook

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/callsig"
)

// notificationMessage is NotificationMessage in hub-api.schema.json.
type notificationMessage struct {
	Type      string          `json:"type"`
	Timestamp string          `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

// Notifier sends a webhook channel's notifications: a Standard Webhooks
// message {type, timestamp, data}, signed with the call key and the endpoint
// id koopla:notifications, so it can't pass as a call to an app or as an
// audit entry (ADR-0037 §6). It implements core.NotificationSender, and
// sends through the same egress client as the audit sender.
type Notifier struct{ s *Sender }

// NewNotifier returns a Notifier with the options of a Sender.
func NewNotifier(opts Options) *Notifier { return &Notifier{s: New(opts)} }

// Send posts n to the target's URL. Any 2xx is success. It fails as Sender.Send
// does: with a *domain.WebhookError, or with an error wrapping
// domain.ErrURLNotAllowed.
func (n *Notifier) Send(ctx context.Context, to domain.NotificationTarget, notification domain.Notification) error {
	data, err := notification.WebhookData(to.Hub, to.PublicURL)
	if err != nil {
		return fmt.Errorf("webhook: encode the notification: %w", err)
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err = enc.Encode(notificationMessage{
		Type: "notification." + string(notification.Kind), Timestamp: domain.FormatAuditTime(notification.At), Data: data,
	})
	if err != nil {
		return fmt.Errorf("webhook: encode the message: %w", err)
	}
	body := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	signed, err := callsig.Sign(n.s.key, domain.NotificationWebhookEndpoint, string(notification.ID), n.s.now(), body)
	if err != nil {
		return fmt.Errorf("webhook: sign the message: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, to.URL.Reveal(), bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%w: %w", domain.ErrURLNotAllowed, err)
	}
	for name, values := range signed {
		req.Header[name] = values
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", n.s.userAgent)
	return n.s.do(ctx, req)
}

// do sends req and maps what comes back to the errors Send documents.
func (s *Sender) do(ctx context.Context, req *http.Request) error {
	resp, err := s.egress.Do(req)
	switch {
	case err == nil:
	case errors.Is(err, domain.ErrURLNotAllowed):
		return err
	case ctx.Err() != nil:
		return errors.Join(ctx.Err(), err)
	default:
		return &domain.WebhookError{Code: domain.WebhookUnreachable}
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, MaxResponseBytes))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return &domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: resp.StatusCode}
	}
	return nil
}
