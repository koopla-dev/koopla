package core_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// sessionHub is a ruleHub whose invoicer is a websocket app with no
// session, and the quickstart rule that calls it (ADR-0031 §10).
type sessionHub struct {
	*ruleHub
	sessions *core.Sessions
	woken    chan struct{}
}

func newSessionHub(t *testing.T) *sessionHub {
	t.Helper()
	h := &sessionHub{ruleHub: newRuleHubFor(t, domain.TransportHTTP, domain.TransportWebSocket), woken: make(chan struct{}, 100)}
	h.apply(t, quickstartRule)
	h.publish(t, invoicerManifest("1.3.0", "websocket"))
	h.sessions = core.NewSessions(h.store, h.feed, core.Hooks{Wake: func() {
		h.woken <- struct{}{}
		h.dispatcher.Notify()
	}}, h.clock.Now)
	return h
}

// app reads the invoicer.
func (h *sessionHub) app(t *testing.T) domain.App {
	t.Helper()
	var app domain.App
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		app, err = tx.App(t.Context(), "invoicer")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return app
}

func (h *sessionHub) opened(t *testing.T) {
	t.Helper()
	if err := h.sessions.Opened(t.Context(), h.invoicer, "invoicer"); err != nil {
		t.Fatalf("Opened: %v", err)
	}
}

func TestSessionsAdmit(t *testing.T) {
	t.Parallel()
	h := newSessionHub(t)
	ctx := t.Context()

	if err := h.sessions.Admit(ctx, h.invoicer, "invoicer"); err != nil {
		t.Errorf("Admit of the invoicer's own token: %v", err)
	}
	serve := []domain.Scope{domain.ScopeActionsServe}
	tests := []struct {
		name string
		who  domain.Principal
		app  domain.AppID
		want any
	}{
		{"the operator", h.operator, "invoicer", new(*domain.ForbiddenError)},
		{"a CI token", domain.Principal{Kind: domain.PrincipalCI, App: "invoicer", Scopes: []domain.Scope{domain.ScopeContractsCheck}}, "invoicer", new(*domain.ForbiddenError)},
		{"another app", h.shop, "invoicer", new(*domain.ForbiddenError)},
		{"no actions:serve", domain.Principal{Kind: domain.PrincipalApp, App: "invoicer", Scopes: []domain.Scope{domain.ScopeEventsPublish}}, "invoicer", new(*domain.ForbiddenError)},
		{"an unknown app", domain.Principal{Kind: domain.PrincipalApp, App: "ghost", Scopes: serve}, "ghost", new(*domain.NotFoundError)},
		{"an http app", h.shop, "shop", new(*domain.NotWebSocketError)},
	}
	for _, tt := range tests {
		err := h.sessions.Admit(ctx, tt.who, tt.app)
		if !errors.As(err, tt.want) {
			t.Errorf("%s: Admit = %v, want %T", tt.name, err, tt.want)
		}
		// Opened checks the same again, and stores nothing when it fails.
		if err := h.sessions.Opened(ctx, tt.who, tt.app); !errors.As(err, tt.want) {
			t.Errorf("%s: Opened = %v, want %T", tt.name, err, tt.want)
		}
	}
	if app := h.app(t); !app.ConnectedAt.IsZero() {
		t.Errorf("a refused Opened stored ConnectedAt %s", app.ConnectedAt)
	}
}

// TestSessionsOpenedAndClosed: the first session wakes the dispatcher and
// publishes apps, and a second does neither; Closed clears the session and
// counts presence from the last frame.
func TestSessionsOpenedAndClosed(t *testing.T) {
	t.Parallel()
	h := newSessionHub(t)
	apps := h.feed.Notify(core.TopicApps)
	h.later()
	opened := h.clock.Now()

	h.opened(t)
	app := h.app(t)
	if !app.ConnectedAt.Equal(opened) || !app.LastSeen.Equal(opened) || !app.Online(opened) {
		t.Errorf("after Opened: ConnectedAt %s, LastSeen %s, Online %t; want %s and online", app.ConnectedAt, app.LastSeen, app.Online(opened), opened)
	}
	expect(t, "a wake after the first Opened", h.woken, true)
	expect(t, "apps after the first Opened", apps, true)

	h.clock.Advance(time.Second)
	h.opened(t)
	if got := h.app(t).ConnectedAt; !got.Equal(opened) {
		t.Errorf("a second session moved ConnectedAt to %s, want %s", got, opened)
	}
	expect(t, "a wake after the second Opened", h.woken, false)
	expect(t, "apps after the second Opened", apps, false)

	// Seen moves LastSeen forward only.
	h.clock.Advance(25 * time.Second)
	if err := h.sessions.Seen(t.Context(), h.invoicer, "invoicer"); err != nil {
		t.Fatalf("Seen: %v", err)
	}
	if got := h.app(t).LastSeen; !got.Equal(h.clock.Now()) {
		t.Errorf("LastSeen after Seen = %s, want %s", got, h.clock.Now())
	}

	lastFrame := h.clock.Now().Add(5 * time.Second)
	h.clock.Advance(time.Minute)
	if err := h.sessions.Closed(t.Context(), h.invoicer, "invoicer", lastFrame); err != nil {
		t.Fatalf("Closed: %v", err)
	}
	app = h.app(t)
	if !app.ConnectedAt.IsZero() || !app.LastSeen.Equal(lastFrame) || app.Online(h.clock.Now()) {
		t.Errorf("after Closed: ConnectedAt %s, LastSeen %s; want zero, %s, offline", app.ConnectedAt, app.LastSeen, lastFrame)
	}
	expect(t, "apps after Closed", apps, true)
}

func TestSessionsReset(t *testing.T) {
	t.Parallel()
	h := newSessionHub(t)
	h.opened(t)

	if err := h.sessions.Reset(t.Context()); err != nil {
		t.Fatalf("Reset: %v", err)
	}
	if app := h.app(t); !app.Disconnected() {
		t.Errorf("after Reset: %+v, want disconnected", app)
	}
}

// TestOfflineIsNotFailed is the PM's decision on BORG-420: calls queued for
// a disconnected websocket app make no attempt, no call record, no failing
// call and no pause, and each goes out as attempt 1 once a session opens
// (ADR-0031 §5).
func TestOfflineIsNotFailed(t *testing.T) {
	t.Parallel()
	h := newSessionHub(t)
	h.later()
	h.run(t)

	const n = 100
	ids := make([]domain.EventID, n)
	for i := range ids {
		ids[i] = h.publishOrderPaid(t).ID
	}
	h.clock.Advance(time.Hour)
	h.quiet()

	if sent := h.caller.requests(); len(sent) != 0 {
		t.Fatalf("sent %d calls to a disconnected app, want none", len(sent))
	}
	for _, id := range ids {
		if d := h.delivery(t, id); d.State != domain.DeliveryPending || d.Attempts != 0 {
			t.Fatalf("held delivery = %s at %d, want pending at 0", d.State, d.Attempts)
		}
	}
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		failing, err := tx.FailingCalls(t.Context(), time.Time{})
		if err != nil {
			return err
		}
		activity, err := tx.CallActivity(t.Context(), time.Time{})
		if err != nil {
			return err
		}
		pauses, err := tx.RulePauses(t.Context())
		if err != nil {
			return err
		}
		if len(failing) != 0 || len(activity) != 0 || len(pauses) != 0 {
			t.Errorf("failing calls %v, call activity %v, pauses %v; want none of each", failing, activity, pauses)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if app := h.app(t); app.Unreachable() {
		t.Errorf("the disconnected app was marked unreached: %+v", app)
	}

	h.opened(t)
	// One deadline for all of them: 100 calls through two workers.
	deadline := time.Now().Add(30 * time.Second)
	for _, id := range ids {
		d := h.delivery(t, id)
		for d.State != domain.DeliveryDelivered && time.Now().Before(deadline) {
			time.Sleep(5 * time.Millisecond)
			d = h.delivery(t, id)
		}
		if d.State != domain.DeliveryDelivered || d.Attempts != 1 {
			t.Errorf("delivery of %s = %s at %d, want delivered at attempt 1", id, d.State, d.Attempts)
		}
	}
	for _, req := range h.caller.requests() {
		if req.Meta.Attempt != 1 {
			t.Errorf("call %s went out as attempt %d, want 1", req.ID, req.Meta.Attempt)
		}
	}
	if got := len(h.caller.requests()); got != n {
		t.Errorf("sent %d calls, want %d", got, n)
	}
}

// TestSessionHoldExpires: a held delivery still expires 72 hours after its
// event, having spent no attempt.
func TestSessionHoldExpires(t *testing.T) {
	t.Parallel()
	h := newSessionHub(t)
	h.later()
	h.run(t)

	id := h.publishOrderPaid(t).ID
	h.clock.Advance(domain.DeliveryExpiry - 10*time.Second)
	h.quiet()
	if d := h.delivery(t, id); d.State != domain.DeliveryPending {
		t.Fatalf("delivery = %s before expiry, want pending", d.State)
	}
	h.clock.Advance(10*time.Second + time.Millisecond)
	h.dispatcher.Notify()
	d := h.waitFor(t, id, "expired", func(d domain.Delivery) bool { return d.State == domain.DeliveryFailed })
	if d.Reason != domain.FailExpired || d.Attempts != 0 {
		t.Errorf("delivery = %s at %d, want expired at attempt 0", d.Reason, d.Attempts)
	}
}

// TestCallInterruptedBySessionClose: a call whose session closed after it
// was sent is interrupted, may have run, and doesn't mark the app
// unreached.
func TestCallInterruptedBySessionClose(t *testing.T) {
	t.Parallel()
	h := newCallsHubFor(t, domain.TransportWebSocket)
	h.pair(t, domain.DefaultScopes(), invoicerManifest("1.2.0", "websocket"))
	h.clock.Advance(time.Minute)
	h.caller.serveWith(func(context.Context, domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, fmt.Errorf("websocket: session ws_1: %w", domain.ErrSessionClosed)
	})

	rec := h.call(t, createInvoice(domain.CallMeta{Rule: "invoice-on-order", Event: "evt_01J8Z3"}))

	if rec.Outcome != domain.CallInterrupted || rec.Detail != "the app's session closed after the call was sent" {
		t.Errorf("record = %s %q, want interrupted with the session's detail", rec.Outcome, rec.Detail)
	}
	var app domain.App
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		app, err = tx.App(t.Context(), "invoicer")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !app.UnreachedAt.IsZero() {
		t.Errorf("UnreachedAt = %s, want zero: a closed session isn't unreached", app.UnreachedAt)
	}
}

// expect checks whether a signal arrives on ch within a short wait.
func expect(t *testing.T, what string, ch <-chan struct{}, want bool) {
	t.Helper()
	wait := 50 * time.Millisecond
	if want {
		wait = 2 * time.Second
	}
	select {
	case <-ch:
		if !want {
			t.Errorf("%s: got a signal, want none", what)
		}
	case <-time.After(wait):
		if want {
			t.Errorf("%s: no signal", what)
		}
	}
}
