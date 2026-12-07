package core_test

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// fakeSender records what it is sent, and answers with the next of its
// queued errors, or nil once they run out.
type fakeSender struct {
	mu     sync.Mutex
	sent   []string // "<url> <seq>"
	errs   []error
	during func() // runs inside the next Send, once
}

func (s *fakeSender) Send(_ context.Context, url string, e domain.AuditEntry) error {
	s.mu.Lock()
	during := s.during
	s.during = nil
	s.sent = append(s.sent, fmt.Sprintf("%s %d", url, e.Seq))
	var err error
	if len(s.errs) > 0 {
		err, s.errs = s.errs[0], s.errs[1:]
	}
	s.mu.Unlock()
	if during != nil {
		during()
	}
	return err
}

func (s *fakeSender) taken() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.sent
	s.sent = nil
	return out
}

func newStream(h *auditHub, sender core.AuditSender) *core.AuditStream {
	return core.NewAuditStream(h.store, h.feed, sender, h.clock.Now, zeros{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

// drain steps the stream until it has nothing due, and returns its last
// wait.
func drain(t *testing.T, s *core.AuditStream) time.Duration {
	t.Helper()
	for range 100 {
		wait, err := s.Step(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if wait > 0 {
			return wait
		}
	}
	t.Fatal("the stream never waited")
	return 0
}

func (h *auditHub) webhook(t *testing.T) core.WebhookStatus {
	t.Helper()
	w, err := h.audit.Webhook(t.Context(), h.operator)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

const hookURL = "https://logs.acme.io/koopla"

// TestAuditStreamInOrderFromTheEnablingEntry: the receiver's first entry
// is the one that turned the webhook on, then each new entry in order.
func TestAuditStreamInOrderFromTheEnablingEntry(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	sender := &fakeSender{}
	stream := newStream(h, sender)
	h.fill(t, 2) // entries 2 and 3 are before the webhook

	if wait := drain(t, stream); wait <= 0 || len(sender.taken()) != 0 {
		t.Fatal("a stream with no webhook sent something")
	}
	if _, err := h.audit.SetWebhook(t.Context(), h.operator, domain.AuditWebhookRequest{URL: hookURL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	h.fill(t, 2)
	drain(t, stream)
	want := []string{hookURL + " 4", hookURL + " 5", hookURL + " 6"}
	if diff := cmp.Diff(want, sender.taken()); diff != "" {
		t.Errorf("sent (-want +got):\n%s", diff)
	}
	w := h.webhook(t)
	if w.Webhook.SentSeq != 6 || w.Webhook.Behind(w.Head) != 0 || w.Webhook.State() != domain.WebhookLive || !w.Webhook.LastSentAt.Equal(h.clock.Now()) {
		t.Errorf("webhook = %+v", w)
	}
}

// TestAuditStreamRetriesInOrder: a failed entry is retried after the
// backoff, at least once, and nothing after it goes first.
func TestAuditStreamRetriesInOrder(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	sender := &fakeSender{errs: []error{
		&domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: 503},
		fmt.Errorf("dial: %w", domain.ErrURLNotAllowed),
		context.DeadlineExceeded,
	}}
	stream := newStream(h, sender)
	if _, err := h.audit.SetWebhook(t.Context(), h.operator, domain.AuditWebhookRequest{URL: hookURL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	h.fill(t, 1)
	failedAt := h.clock.Now()

	wait := drain(t, stream)
	if wait != domain.Backoff(1, 0) {
		t.Errorf("first wait = %s, want %s", wait, domain.Backoff(1, 0))
	}
	w := h.webhook(t).Webhook
	if w.State() != domain.WebhookFailing || *w.LastError != (domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: 503}) ||
		!w.FailingSince.Equal(failedAt) || w.SentSeq != 1 {
		t.Errorf("after one failure: %+v", w)
	}
	// Not due yet: nothing is sent.
	h.clock.Advance(wait - time.Second)
	if got := drain(t, stream); got != time.Second {
		t.Errorf("wait before the retry is due = %s, want 1s", got)
	}
	h.clock.Advance(time.Second)
	if got := drain(t, stream); got != domain.Backoff(2, 0) {
		t.Errorf("second wait = %s, want %s", got, domain.Backoff(2, 0))
	}
	if w := h.webhook(t).Webhook; w.LastError.Code != domain.WebhookURLNotAllowed || !w.FailingSince.Equal(failedAt) {
		t.Errorf("after the second failure: %+v", w)
	}
	h.clock.Advance(domain.Backoff(2, 0))
	drain(t, stream)
	if w := h.webhook(t).Webhook; w.LastError.Code != domain.WebhookUnreachable {
		t.Errorf("a plain error maps to %s, want unreachable", w.LastError.Code)
	}
	h.clock.Advance(time.Hour)
	drain(t, stream)

	want := []string{hookURL + " 2", hookURL + " 2", hookURL + " 2", hookURL + " 2", hookURL + " 3"}
	if diff := cmp.Diff(want, sender.taken()); diff != "" {
		t.Errorf("sent (-want +got):\n%s", diff)
	}
	if w := h.webhook(t).Webhook; w.State() != domain.WebhookLive || w.SentSeq != 3 || !w.FailingSince.IsZero() {
		t.Errorf("after the retry worked: %+v", w)
	}
}

// TestAuditStreamSettingsChangeMidSend: a change of settings while an
// entry is being sent wins, and the stream starts again from the new
// settings.
func TestAuditStreamSettingsChangeMidSend(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	const moved = "https://logs.example.org/k"
	sender := &fakeSender{}
	sender.during = func() {
		if _, err := h.audit.SetWebhook(context.Background(), h.operator, domain.AuditWebhookRequest{URL: moved, Enabled: true}); err != nil {
			t.Error(err)
		}
	}
	stream := newStream(h, sender)
	if _, err := h.audit.SetWebhook(t.Context(), h.operator, domain.AuditWebhookRequest{URL: hookURL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	drain(t, stream)
	// Entry 2 turned it on and went to the old URL, whose answer is
	// dropped; entry 3 moved it and goes to the new one.
	want := []string{hookURL + " 2", moved + " 3"}
	if diff := cmp.Diff(want, sender.taken()); diff != "" {
		t.Errorf("sent (-want +got):\n%s", diff)
	}
	if w := h.webhook(t).Webhook; w.URL != moved || w.SentSeq != 3 {
		t.Errorf("webhook = %+v", w)
	}
}

// TestAuditStreamRun: Run wakes on TopicAudit and stops with its context.
func TestAuditStreamRun(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	sender := &fakeSender{}
	stream := newStream(h, sender)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		stream.Run(ctx)
		close(done)
	}()
	if _, err := h.audit.SetWebhook(t.Context(), h.operator, domain.AuditWebhookRequest{URL: hookURL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for h.webhook(t).Webhook.SentSeq != 2 {
		if time.Now().After(deadline) {
			t.Fatal("Run never sent the enabling entry")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
}
