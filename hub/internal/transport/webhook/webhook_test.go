package webhook_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/hub/internal/transport/webhook"
	"github.com/koopla-dev/koopla/spec/callsig"
	"github.com/koopla-dev/koopla/spec/validate"
)

// hubKey is the call key of the senders in these tests.
var hubKey = callsig.NewSecretKey([callsig.SeedSize]byte{7})

// sentAt is when the tests' senders sign.
var sentAt = time.Date(2026, 12, 7, 10, 12, 5, 0, time.UTC)

// entry is ADR-0019 §3's second entry.
//
//nolint:gosec // G101: made-up ids, not credentials
func entry() domain.AuditEntry {
	return domain.AuditEntry{
		Seq:    2,
		ID:     "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
		At:     time.Date(2026, 12, 7, 10, 12, 3, 114e6, time.UTC),
		Actor:  domain.AuditByOperator,
		Token:  "tok_9c1e4be27a10c9d3",
		Apps:   []domain.AppID{"crm", "invoicer", "notes", "shop"},
		Action: domain.AuditRuleApplied,
		Detail: []byte(`{"revision":8,"basedOn":7,"commit":"main@4f2a91c","added":["notify-on-refund"],"changed":["invoice-on-order","notes-to-crm"],"removed":["old-weekly-digest"],"unchanged":10}`),
		Prev:   "b5a553db83fedec5d921606fef7ac106de64b8e113fb761a8c4cf90b4f7bfa7f",
		Hash:   "2be9d3edca8a20877b38b1abdf5c586903f42ff24528f5cf68728ccc8bdfe23a",
	}
}

// receiver is an httptest server that answers every request with status,
// and keeps what it was sent.
type receiver struct {
	*httptest.Server
	hits   atomic.Int64
	header atomic.Pointer[http.Header]
	body   atomic.Pointer[[]byte]
}

func newReceiver(t *testing.T, status int) *receiver {
	t.Helper()
	r := &receiver{}
	r.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.hits.Add(1)
		body, _ := io.ReadAll(req.Body)
		r.header.Store(&req.Header)
		r.body.Store(&body)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, strings.Repeat("ok ", 30_000)) // past the 64 KiB the sender reads
	}))
	t.Cleanup(r.Close)
	return r
}

func newSender() *webhook.Sender {
	return webhook.New(webhook.Options{Version: "0.1.0", Key: hubKey, Now: func() time.Time { return sentAt }})
}

func send(t *testing.T, s *webhook.Sender, url string, e domain.AuditEntry) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	return s.Send(ctx, url, e)
}

// TestMessage pins the body and headers of ADR-0019 §8: Standard Webhooks'
// payload with the entry as data, which AuditWebhookMessage accepts.
func TestMessage(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	if err := send(t, newSender(), r.URL+"/koopla", entry()); err != nil {
		t.Fatal(err)
	}
	body := *r.body.Load()
	if err := validate.HubAPI("AuditWebhookMessage", body); err != nil {
		t.Errorf("the body breaks AuditWebhookMessage: %v\n%s", err, body)
	}
	want := `{"type":"audit.entry","timestamp":"2026-12-07T10:12:03.114Z","data":{"seq":2,"id":"aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",` +
		`"at":"2026-12-07T10:12:03.114Z","actor":"operator","token":"tok_9c1e4be27a10c9d3","app":null,"apps":["crm","invoicer","notes","shop"],` +
		`"action":"rule.applied","kind":"rule","detail":{"revision":8,"basedOn":7,"commit":"main@4f2a91c","added":["notify-on-refund"],` +
		`"changed":["invoice-on-order","notes-to-crm"],"removed":["old-weekly-digest"],"unchanged":10},` +
		`"prev":"b5a553db83fedec5d921606fef7ac106de64b8e113fb761a8c4cf90b4f7bfa7f","hash":"2be9d3edca8a20877b38b1abdf5c586903f42ff24528f5cf68728ccc8bdfe23a","member":null}}`
	if string(body) != want {
		t.Errorf("body:\n got %s\nwant %s", body, want)
	}
	header := *r.header.Load()
	for name, want := range map[string]string{
		"Content-Type":          "application/json",
		"User-Agent":            "koopla-hub/0.1.0",
		callsig.HeaderID:        "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
		callsig.HeaderTimestamp: strconv.FormatInt(sentAt.Unix(), 10),
	} {
		if got := header.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

// TestDetailThatIsNotAnObject: a stored detail that is no longer a JSON
// object goes as null, as the API lists it, so the body stays valid.
func TestDetailThatIsNotAnObject(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	e := entry()
	e.Detail = []byte(`{oops`)
	if err := send(t, newSender(), r.URL, e); err != nil {
		t.Fatal(err)
	}
	body := *r.body.Load()
	if !strings.Contains(string(body), `"detail":null`) || validate.HubAPI("AuditWebhookMessage", body) != nil {
		t.Errorf("body = %s, want a valid message with a null detail", body)
	}
}

// TestMemberEntryNamesTheMember: an entry made by a member carries who they
// are in data.member, which the hash doesn't cover (ADR-0038 §7).
func TestMemberEntryNamesTheMember(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	e := entry()
	e.Actor = domain.AuditByMember
	e.Member = &domain.AuditMember{ID: "mem_0123456789abcdef", Name: "Mira K.", Email: "mira@acme.io"}
	if err := send(t, newSender(), r.URL, e); err != nil {
		t.Fatal(err)
	}
	body := *r.body.Load()
	if err := validate.HubAPI("AuditWebhookMessage", body); err != nil {
		t.Errorf("the body breaks AuditWebhookMessage: %v\n%s", err, body)
	}
	if want := `"member":{"id":"mem_0123456789abcdef","name":"Mira K.","email":"mira@acme.io"}`; !strings.Contains(string(body), want) {
		t.Errorf("body = %s, want it to hold %s", body, want)
	}
}

// TestSignature: the receiver verifies a message with the hub's call key
// and the endpoint id koopla:audit, and it fails as a call to an app.
func TestSignature(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusNoContent)
	if err := send(t, newSender(), r.URL, entry()); err != nil {
		t.Fatal(err)
	}
	keys := []callsig.PublicKey{hubKey.PublicKey()}
	header, body := *r.header.Load(), *r.body.Load()
	if err := callsig.Verify(keys, domain.AuditWebhookEndpoint, header, body, sentAt); err != nil {
		t.Errorf("Verify(koopla:audit) = %v", err)
	}
	var invalid *callsig.VerifyError
	if err := callsig.Verify(keys, "shop", header, body, sentAt); !errors.As(err, &invalid) {
		t.Errorf("Verify(shop) = %v, want a *VerifyError", err)
	}
}

func TestAny2xxIsSuccess(t *testing.T) {
	t.Parallel()
	for _, status := range []int{http.StatusOK, http.StatusAccepted, http.StatusNoContent, 299} {
		if err := send(t, newSender(), newReceiver(t, status).URL, entry()); err != nil {
			t.Errorf("status %d: %v", status, err)
		}
	}
}

func TestOtherStatuses(t *testing.T) {
	t.Parallel()
	for _, status := range []int{http.StatusNotModified, http.StatusBadRequest, http.StatusUnauthorized, http.StatusNotFound, http.StatusServiceUnavailable} {
		err := send(t, newSender(), newReceiver(t, status).URL, entry())
		var failed *domain.WebhookError
		if !errors.As(err, &failed) || failed.Code != domain.WebhookHTTPStatus || failed.HTTPStatus != status {
			t.Errorf("status %d: error = %v, want WebhookError{http_status, %d}", status, err, status)
		}
	}
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	t.Parallel()
	elsewhere := newReceiver(t, http.StatusOK)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirect.Close)
	err := send(t, newSender(), redirect.URL, entry())
	var failed *domain.WebhookError
	if !errors.As(err, &failed) || failed.HTTPStatus != http.StatusTemporaryRedirect {
		t.Errorf("error = %v, want WebhookError{http_status, 307}", err)
	}
	if n := elsewhere.hits.Load(); n != 0 {
		t.Errorf("the redirect's target got %d requests, want none", n)
	}
}

func TestUnreachable(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	url := r.URL
	r.Close()
	err := send(t, newSender(), url, entry())
	var failed *domain.WebhookError
	if !errors.As(err, &failed) || failed.Code != domain.WebhookUnreachable {
		t.Errorf("error = %v, want WebhookError{unreachable}", err)
	}
}

// TestURLNotAllowed: the sender dials by egress's rules.
func TestURLNotAllowed(t *testing.T) {
	t.Parallel()
	for _, url := range []string{"http://192.0.2.1/koopla", "https://169.254.169.254/koopla", "ftp://192.0.2.1/koopla", "https://logs.acme.io/%zz"} {
		if err := send(t, newSender(), url, entry()); !errors.Is(err, domain.ErrURLNotAllowed) {
			t.Errorf("Send to %s: error = %v, want ErrURLNotAllowed", url, err)
		}
	}
	lax := webhook.New(webhook.Options{Key: hubKey, Egress: egress.New(egress.Options{AllowHTTP: true})})
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	if err := lax.Send(ctx, "http://192.0.2.1/koopla", entry()); errors.Is(err, domain.ErrURLNotAllowed) {
		t.Errorf("Send to http://192.0.2.1 with AllowHTTP was refused: %v", err)
	}
}

// TestDeadline: once ctx ends the error is ctx's, which core reports as a
// timeout, not a *WebhookError.
func TestDeadline(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(slow.Close)
	t.Cleanup(func() { close(release) })

	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	err := newSender().Send(ctx, slow.URL, entry())
	var failed *domain.WebhookError
	if err == nil || errors.As(err, &failed) || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error = %v, want the context's deadline", err)
	}
}

func TestSendNeedsAKey(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	err := send(t, webhook.New(webhook.Options{}), r.URL, entry())
	var failed *domain.WebhookError
	if err == nil || errors.As(err, &failed) || errors.Is(err, domain.ErrURLNotAllowed) {
		t.Errorf("error = %v, want an internal error", err)
	}
	if n := r.hits.Load(); n != 0 {
		t.Errorf("the receiver got %d requests, want none", n)
	}
}
