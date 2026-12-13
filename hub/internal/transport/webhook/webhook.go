// Package webhook posts the audit log's entries to the operator's webhook:
// one entry per request, in Standard Webhooks' payload shape, signed as the
// hub signs calls with the endpoint id koopla:audit (ADR-0019 §8). It
// implements core.AuditSender, and sends through transport/egress, so it
// reaches only the URLs calls may reach.
package webhook

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/spec/callsig"
)

// MaxResponseBytes is how much of a response the sender reads before it
// drops the connection: the answer's status is all it uses.
const MaxResponseBytes = 64 << 10

// Options configure a Sender.
type Options struct {
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// Egress sends the requests and decides which URLs the hub may reach.
	// Nil means egress.New with no options: http:// only to loopback.
	Egress *egress.Client
	// Key is the hub's call key, which signs every message. Send fails
	// without one.
	Key callsig.SecretKey
	// Now is the clock each message is signed at. Nil means time.Now.
	Now func() time.Time
}

// Sender posts entries to the audit webhook. It is safe for concurrent use.
type Sender struct {
	egress    *egress.Client
	userAgent string
	key       callsig.SecretKey
	now       func() time.Time
}

// New returns a Sender.
func New(opts Options) *Sender {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	out := opts.Egress
	if out == nil {
		out = egress.New(egress.Options{})
	}
	return &Sender{egress: out, userAgent: "koopla-hub/" + opts.Version, key: opts.Key, now: now}
}

// Send signs e and posts it to url. Any 2xx is success. It fails with a
// *domain.WebhookError for another status or a connection that fails, with
// an error wrapping domain.ErrURLNotAllowed for a URL the hub may not reach,
// and with ctx's error once ctx has ended. A message it can't build or sign
// is a bug in the hub, and comes back as a plain error.
func (s *Sender) Send(ctx context.Context, url string, e domain.AuditEntry) error {
	body, err := messageBody(e)
	if err != nil {
		return err
	}
	signed, err := callsig.Sign(s.key, domain.AuditWebhookEndpoint, string(e.ID), s.now(), body)
	if err != nil {
		return fmt.Errorf("webhook: sign the message: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("%w: %w", domain.ErrURLNotAllowed, err)
	}
	for name, values := range signed {
		req.Header[name] = values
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
	// The body is read so the connection can be kept, up to a limit, and
	// dropped. A failure to read it doesn't undo the status.
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, MaxResponseBytes))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return &domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: resp.StatusCode}
	}
	return nil
}

// message is AuditWebhookMessage in hub-api.schema.json.
type message struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Data      entry  `json:"data"`
}

// entry is AuditEntry in hub-api.schema.json. The webhook encodes it itself,
// as adapters never import each other's bodies.
type entry struct {
	Seq    int64           `json:"seq"`
	ID     string          `json:"id"`
	At     string          `json:"at"`
	Actor  string          `json:"actor"`
	Token  *string         `json:"token"`
	App    *string         `json:"app"`
	Apps   []string        `json:"apps"`
	Action string          `json:"action"`
	Kind   string          `json:"kind"`
	Detail json.RawMessage `json:"detail"`
	Prev   string          `json:"prev"`
	Hash   string          `json:"hash"`
	Member *entryMember    `json:"member"`
}

// entryMember is the member behind a member entry (ADR-0037 §7).
type entryMember struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

// messageBody encodes e as the message. Its detail is the stored object as
// it is, or null when the stored text is no longer a JSON object, as the
// API lists it (ADR-0019 §6).
func messageBody(e domain.AuditEntry) ([]byte, error) {
	at := domain.FormatAuditTime(e.At)
	data := entry{
		Seq: e.Seq, ID: string(e.ID), At: at, Actor: string(e.Actor), Apps: make([]string, len(e.Apps)),
		Action: string(e.Action), Kind: e.Action.Kind(), Detail: json.RawMessage("null"), Prev: e.Prev, Hash: e.Hash,
	}
	if e.Token != "" {
		token := string(e.Token)
		data.Token = &token
	}
	if e.App != "" {
		app := string(e.App)
		data.App = &app
	}
	for i, a := range e.Apps {
		data.Apps[i] = string(a)
	}
	if detail := e.ReadableDetail(); detail != nil {
		data.Detail = detail
	}
	if e.Member != nil {
		data.Member = &entryMember{ID: string(e.Member.ID), Name: e.Member.Name, Email: e.Member.Email}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(message{Type: "audit.entry", Timestamp: at, Data: data}); err != nil {
		return nil, fmt.Errorf("webhook: encode the message: %w", err)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}
