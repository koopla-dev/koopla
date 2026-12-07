package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The audit webhook: where the hub streams new entries (ADR-0019 §8).

// AuditWebhookEndpoint is the endpoint id the hub signs webhook messages
// with. App ids can't hold a colon, so a signed audit message never passes
// as a call to an app.
const AuditWebhookEndpoint = "koopla:audit"

// AuditWebhook is the webhook's settings and how far it got. The zero value
// is a webhook that was never set.
type AuditWebhook struct {
	URL     string
	Enabled bool
	// SentSeq is the newest entry the receiver took, or the head when the
	// webhook was enabled. The next entry to send is SentSeq + 1.
	SentSeq    int64
	LastSentAt time.Time
	// FailingSince is when entry SentSeq + 1 first failed, and LastError
	// why it failed last. Both are unset while it hasn't failed.
	FailingSince time.Time
	LastError    *WebhookError
}

// AuditWebhookState is what the Audit page shows of the webhook.
type AuditWebhookState string

// The states.
const (
	WebhookOff     AuditWebhookState = "off"
	WebhookLive    AuditWebhookState = "live"
	WebhookFailing AuditWebhookState = "failing"
)

// State is off while the webhook isn't enabled, failing while its next
// entry fails, and live otherwise.
func (w AuditWebhook) State() AuditWebhookState {
	switch {
	case !w.Enabled:
		return WebhookOff
	case w.LastError != nil:
		return WebhookFailing
	default:
		return WebhookLive
	}
}

// Behind is how many entries up to head the receiver hasn't taken: 0 while
// the webhook is off.
func (w AuditWebhook) Behind(head AuditHead) int64 {
	if !w.Enabled {
		return 0
	}
	return max(head.Seq-w.SentSeq, 0)
}

// Configure returns the webhook with new settings. Enabling it, or changing
// its URL while enabled, starts it from head: the next entry it sends is
// the one after head, which is the settings.changed entry that made the
// change (ADR-0019 §8). Any change clears its progress's failure.
func (w AuditWebhook) Configure(rawURL string, enabled bool, head AuditHead) AuditWebhook {
	next := w
	if rawURL != "" {
		next.URL = rawURL
	}
	next.Enabled = enabled
	if enabled && (!w.Enabled || next.URL != w.URL) {
		next.SentSeq = head.Seq
		next.FailingSince, next.LastError = time.Time{}, nil
	}
	if !enabled {
		next.FailingSince, next.LastError = time.Time{}, nil
	}
	return next
}

// SameSettings reports whether two webhooks have the same URL and switch.
func (w AuditWebhook) SameSettings(o AuditWebhook) bool {
	return w.URL == o.URL && w.Enabled == o.Enabled
}

// WebhookErrorCode is why sending an entry to the webhook failed.
type WebhookErrorCode string

// The codes.
const (
	WebhookUnreachable   WebhookErrorCode = "unreachable"
	WebhookTimeout       WebhookErrorCode = "timeout"
	WebhookHTTPStatus    WebhookErrorCode = "http_status"
	WebhookURLNotAllowed WebhookErrorCode = "url_not_allowed"
)

// WebhookError is a failed send. HTTPStatus is set for WebhookHTTPStatus.
type WebhookError struct {
	Code       WebhookErrorCode
	HTTPStatus int
}

func (e *WebhookError) Error() string {
	if e.Code == WebhookHTTPStatus {
		return fmt.Sprintf("the webhook answered HTTP %d", e.HTTPStatus)
	}
	return "the webhook failed: " + string(e.Code)
}

// URLOrigin returns what an entry may record of a webhook URL: its scheme
// and host, then "/…", such as "https://logs.acme.io/…". A path, query or
// user info often holds a key, and entries are kept for good. raw is an
// absolute URL, as AuditWebhookRequest's pattern requires; anything else
// gives "…".
func URLOrigin(raw string) string {
	scheme, rest, ok := strings.Cut(raw, "://")
	if !ok || scheme == "" {
		return "…"
	}
	authority := rest
	if end := strings.IndexAny(rest, "/?#"); end >= 0 {
		authority = rest[:end]
	}
	if at := strings.LastIndex(authority, "@"); at >= 0 {
		authority = authority[at+1:]
	}
	if authority == "" {
		return "…"
	}
	return strings.ToLower(scheme) + "://" + strings.ToLower(authority) + "/…"
}

// AuditWebhookRequest is the body of PUT /api/v1/audit/webhook. URL is
// empty when the request leaves it out, which keeps the stored one.
type AuditWebhookRequest struct {
	URL     string
	Enabled bool
}

// InvalidWebhookError reports a webhook request that breaks
// AuditWebhookRequest in hub-api.schema.json, or that enables a webhook
// with no URL.
type InvalidWebhookError struct {
	Problems []validate.Problem
}

func (e *InvalidWebhookError) Error() string {
	return "webhook request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrWebhookNotJSON is returned when a webhook request is not one JSON
// value. Errors that match it also match validate.ErrNotJSON.
var ErrWebhookNotJSON = errors.New("the webhook request is not JSON")

// ParseAuditWebhookRequest checks the body of PUT /api/v1/audit/webhook
// against AuditWebhookRequest in hub-api.schema.json and decodes it. It
// returns an *InvalidWebhookError, or an error matching ErrWebhookNotJSON.
func ParseAuditWebhookRequest(doc []byte) (AuditWebhookRequest, error) {
	if err := validate.HubAPI("AuditWebhookRequest", doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return AuditWebhookRequest{}, &InvalidWebhookError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return AuditWebhookRequest{}, fmt.Errorf("%w: %w", ErrWebhookNotJSON, err)
		default:
			return AuditWebhookRequest{}, fmt.Errorf("check the webhook request: %w", err)
		}
	}
	var d struct {
		URL     string `json:"url"`
		Enabled bool   `json:"enabled"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return AuditWebhookRequest{}, fmt.Errorf("decode the webhook request: %w", err)
	}
	return AuditWebhookRequest(d), nil
}
