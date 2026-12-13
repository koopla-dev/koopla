// Package slack sends a Slack channel's notifications: one POST of
// {text, blocks} to an incoming webhook URL, which Mattermost and other
// compatible services take too (ADR-0038 §6). It implements
// core.NotificationSender, and sends through transport/egress, so it
// reaches only the URLs calls may reach.
package slack

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// MaxResponseBytes is how much of a response the sender reads before it
// drops the connection: the status is all it uses.
const MaxResponseBytes = 64 << 10

// Options configure a Sender.
type Options struct {
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// Egress sends the requests and decides which URLs the hub may reach.
	// Nil means egress.New with no options.
	Egress *egress.Client
}

// Sender posts notifications to Slack. It is safe for concurrent use.
type Sender struct {
	egress    *egress.Client
	userAgent string
}

// New returns a Sender.
func New(opts Options) *Sender {
	out := opts.Egress
	if out == nil {
		out = egress.New(egress.Options{})
	}
	return &Sender{egress: out, userAgent: "koopla-hub/" + opts.Version}
}

type text struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type block struct {
	Type     string `json:"type"`
	Text     *text  `json:"text,omitempty"`
	Elements []text `json:"elements,omitempty"`
}

type message struct {
	Text   string  `json:"text"`
	Blocks []block `json:"blocks"`
}

// body is the message for n: its short text, one section, and a context line
// naming the hub, with the link when there is one.
func body(to domain.NotificationTarget, n domain.Notification) ([]byte, error) {
	context := to.Hub
	if link := n.Link(to.PublicURL); link != "" {
		context += " · <" + link + "|" + n.LinkText() + ">"
	}
	msg := message{Text: n.Short(), Blocks: []block{
		{Type: "section", Text: &text{Type: "mrkdwn", Text: n.SlackSection()}},
		{Type: "context", Elements: []text{{Type: "mrkdwn", Text: context}}},
	}}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(msg); err != nil {
		return nil, fmt.Errorf("slack: encode the message: %w", err)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

// Send posts n to the target's URL. Any 2xx is success. It fails with a
// *domain.WebhookError for another status or a connection that fails, with
// an error wrapping domain.ErrURLNotAllowed for a URL the hub may not reach,
// and with ctx's error once ctx has ended.
func (s *Sender) Send(ctx context.Context, to domain.NotificationTarget, n domain.Notification) error {
	payload, err := body(to, n)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, to.URL.Reveal(), bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("%w: %w", domain.ErrURLNotAllowed, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", s.userAgent)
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
