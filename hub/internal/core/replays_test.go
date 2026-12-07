package core_test

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The replays' tests (ADR-0024 §12) run on SQLite with a fake clock and a
// fake caller, as the dispatcher's do.

// bigOrdersRule's map fails at runtime on orderPaid's total of 129.9, so
// its delivery fails at intake with a mapping_error.
const bigOrdersRule = `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total > 100 ? $error(\"too big\") : $.total", "currency": "$.currency"}}`

// failOnce applies quickstartRule with one attempt, answers its first call
// with an app error, and returns the event whose delivery failed.
func (h *ruleHub) failOnce(t *testing.T) domain.EventID {
	t.Helper()
	h.apply(t, `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 1}}`)
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		if req.Meta.Attempt == 1 {
			return appError(req, -32001), nil
		}
		return ok(req), nil
	})
	h.run(t)
	id := h.publishOrderPaid(t).ID
	if ds := h.final(t, id); ds[0].State != domain.DeliveryFailed || ds[0].Reason != domain.FailAttemptsExhausted {
		t.Fatalf("delivery = %s %s, want failed as attempts_exhausted", ds[0].State, ds[0].Reason)
	}
	return id
}

func (h *ruleHub) replays() *core.Replays {
	return core.NewReplays(h.store, h.clock.Now, streamRandom(3), h.feed, h.dispatcher.Notify, h.activity.Changed)
}

func (h *ruleHub) auditActions(t *testing.T) []domain.AuditAction {
	t.Helper()
	var out []domain.AuditAction
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		entries, err := tx.AuditEntriesBefore(t.Context(), 0, 100)
		for _, e := range entries {
			out = append(out, e.Action)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func countActions(actions []domain.AuditAction, a domain.AuditAction) int {
	n := 0
	for _, x := range actions {
		if x == a {
			n++
		}
	}
	return n
}

func byID(id domain.EventID) domain.ReplayRequest {
	return domain.ReplayRequest{Select: domain.ReplaySelection{IDs: []string{string(id)}}, Against: domain.AgainstOriginal}
}

// TestReplayDeliversWithTheSameID: a plan writes nothing; a start writes one
// replay and one audit entry, and the dispatcher sends the call again under
// its id, at attempt 2, with a fresh budget.
func TestReplayDeliversWithTheSameID(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	id := h.failOnce(t)
	replays := h.replays()
	before := h.auditActions(t)

	plan, err := replays.Plan(t.Context(), h.operator, byID(id))
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if len(plan.Calls) != 1 || plan.Calls[0].Skip != nil || plan.Calls[0].Action != "create_invoice" ||
		plan.Calls[0].From != 1 || plan.Calls[0].To != 1 || len(plan.Missing) != 0 {
		t.Fatalf("Plan = %+v, want the one call, as it ran", plan)
	}
	if d := h.delivery(t, id); d.State != domain.DeliveryFailed || len(h.auditActions(t)) != len(before) {
		t.Fatal("Plan wrote something")
	}

	started, err := replays.Start(t.Context(), h.operator, byID(id))
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if started.Replay.Record.Count != 1 || started.Replay.Record.Actor != domain.AuditByOperator ||
		started.Replay.Record.Token != h.operator.Token || started.Replay.Progress.Pending != 1 {
		t.Errorf("Start = %+v, want 1 call by the operator, pending", started.Replay)
	}
	if got := countActions(h.auditActions(t), domain.AuditReplayStarted); got != 1 {
		t.Errorf("%d replay.started entries, want 1", got)
	}

	ds := h.final(t, id)
	if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 2 || ds[0].Base != 1 ||
		ds[0].Replay == nil || ds[0].Replay.ID != started.Replay.Record.ID {
		t.Errorf("delivery = %+v, want delivered at attempt 2 by the replay", ds[0])
	}
	sent := h.caller.requests()
	if len(sent) != 2 || sent[1].ID != sent[0].ID || sent[1].Meta.Attempt != 2 {
		t.Errorf("sent %+v, want the same id again at attempt 2", sent)
	}

	got, err := replays.Read(t.Context(), h.operator, started.Replay.Record.ID)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if got.Progress != (domain.ReplayProgress{Delivered: 1}) || len(got.Failures) != 0 {
		t.Errorf("Read = %+v, want 1 delivered", got)
	}

	// Nothing is failed any more.
	if _, err := replays.Start(t.Context(), h.operator, byID(id)); !errors.Is(err, domain.ErrNothingToReplay) {
		t.Errorf("a second Start = %v, want ErrNothingToReplay", err)
	}
}

func TestReplayNeedsTheOperator(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	replays := h.replays()
	var forbidden *domain.ForbiddenError
	if _, err := replays.Plan(t.Context(), h.shop, byID("evt_01KC2D4F6H8J0K2M4N6P8Q0R2S")); !errors.As(err, &forbidden) {
		t.Errorf("Plan as an app = %v, want forbidden", err)
	}
	if _, err := replays.Start(t.Context(), h.shop, byID("evt_01KC2D4F6H8J0K2M4N6P8Q0R2S")); !errors.As(err, &forbidden) {
		t.Errorf("Start as an app = %v, want forbidden", err)
	}
	if _, err := replays.Read(t.Context(), h.shop, "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S"); !errors.As(err, &forbidden) {
		t.Errorf("Read as an app = %v, want forbidden", err)
	}
	var notFound *domain.ReplayNotFoundError
	if _, err := replays.Read(t.Context(), h.operator, "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S"); !errors.As(err, &notFound) {
		t.Errorf("Read of an unknown replay = %v, want a *ReplayNotFoundError", err)
	}
}

// TestReplaySkipsWriteNothing: a start whose every call is skipped stores
// no replay and no audit entry, and the plan says why with missing ids.
func TestReplaySkipsWriteNothing(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, bigOrdersRule)
	id := h.publishOrderPaid(t).ID
	replays := h.replays()

	req := byID(id)
	req.Select.IDs = append(req.Select.IDs, "call_00000000000000000000000000000001")
	plan, err := replays.Plan(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if len(plan.Calls) != 1 || plan.Calls[0].Skip == nil || plan.Calls[0].Skip.Code != domain.SkipNoInput ||
		len(plan.Missing) != 1 || plan.Missing[0] != "call_00000000000000000000000000000001" {
		t.Fatalf("Plan = %+v, want the mapping_error skipped as no_input, and the unknown call missing", plan)
	}
	before := h.auditActions(t)
	if _, err := replays.Start(t.Context(), h.operator, req); !errors.Is(err, domain.ErrNothingToReplay) {
		t.Errorf("Start = %v, want ErrNothingToReplay", err)
	}
	if got := h.auditActions(t); len(got) != len(before) {
		t.Errorf("Start of nothing appended %v", got[:len(got)-len(before)])
	}
}

// TestReplayAgainstCurrentMapsAgain: a map fixed in a new revision makes the
// input, under the same call id, and the skips of current hold.
func TestReplayAgainstCurrentMapsAgain(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, bigOrdersRule)
	id := h.publishOrderPaid(t).ID
	_, ds := h.event(t, id)
	call := ds[0].Call
	h.apply(t, `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`)
	replays := h.replays()

	req := byID(id)
	req.Against = domain.AgainstCurrent
	plan, err := replays.Plan(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if len(plan.Calls) != 1 || plan.Calls[0].Skip != nil || plan.Calls[0].From != 1 || plan.Calls[0].To != 2 {
		t.Fatalf("Plan = %+v, want revision 1 → 2", plan.Calls)
	}
	if _, err := replays.Start(t.Context(), h.operator, req); err != nil {
		t.Fatalf("Start: %v", err)
	}
	_, ds = h.event(t, id)
	d := ds[0]
	if d.Call != call || d.RuleSet != 2 || d.State != domain.DeliveryPending ||
		string(d.Params) != `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}` || d.Problems != nil {
		t.Errorf("delivery = %+v, want the same call, revision 2 and the new input", d)
	}

	// Removing the rule makes current skip it.
	id = h.publishOrderPaid(t).ID
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		return appError(req, -32602), nil
	})
	h.run(t)
	h.final(t, id)
	h.apply(t, quickstartRule)
	req = byID(id)
	req.Against = domain.AgainstCurrent
	plan, err = replays.Plan(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if len(plan.Calls) != 1 || plan.Calls[0].Skip == nil || plan.Calls[0].Skip.Code != domain.SkipRuleNotActive {
		t.Errorf("Plan without the rule = %+v, want rule_not_active", plan.Calls)
	}
}

// TestReplayRemapsAfterAnApply: an apply between Start's read and its
// Update makes it read and map again, with the newest rule.
func TestReplayRemapsAfterAnApply(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, bigOrdersRule)
	id := h.publishOrderPaid(t).ID
	h.apply(t, `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`)
	store := &onUpdate{Store: h.store, before: func() {
		h.apply(t, `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
			"map": {"billTo": "$.customer.email", "amount": "$.total * 2", "currency": "$.currency"}}`)
	}}
	replays := core.NewReplays(store, h.clock.Now, streamRandom(3), h.feed, h.dispatcher.Notify, h.activity.Changed)
	req := byID(id)
	req.Against = domain.AgainstCurrent
	started, err := replays.Start(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if c := started.Calls[0]; c.To != 3 {
		t.Errorf("started with revision %d, want 3, applied during the first try", c.To)
	}
	_, ds := h.event(t, id)
	if string(ds[0].Params) != `{"amount":259.8,"billTo":"ana@example.com","currency":"EUR"}` {
		t.Errorf("params = %s, want revision 3's", ds[0].Params)
	}
}

// TestReplayRefusesMoreThanAThousand: 1,002 failed calls are refused, plan
// and start alike, and a narrower selection isn't.
func TestReplayRefusesMoreThanAThousand(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, bigOrdersRule, `{"rule": "big-orders-too", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total > 100 ? $error(\"too big\") : $.total", "currency": "$.currency"}}`)
	for range 501 {
		h.publishOrderPaid(t)
	}
	replays := h.replays()
	all := domain.ReplayRequest{Against: domain.AgainstCurrent}
	if _, err := replays.Plan(t.Context(), h.operator, all); !errors.Is(err, domain.ErrReplayTooLarge) {
		t.Errorf("Plan of 1,002 = %v, want ErrReplayTooLarge", err)
	}
	if _, err := replays.Start(t.Context(), h.operator, all); !errors.Is(err, domain.ErrReplayTooLarge) {
		t.Errorf("Start of 1,002 = %v, want ErrReplayTooLarge", err)
	}
	one := domain.ReplayRequest{Select: domain.ReplaySelection{Rule: "big-orders"}, Against: domain.AgainstCurrent}
	plan, err := replays.Plan(t.Context(), h.operator, one)
	if err != nil || len(plan.Calls) != 501 {
		t.Errorf("Plan of one rule = %d calls, %v; want 501", len(plan.Calls), err)
	}
	for i := 1; i < len(plan.Calls); i++ {
		if plan.Calls[i-1].Event >= plan.Calls[i].Event {
			t.Fatalf("plan calls aren't oldest event first at %d", i)
		}
	}
}

// TestConcurrentStartsReplayOnce: of two starts of one call, one replays it
// and the other finds nothing to replay.
func TestConcurrentStartsReplayOnce(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, bigOrdersRule)
	id := h.publishOrderPaid(t).ID
	h.apply(t, quickstartRule, `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`)
	replays := h.replays()
	req := byID(id)
	req.Against = domain.AgainstCurrent

	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		errs []error
	)
	for range 2 {
		wg.Go(func() {
			_, err := replays.Start(t.Context(), h.operator, req)
			mu.Lock()
			defer mu.Unlock()
			errs = append(errs, err)
		})
	}
	wg.Wait()
	var ok, nothing int
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, domain.ErrNothingToReplay):
			nothing++
		default:
			t.Errorf("Start = %v", err)
		}
	}
	if ok != 1 || nothing != 1 {
		t.Errorf("%d started and %d found nothing, want 1 and 1", ok, nothing)
	}
	if got := countActions(h.auditActions(t), domain.AuditReplayStarted); got != 1 {
		t.Errorf("%d replay.started entries, want 1", got)
	}
}

// TestReplayGoesOutAsAProbe: a replayed delivery to an app the hub last saw
// as unreachable goes out at once, as its probe, with no heartbeat.
func TestReplayGoesOutAsAProbe(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 1}}`)
	var mu sync.Mutex
	down := true
	h.caller.serveWith(func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
		mu.Lock()
		defer mu.Unlock()
		if down {
			return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 503}
		}
		return ok(req), nil
	})
	h.later()
	h.run(t)
	id := h.publishOrderPaid(t).ID
	if ds := h.final(t, id); ds[0].Reason != domain.FailAttemptsExhausted {
		t.Fatalf("delivery = %+v, want attempts_exhausted", ds[0])
	}
	mu.Lock()
	down = false
	mu.Unlock()

	if _, err := h.replays().Start(t.Context(), h.operator, byID(id)); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if ds := h.final(t, id); ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 2 {
		t.Errorf("delivery = %s at %d, want delivered at attempt 2", ds[0].State, ds[0].Attempts)
	}
}

func TestReplayAuditEntry(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.failOnce(t)
	started, err := h.replays().Start(t.Context(), h.operator, domain.ReplayRequest{
		Select: domain.ReplaySelection{App: "invoicer"}, Against: domain.AgainstOriginal,
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	var entry domain.AuditEntry
	if err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		entries, err := tx.AuditEntriesBefore(t.Context(), 0, 1)
		if len(entries) == 1 {
			entry = entries[0]
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var detail map[string]any
	if err := json.Unmarshal(entry.Detail, &detail); err != nil {
		t.Fatal(err)
	}
	if entry.Action != domain.AuditReplayStarted || entry.Token != h.operator.Token || len(entry.Apps) != 1 ||
		entry.Apps[0] != "invoicer" || detail["replay"] != string(started.Replay.Record.ID) || detail["count"] != 1.0 {
		t.Errorf("entry = %+v %s, want replay.started of 1 call to invoicer by the operator", entry, entry.Detail)
	}
}
