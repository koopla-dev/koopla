package core_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The dispatcher's tests (ADR-0013 §10) run it on SQLite with a fake clock,
// zero jitter and a fake caller.

// final waits until the event's deliveries are all delivered or failed, and
// returns them.
func (h *ruleHub) final(t *testing.T, id domain.EventID) []domain.Delivery {
	t.Helper()
	var ds []domain.Delivery
	eventually(t, "the deliveries of "+string(id), func() bool {
		_, ds = h.event(t, id)
		for _, d := range ds {
			if d.State != domain.DeliveryDelivered && d.State != domain.DeliveryFailed {
				return false
			}
		}
		return true
	})
	return ds
}

// waitFor waits until the event's one delivery satisfies cond, and returns
// it.
func (h *ruleHub) waitFor(t *testing.T, id domain.EventID, what string, cond func(domain.Delivery) bool) domain.Delivery {
	t.Helper()
	var d domain.Delivery
	eventually(t, what, func() bool {
		_, ds := h.event(t, id)
		if len(ds) != 1 {
			t.Fatalf("event %s has %d deliveries, want 1", id, len(ds))
		}
		d = ds[0]
		return cond(d)
	})
	return d
}

// afterFirst waits until the event's delivery is pending after its first
// attempt: retrying, or held.
func (h *ruleHub) afterFirst(t *testing.T, id domain.EventID) domain.Delivery {
	t.Helper()
	return h.waitFor(t, id, "pending after attempt 1", func(d domain.Delivery) bool {
		return d.State == domain.DeliveryPending && d.Attempts == 1
	})
}

// delivery returns the event's one delivery.
func (h *ruleHub) delivery(t *testing.T, id domain.EventID) domain.Delivery {
	t.Helper()
	return h.waitFor(t, id, "a delivery", func(domain.Delivery) bool { return true })
}

// later moves the clock on, so that the apps' last contact, when they were
// paired, is in the past: an attempt that starts in the same millisecond as
// a contact doesn't make the app unreachable.
func (h *ruleHub) later() { h.clock.Advance(time.Minute) }

// quiet wakes Run and gives it time to look, for tests that check nothing
// is sent.
func (h *ruleHub) quiet() {
	h.dispatcher.Notify()
	time.Sleep(50 * time.Millisecond)
}

func (h *ruleHub) heartbeat(t *testing.T) {
	t.Helper()
	if err := h.registry.Heartbeat(t.Context(), h.invoicer, "invoicer"); err != nil {
		t.Fatalf("Heartbeat: %v", err)
	}
}

func appError(req domain.CallRequest, code int) domain.Answer {
	a := answer(req.ID, fmt.Sprintf(`"error":{"code":%d,"message":"boom"}`, code))
	a.Error = &domain.AppError{Code: code, Message: "boom"}
	return a
}

func ok(req domain.CallRequest) domain.Answer {
	return answer(req.ID, `"result":{"id":"INV-2041","status":"sent"}`)
}

// idempotentInvoicer is invoicerManifest with both actions idempotent.
func idempotentInvoicer(version string) []byte {
	m := string(invoicerManifest(version, "http"))
	m = strings.Replace(m, `"output":{"$ref":"#/schemas/Invoice"}}`, `"output":{"$ref":"#/schemas/Invoice"},"idempotent":true}`, 1)
	m = strings.Replace(m, `"timeoutMs":20}`, `"timeoutMs":20,"idempotent":true}`, 1)
	return []byte(m)
}

func TestDispatcherSendsEachDeliveryOnce(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)

	// More events than workers.
	var ids []domain.EventID
	for range 5 {
		ids = append(ids, h.publishOrderPaid(t).ID)
	}
	calls := map[domain.CallID]domain.EventID{}
	for _, id := range ids {
		for _, d := range h.final(t, id) {
			if d.State != domain.DeliveryDelivered || d.Attempts != 1 {
				t.Errorf("delivery = %s at %d, want delivered first try", d.State, d.Attempts)
			}
			calls[d.Call] = id
		}
	}

	sent := h.caller.requests()
	if len(sent) != 5 {
		t.Fatalf("sent %d calls, want 5", len(sent))
	}
	for _, req := range sent {
		event, ok := calls[req.ID]
		switch {
		case !ok:
			t.Errorf("sent %s, which is no delivery's call", req.ID)
		case len(req.ID) != 37:
			t.Errorf("call id %s, want 128 bits: call_ and 32 hex characters", req.ID)
		case req.App != "invoicer" || req.Action != "create_invoice":
			t.Errorf("sent to %s.%s, want invoicer.create_invoice", req.App, req.Action)
		case req.Meta != domain.CallMeta{Rule: "invoice-on-order", Event: string(event), Attempt: 1}:
			t.Errorf("meta = %+v, want the rule, the event %s and attempt 1", req.Meta, event)
		case string(req.Params) != `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`:
			t.Errorf("params = %s, want the mapped input", req.Params)
		}
		delete(calls, req.ID)
	}
	for _, rec := range h.records(t, sent[0].ID) {
		if rec.Outcome != domain.CallOK || rec.Rule != "invoice-on-order" {
			t.Errorf("record = %+v, want an ok call for the rule", rec)
		}
	}
}

func TestDispatcherSendsWhatWasPendingAtStart(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	// No dispatcher runs: the deliveries wait, as in a hub that stopped.
	id := h.publishOrderPaid(t).ID
	if len(h.pending(t)) != 1 {
		t.Fatal("no pending delivery")
	}

	h.run(t)
	h.final(t, id)
	if len(h.caller.requests()) != 1 {
		t.Errorf("sent %d calls, want 1", len(h.caller.requests()))
	}
}

func TestNotifyWakesRun(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)

	// Run has found nothing and waits for its 5-second tick; Publish
	// wakes it.
	id := h.publishOrderPaid(t).ID
	h.final(t, id)
}

// TestDispatcherRetries: each outcome that is retried is sent again with the
// next meta.attempt and the same id after its backoff, and not before. An
// attempt that didn't reach the app waits for the app to be heard from too.
func TestDispatcherRetries(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		rule       string
		idempotent bool
		fail       func(ctx context.Context, req domain.CallRequest) (domain.Answer, error)
		unreached  bool
	}{
		{"app_error -32603", quickstartRule, false, func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			return appError(req, -32603), nil
		}, false},
		{"unreachable, status 503", quickstartRule, false, func(context.Context, domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 503}
		}, true},
		{"bad_response, idempotent", quickstartRule, true, func(context.Context, domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.BadResponseError{HTTPStatus: 200, Reason: "wrong id"}
		}, false},
		{"timeout, idempotent", slowRule, true, func(ctx context.Context, _ domain.CallRequest) (domain.Answer, error) {
			<-ctx.Done()
			return domain.Answer{}, ctx.Err()
		}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newRuleHub(t)
			if tt.idempotent {
				h.publish(t, idempotentInvoicer("1.3.0"))
			}
			h.apply(t, tt.rule)
			h.later()
			h.caller.serveWith(func(ctx context.Context, req domain.CallRequest) (domain.Answer, error) {
				if req.Meta.Attempt == 1 {
					return tt.fail(ctx, req)
				}
				return answer(req.ID, `"result":{"id":"INV-2041","status":"sent"}`), nil
			})
			h.run(t)

			id := h.publishOrderPaid(t).ID
			d := h.afterFirst(t, id)
			first := h.records(t, d.Call)
			if len(first) != 1 {
				t.Fatalf("records = %+v, want attempt 1", first)
			}
			ended := first[0].StartedAt.Add(first[0].Duration)
			if want := domain.Backoff(1, 0); d.DueAt.Sub(ended) < want || d.DueAt.Sub(ended) > want+time.Second {
				t.Errorf("due %s after the attempt started, want about %s after it ended", d.DueAt.Sub(first[0].StartedAt), want)
			}

			h.clock.Advance(d.DueAt.Sub(h.clock.Now()) - time.Millisecond)
			h.quiet()
			if n := len(h.caller.requests()); n != 1 {
				t.Fatalf("sent %d calls before the backoff ended, want 1", n)
			}
			h.clock.Advance(time.Millisecond)
			if tt.unreached {
				// Due, but held until the app is heard from.
				h.quiet()
				if n := len(h.caller.requests()); n != 1 {
					t.Fatalf("sent %d calls to an unreachable app, want 1", n)
				}
				h.heartbeat(t)
			} else {
				h.dispatcher.Notify()
			}

			ds := h.final(t, id)
			if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 2 {
				t.Errorf("delivery = %s at %d, want delivered at attempt 2", ds[0].State, ds[0].Attempts)
			}
			sent := h.caller.requests()
			if len(sent) != 2 || sent[1].ID != sent[0].ID || sent[1].Meta.Attempt != 2 {
				t.Errorf("sent %+v, want the same id again at attempt 2", sent)
			}
		})
	}
}

// slowRule calls invoicer.slow, whose timeout is 20 ms.
const slowRule = `{"rule": "slow-on-order", "on": "shop.order.paid", "call": "invoicer.slow"}`

// TestDispatcherFailsWhatIsNotRetried: a final outcome fails the delivery
// with its reason after one attempt, and so does a timeout of an action
// that isn't idempotent.
func TestDispatcherFailsWhatIsNotRetried(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		rule  string
		reply func(ctx context.Context, req domain.CallRequest) (domain.Answer, error)
	}{
		{"app_error -32602", quickstartRule, func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			return appError(req, -32602), nil
		}},
		{"output_invalid", quickstartRule, func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			return answer(req.ID, `"result":{"id":"INV-1","status":"lost"}`), nil
		}},
		{"timeout, not idempotent", slowRule, func(ctx context.Context, _ domain.CallRequest) (domain.Answer, error) {
			<-ctx.Done()
			return domain.Answer{}, ctx.Err()
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newRuleHub(t)
			h.apply(t, tt.rule)
			h.caller.serveWith(tt.reply)
			h.run(t)

			ds := h.final(t, h.publishOrderPaid(t).ID)
			if ds[0].State != domain.DeliveryFailed || ds[0].Reason != domain.FailNotRetryable || ds[0].Attempts != 1 {
				t.Errorf("delivery = %s %s at %d, want failed not_retryable at attempt 1", ds[0].State, ds[0].Reason, ds[0].Attempts)
			}
		})
	}
}

// TestDispatcherAttemptsComeFromTheDeliverysRevision: a later apply with
// more attempts doesn't change the budget of a delivery that exists.
func TestDispatcherAttemptsComeFromTheDeliverysRevision(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	twice := strings.Replace(quickstartRule, `"call"`, `"retry": {"attempts": 2}, "call"`, 1)
	h.apply(t, twice)
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		return appError(req, -32603), nil
	})
	h.run(t)

	id := h.publishOrderPaid(t).ID
	d := h.afterFirst(t, id)
	h.apply(t, quickstartRule) // 5 attempts from now on
	h.clock.Advance(d.DueAt.Sub(h.clock.Now()))
	h.dispatcher.Notify()

	ds := h.final(t, id)
	if ds[0].State != domain.DeliveryFailed || ds[0].Reason != domain.FailAttemptsExhausted || ds[0].Attempts != 2 {
		t.Errorf("delivery = %s %s at %d, want failed attempts_exhausted at attempt 2", ds[0].State, ds[0].Reason, ds[0].Attempts)
	}
	h.clock.Advance(time.Hour)
	h.quiet()
	if n := len(h.caller.requests()); n != 2 {
		t.Errorf("sent %d calls, want 2", n)
	}
}

// TestDispatcherHoldsAnUnreachableAppsCalls: an unreachable app's retries
// are held and spend no attempts, its first attempts go one at a time, and
// one heartbeat releases them all and wakes the dispatcher.
func TestDispatcherHoldsAnUnreachableAppsCalls(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	var (
		down              atomic.Bool
		inFlight, maxSeen atomic.Int64
	)
	down.Store(true)
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		n := inFlight.Add(1)
		defer inFlight.Add(-1)
		for {
			seen := maxSeen.Load()
			if n <= seen || maxSeen.CompareAndSwap(seen, n) {
				break
			}
		}
		if !down.Load() {
			return ok(req), nil
		}
		// Long enough for a second worker to start one too, if it would.
		time.Sleep(20 * time.Millisecond)
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 503}
	})
	h.later()
	h.run(t)

	// The first attempt finds the invoicer unreachable.
	ids := []domain.EventID{h.publishOrderPaid(t).ID}
	h.afterFirst(t, ids[0])
	maxSeen.Store(0)
	for range 3 {
		ids = append(ids, h.publishOrderPaid(t).ID)
	}
	for _, id := range ids {
		h.afterFirst(t, id)
	}
	if n := maxSeen.Load(); n != 1 {
		t.Errorf("%d attempts were in flight at once to the unreachable app, want 1", n)
	}

	// Every backoff ends, but nothing is sent and no attempt is spent.
	h.clock.Advance(24 * time.Hour)
	h.quiet()
	if n := len(h.caller.requests()); n != 4 {
		t.Fatalf("sent %d calls, want the 4 first attempts only", n)
	}
	for _, id := range ids {
		if d := h.afterFirst(t, id); d.State != domain.DeliveryPending {
			t.Errorf("held delivery = %+v", d)
		}
	}

	// One heartbeat, and no Notify from the test: the Registry wakes it.
	down.Store(false)
	h.heartbeat(t)
	for _, id := range ids {
		ds := h.final(t, id)
		if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 2 {
			t.Errorf("delivery = %s at %d, want delivered at attempt 2", ds[0].State, ds[0].Attempts)
		}
	}
}

// TestDispatcherProbesDontHoldUpOtherApps: 100 first attempts to an
// unreachable app don't keep a reachable app's delivery from going out,
// with two workers: crm's delivery goes out while the invoicer's probe
// hangs, and no second probe starts beside it.
func TestDispatcherProbesDontHoldUpOtherApps(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.pair(t, domain.DefaultScopes(), []byte(`{"koopla":"0.1","app":"crm","version":"1.0.0",
		"transport":{"kind":"http","url":"https://crm.example/koopla"},
		"actions":{"note":{"input":{"type":"object"},"output":{"type":"object"}}}}`))
	noteRule := `{"rule": "note-on-order", "on": "shop.order.paid", "call": "crm.note"}`
	h.apply(t, quickstartRule)

	release := make(chan struct{})
	var probes atomic.Int64
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		if req.App == "crm" {
			return answer(req.ID, `"result":{}`), nil
		}
		if probes.Add(1) > 1 {
			// The invoicer is down: every probe after the first hangs
			// until the test ends. It ignores its context, whose action
			// timeout runs on the wall clock: on a slow runner it would
			// end the probe before crm's delivery is checked, and the
			// next probe would start (BORG-488).
			<-release
		}
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 503}
	})
	h.later()
	h.run(t)
	defer close(release)

	h.afterFirst(t, h.publishOrderPaid(t).ID) // the invoicer is unreachable
	for range 100 {
		h.publishOrderPaid(t)
	}
	h.apply(t, quickstartRule, noteRule)
	id := h.publishOrderPaid(t).ID
	eventually(t, "crm's delivery", func() bool {
		_, ds := h.event(t, id)
		for _, d := range ds {
			if d.Rule == "note-on-order" {
				return d.State == domain.DeliveryDelivered
			}
		}
		return false
	})
	if n := probes.Load(); n != 2 {
		t.Errorf("the invoicer got %d attempts, want 2: one that failed, then one probe at a time", n)
	}
}

// TestDispatcherExpires: a delivery still pending 72 hours after its event
// fails as expired.
func TestDispatcherExpires(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.caller.serveWith(func(context.Context, domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{}
	})
	h.later()
	h.run(t)

	id := h.publishOrderPaid(t).ID
	h.afterFirst(t, id)
	// Expiry runs at most once each 5 seconds of the hub's clock.
	h.clock.Advance(domain.DeliveryExpiry - 10*time.Second)
	h.quiet()
	h.afterFirst(t, id)

	h.clock.Advance(10*time.Second + time.Millisecond)
	h.dispatcher.Notify()
	d := h.waitFor(t, id, "expired", func(d domain.Delivery) bool { return d.State == domain.DeliveryFailed })
	if d.Reason != domain.FailExpired || d.Attempts != 1 {
		t.Errorf("delivery = %s at %d, want expired at attempt 1", d.Reason, d.Attempts)
	}
}

// claimed publishes an event while no dispatcher runs, and claims its
// delivery's first attempt, as a hub that stopped after the claim.
func (h *ruleHub) claimed(t *testing.T) domain.Delivery {
	t.Helper()
	id := h.publishOrderPaid(t).ID
	_, ds := h.event(t, id)
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		ok, err := tx.ClaimDelivery(t.Context(), ds[0].Call, 1, nil)
		if !ok {
			return errors.New("not claimed")
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return ds[0]
}

func (h *ruleHub) addRecord(t *testing.T, d domain.Delivery, outcome domain.CallOutcome) {
	t.Helper()
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		return tx.AddCallRecord(t.Context(), domain.CallRecord{
			ID: d.Call, Attempt: 1, App: "invoicer", Action: "create_invoice", StartedAt: h.clock.Now(),
			Outcome: outcome, Params: d.Params,
		})
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestDispatcherResolvesOrphans: a delivery left sending by a hub that
// stopped is resolved from its attempt's record, or as an unknown outcome
// when there is none. No (id, attempt) is sent twice.
func TestDispatcherResolvesOrphans(t *testing.T) {
	t.Parallel()

	t.Run("recorded ok", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		d := h.claimed(t)
		h.addRecord(t, d, domain.CallOK)

		h.run(t)
		ds := h.final(t, d.Event)
		if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 1 {
			t.Errorf("delivery = %s at %d, want delivered at attempt 1", ds[0].State, ds[0].Attempts)
		}
		if sent := h.caller.requests(); len(sent) != 0 {
			t.Errorf("sent %v, want nothing: the attempt is recorded", sent)
		}
	})
	t.Run("recorded unreachable", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		d := h.claimed(t)
		h.addRecord(t, d, domain.CallUnreachable)

		h.run(t)
		got := h.afterFirst(t, d.Event)
		if want := h.clock.Now().Add(domain.Backoff(1, 0)); !got.DueAt.Equal(want) {
			t.Errorf("due %s, want %s", got.DueAt, want)
		}
		h.clock.Advance(domain.Backoff(1, 0))
		h.dispatcher.Notify()
		h.final(t, d.Event)
		if sent := h.caller.requests(); len(sent) != 1 || sent[0].Meta.Attempt != 2 {
			t.Errorf("sent %+v, want attempt 2 only", sent)
		}
	})
	t.Run("no record, not idempotent", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		d := h.claimed(t)

		h.run(t)
		ds := h.final(t, d.Event)
		if ds[0].State != domain.DeliveryFailed || ds[0].Reason != domain.FailOutcomeUnknown || ds[0].Attempts != 1 {
			t.Errorf("delivery = %s %s at %d, want failed outcome_unknown at 1", ds[0].State, ds[0].Reason, ds[0].Attempts)
		}
		if sent := h.caller.requests(); len(sent) != 0 {
			t.Errorf("sent %v, want nothing", sent)
		}
	})
	t.Run("no record, idempotent", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.publish(t, idempotentInvoicer("1.3.0"))
		h.apply(t, quickstartRule)
		d := h.claimed(t)

		h.run(t)
		h.afterFirst(t, d.Event)
		h.clock.Advance(domain.Backoff(1, 0))
		h.dispatcher.Notify()
		ds := h.final(t, d.Event)
		if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 2 {
			t.Errorf("delivery = %s at %d, want delivered at attempt 2", ds[0].State, ds[0].Attempts)
		}
		if sent := h.caller.requests(); len(sent) != 1 || sent[0].Meta.Attempt != 2 {
			t.Errorf("sent %+v, want attempt 2 only: attempt 1 is spent", sent)
		}
	})
}

// faultyStore fails its Views or Updates while asked to, and counts the
// Views it is asked for.
type faultyStore struct {
	core.Store
	failView, failUpdate atomic.Bool
	views                atomic.Int64
}

var errStoreDown = errors.New("the store is down")

func (s *faultyStore) View(ctx context.Context, fn func(core.ReadTx) error) error {
	s.views.Add(1)
	if s.failView.Load() {
		return errStoreDown
	}
	return s.Store.View(ctx, fn)
}

func (s *faultyStore) Update(ctx context.Context, fn func(core.Tx) error) error {
	if s.failUpdate.Load() {
		return errStoreDown
	}
	return s.Store.Update(ctx, fn)
}

// backoffs returns the hub backoffs the log has lines for, in order.
func (h *ruleHub) backoffs() []string {
	var out []string
	for line := range strings.Lines(h.log.String()) {
		if _, rest, ok := strings.Cut(line, "backoff="); ok {
			out = append(out, strings.Fields(rest)[0])
		}
	}
	return out
}

// TestDispatcherBacksOffHubFailures: a delivery the hub fails to send stays
// pending, spends no attempt, and is tried again after 1 s, 2 s, then 4 s,
// never in a tight loop (BORG-396's QA).
func TestDispatcherBacksOffHubFailures(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		// fail makes the hub fail to send the event's delivery, and
		// returns the function that ends the failure.
		fail func(t *testing.T, h *ruleHub, store *faultyStore) (heal func())
		// event publishes the event whose delivery fails.
		event func(t *testing.T, h *ruleHub) domain.EventID
	}{
		{"the claim's Update fails", func(_ *testing.T, _ *ruleHub, store *faultyStore) func() {
			store.failUpdate.Store(true)
			return func() { store.failUpdate.Store(false) }
		}, func(t *testing.T, h *ruleHub) domain.EventID { return h.publishOrderPaid(t).ID }},
		{"the rule won't decode", func(*testing.T, *ruleHub, *faultyStore) func() {
			return nil // it never heals
		}, func(t *testing.T, h *ruleHub) domain.EventID { return h.undecodableDelivery(t) }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newRuleHub(t)
			store := &faultyStore{Store: h.store}
			h.dispatcher = core.NewDispatcher(store, h.calls, h.clock.Now, zeros{}, h.logger(), 2, h.activity.Changed)
			h.apply(t, quickstartRule)
			id := tt.event(t, h)
			heal := tt.fail(t, h, store)
			h.run(t)

			wantBackoffs := func(want ...string) {
				t.Helper()
				eventually(t, "backoffs "+strings.Join(want, ", "), func() bool {
					return strings.Join(h.backoffs(), ",") == strings.Join(want, ",")
				})
			}
			wantBackoffs("1s")
			// No tight loop: waking it again and again reads, but sends
			// nothing until the backoff ends.
			views := store.views.Load()
			for range 5 {
				h.quiet()
			}
			if n := store.views.Load() - views; n > 10 {
				t.Errorf("the dispatcher read the store %d times in its backoff, want a few looks", n)
			}
			if got := h.backoffs(); len(got) != 1 {
				t.Errorf("backoffs = %v, want only the first", got)
			}

			h.clock.Advance(time.Second)
			h.dispatcher.Notify()
			wantBackoffs("1s", "2s")
			h.clock.Advance(2*time.Second - time.Millisecond)
			h.quiet()
			wantBackoffs("1s", "2s")
			h.clock.Advance(time.Millisecond)
			h.dispatcher.Notify()
			wantBackoffs("1s", "2s", "4s")

			if d := h.delivery(t, id); d.State != domain.DeliveryPending || d.Attempts != 0 {
				t.Errorf("delivery = %s at %d, want pending with no attempt spent", d.State, d.Attempts)
			}
			if n := len(h.caller.requests()); n != 0 {
				t.Errorf("sent %d calls, want none", n)
			}

			if heal == nil {
				return
			}
			heal()
			h.clock.Advance(4 * time.Second)
			h.dispatcher.Notify()
			ds := h.final(t, id)
			if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 1 {
				t.Errorf("delivery = %s at %d, want delivered first try", ds[0].State, ds[0].Attempts)
			}
		})
	}
}

// TestDispatcherUndoesAClaimWhenNothingWasSent: when Calls fails before the
// request goes out, the claim is undone and the attempt isn't spent.
func TestDispatcherUndoesAClaimWhenNothingWasSent(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	store := &faultyStore{Store: h.store}
	calls := core.NewCalls(store, core.NewFeed(), map[domain.TransportKind]core.Caller{domain.TransportHTTP: h.caller},
		h.clock.Now, &counterRandom{}, h.logger(), testSealingKey, core.Hooks{})
	h.dispatcher = core.NewDispatcher(h.store, calls, h.clock.Now, zeros{}, h.logger(), 2, h.activity.Changed)
	h.apply(t, quickstartRule)
	id := h.publishOrderPaid(t).ID
	_, before := h.event(t, id)
	store.failView.Store(true) // Calls can't read its target
	h.run(t)

	eventually(t, "a hub backoff", func() bool { return len(h.backoffs()) == 1 })
	d := h.waitFor(t, id, "unclaimed", func(d domain.Delivery) bool { return d.State == domain.DeliveryPending })
	if d.Attempts != 0 || !d.DueAt.Equal(before[0].DueAt) {
		t.Errorf("delivery = %s at %d due %s, want pending at 0 due %s, as before", d.State, d.Attempts, d.DueAt, before[0].DueAt)
	}

	store.failView.Store(false)
	h.clock.Advance(time.Second)
	h.dispatcher.Notify()
	ds := h.final(t, id)
	if sent := h.caller.requests(); len(sent) != 1 || sent[0].Meta.Attempt != 1 || ds[0].Attempts != 1 {
		t.Errorf("sent %+v, delivery at %d; want attempt 1, sent once", sent, ds[0].Attempts)
	}
}

// undecodableDelivery stores revision 2 of the rule set, with a rule whose
// map won't compile, and an event with a pending delivery for it, as a
// store written by a hub whose maps differ would hold.
func (h *ruleHub) undecodableDelivery(t *testing.T) domain.EventID {
	t.Helper()
	ctx := t.Context()
	doc := `{"call":"invoicer.create_invoice","map":{"amount":"$$$("},"on":"shop.order.paid","rule":"broken"}`
	set := domain.RuleSetRecord{Revision: 2, AppliedAt: h.clock.Now(), AppliedBy: h.operator.Token, Rules: []domain.RuleRecord{
		{ID: "broken", Source: "rules/broken.yaml", Document: []byte(doc), Digest: "sha256:00"},
	}}
	e := domain.EventRecord{
		ID: "evt_01M95W1M3YKGZ538QGFD6HHSN1", App: "shop", Event: "order.paid", Version: version(t, "4.0.1"),
		ReceivedAt: h.clock.Now(), Payload: []byte(`{}`), RuleSet: 2,
	}
	d := domain.Delivery{
		Event: e.ID, Rule: "broken", RuleSet: 2, Call: "call_00000000000000000000000000000001", App: "invoicer",
		Params: []byte(`{}`), State: domain.DeliveryPending, DueAt: e.ReceivedAt,
	}
	err := h.store.Update(ctx, func(tx core.Tx) error {
		if err := tx.AddRuleSet(ctx, set); err != nil {
			return err
		}
		return tx.AddEvent(ctx, e, []domain.Delivery{d})
	})
	if err != nil {
		t.Fatal(err)
	}
	return e.ID
}

// TestDispatcherDrainsOnStop: a stop waits for the calls in flight up to
// the drain, then interrupts the rest.
func TestDispatcherDrainsOnStop(t *testing.T) {
	t.Parallel()

	t.Run("finishes within the drain", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		started, finish := make(chan struct{}), make(chan struct{})
		h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			close(started)
			<-finish
			return ok(req), nil
		})
		stop := h.runDraining(t, time.Minute)
		id := h.publishOrderPaid(t).ID
		<-started

		stopped := make(chan struct{})
		go func() {
			stop()
			close(stopped)
		}()
		select {
		case <-stopped:
			t.Fatal("Run returned with a call in flight")
		case <-time.After(50 * time.Millisecond):
		}
		close(finish)
		<-stopped
		_, ds := h.event(t, id)
		if ds[0].State != domain.DeliveryDelivered {
			t.Errorf("delivery = %s, want delivered: the drain let it finish", ds[0].State)
		}
	})
	t.Run("interrupted after the drain", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		started := make(chan struct{})
		h.caller.serveWith(func(ctx context.Context, _ domain.CallRequest) (domain.Answer, error) {
			close(started)
			<-ctx.Done()
			return domain.Answer{}, ctx.Err()
		})
		stop := h.runDraining(t, 20*time.Millisecond)
		id := h.publishOrderPaid(t).ID
		<-started
		stop()

		_, ds := h.event(t, id)
		records := h.records(t, ds[0].Call)
		if len(records) != 1 || records[0].Outcome != domain.CallInterrupted {
			t.Errorf("records = %+v, want one interrupted attempt", records)
		}
		// create_invoice isn't idempotent, so an interrupted attempt that
		// may have run isn't retried.
		if ds[0].State != domain.DeliveryFailed || ds[0].Reason != domain.FailNotRetryable {
			t.Errorf("delivery = %s %s, want failed not_retryable", ds[0].State, ds[0].Reason)
		}
	})
}
