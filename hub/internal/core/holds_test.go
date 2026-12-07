package core_test

import (
	"errors"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The tests of pausing, resuming and pinning rules (ADR-0022 §12). Each
// starts from newRuleHub: shop 4.0.1 and invoicer 1.2.0, paired. slowRule
// uses invoicer too, but nothing a change to create_invoice touches.

// noCurrencyRule is quickstartRule changed to stop mapping currency.
const noCurrencyRule = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total"}}`

var currencyProperty = regexp.MustCompile(`,\s*"currency":\{"type":"string","pattern":"[^"]*"\}`)

// invoicerNoCurrency is invoicerManifest with currency gone from
// create_invoice's input, which then takes no other member: a breaking
// change for the quickstart rule, which maps currency.
func invoicerNoCurrency(version string) []byte {
	m := strings.Replace(string(invoicerManifest(version, "http")), `"required":["billTo","amount","currency"]`,
		`"required":["billTo","amount"],"additionalProperties":false`, 1)
	return []byte(currencyProperty.ReplaceAllString(m, ""))
}

// pausedHub applies rules, then publishes invoicer 2.0.0 without
// currency, which pauses the quickstart rule.
func pausedHub(t *testing.T, rules ...string) *ruleHub {
	t.Helper()
	h := newRuleHub(t)
	h.apply(t, rules...)
	h.publish(t, invoicerNoCurrency("2.0.0"))
	if s := h.state(t, "invoice-on-order"); !s.Paused() {
		t.Fatalf("the quickstart rule is running after 2.0.0: %+v", s)
	}
	return h
}

// state returns one rule's state.
func (h *ruleHub) state(t *testing.T, id domain.RuleID) domain.RuleState {
	t.Helper()
	states, err := h.rules.States(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("States: %v", err)
	}
	for _, s := range states {
		if s.Rule == id {
			return s
		}
	}
	t.Fatalf("no rule %s in %+v", id, states)
	return domain.RuleState{}
}

// ruleActions lists the rule.paused, rule.resumed, rule.pinned and
// rule.unpinned entries of the audit log, oldest first.
func (h *ruleHub) ruleActions(t *testing.T) []domain.AuditAction {
	t.Helper()
	var entries []domain.AuditEntry
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		entries, err = tx.AuditEntriesAfter(t.Context(), 0, 10_000)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	holds := []domain.AuditAction{domain.AuditRulePaused, domain.AuditRuleResumed, domain.AuditRulePinned, domain.AuditRuleUnpinned}
	var out []domain.AuditAction
	for _, e := range entries {
		if slices.Contains(holds, e.Action) {
			out = append(out, e.Action)
		}
	}
	return out
}

// invoices returns the create_invoice requests the invoicer got.
func (h *ruleHub) invoices() []domain.CallRequest {
	var out []domain.CallRequest
	for _, req := range h.caller.requests() {
		if req.Action == "create_invoice" {
			out = append(out, req)
		}
	}
	return out
}

// deliveryOf returns the event's delivery for rule.
func (h *ruleHub) deliveryOf(t *testing.T, id domain.EventID, rule domain.RuleID) domain.Delivery {
	t.Helper()
	_, ds := h.event(t, id)
	for _, d := range ds {
		if d.Rule == rule {
			return d
		}
	}
	t.Fatalf("event %s has no delivery for %s: %+v", id, rule, ds)
	return domain.Delivery{}
}

// TestPublishPausesTheAffectedRules: a breaking change pauses exactly the
// rules its check finds affected, holds their pending deliveries, and
// holds the events that arrive after it, unmapped. A version that brings
// the field back resumes the rule, and each held event is delivered once.
func TestPublishPausesTheAffectedRules(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule, slowRule)
	before := h.publishOrderPaid(t).ID

	h.publish(t, invoicerNoCurrency("2.0.0"))
	check, err := h.registry.Check(t.Context(), h.operator, "invoicer")
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if diff := cmp.Diff([]string{"invoice-on-order"}, check.Report.Affected()); diff != "" {
		t.Errorf("Affected (-want +got):\n%s", diff)
	}
	for rule, paused := range map[domain.RuleID]bool{"invoice-on-order": true, "slow-on-order": false} {
		if got := h.state(t, rule); got.Paused() != paused {
			t.Errorf("%s paused = %t, want %t", rule, got.Paused(), paused)
		}
	}
	pause := h.state(t, "invoice-on-order").Pauses[0]
	if pause.Cause != domain.PauseContract || pause.App != "invoicer" || pause.Good.String() != "1.2.0" ||
		pause.Broken.String() != "2.0.0" || len(pause.Findings) == 0 {
		t.Errorf("pause = %+v, want a contract pause by invoicer, from 1.2.0 to 2.0.0, with findings", pause)
	}

	held := h.deliveryOf(t, before, "invoice-on-order")
	if held.State != domain.DeliveryPaused || held.Params == nil || !held.DueAt.IsZero() {
		t.Errorf("the pending delivery = %+v, want paused, still mapped", held)
	}
	if d := h.deliveryOf(t, before, "slow-on-order"); d.State != domain.DeliveryPending {
		t.Errorf("the other rule's delivery = %s, want pending", d.State)
	}
	after := h.publishOrderPaid(t).ID
	if d := h.deliveryOf(t, after, "invoice-on-order"); d.State != domain.DeliveryPaused || d.Params != nil || d.Problems != nil {
		t.Errorf("an event for the paused rule = %+v, want held, unmapped", d)
	}
	if got := h.state(t, "invoice-on-order").Held; got != 2 {
		t.Errorf("held = %d, want 2", got)
	}

	// The other rule still runs; nothing reaches create_invoice.
	h.run(t)
	h.waitForDelivered(t, after, "slow-on-order")
	if n := len(h.invoices()); n != 0 {
		t.Fatalf("create_invoice got %d calls while paused, want 0", n)
	}

	h.publish(t, invoicerManifest("2.1.0", "http"))
	if s := h.state(t, "invoice-on-order"); s.Paused() || s.Held != 0 {
		t.Errorf("after 2.1.0: %+v, want running with nothing held", s)
	}
	for _, id := range []domain.EventID{before, after} {
		for _, d := range h.final(t, id) {
			if d.State != domain.DeliveryDelivered || d.Attempts != 1 {
				t.Errorf("%s by %s = %s at %d, want delivered first try", id, d.Rule, d.State, d.Attempts)
			}
		}
	}
	sent := h.invoices()
	if len(sent) != 2 || sent[0].ID == sent[1].ID {
		t.Fatalf("create_invoice got %+v, want one call per event", sent)
	}
	for _, req := range sent {
		if string(req.Params) != `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}` || req.Pinned.String() != "" {
			t.Errorf("sent %s pinned %q, want the mapped input, unpinned", req.Params, req.Pinned)
		}
	}
	want := []domain.AuditAction{domain.AuditRulePaused, domain.AuditRuleResumed}
	if diff := cmp.Diff(want, h.ruleActions(t)); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
}

// waitForDelivered waits until the event's delivery for rule is delivered.
func (h *ruleHub) waitForDelivered(t *testing.T, id domain.EventID, rule domain.RuleID) {
	t.Helper()
	eventually(t, string(rule)+" delivered", func() bool {
		return h.deliveryOf(t, id, rule).State == domain.DeliveryDelivered
	})
}

// TestChangedRuleRunsItsNewMap: an apply that changes a paused rule
// resumes it, and its held events run the new map under the new revision.
func TestChangedRuleRunsItsNewMap(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	id := h.publishOrderPaid(t).ID

	plan := h.apply(t, noCurrencyRule)
	if r := plan.Rules[0]; r.Change != domain.RuleChanged || !r.Resumes || r.Paused || r.PausedBy != nil || r.Activity == nil || r.Activity.Held != 1 {
		t.Errorf("planned = %+v, want changed, resuming, with 1 held", r)
	}
	if s := h.state(t, "invoice-on-order"); s.Paused() {
		t.Errorf("after the apply: %+v, want running", s)
	}
	h.run(t)
	ds := h.final(t, id)
	if ds[0].State != domain.DeliveryDelivered || ds[0].RuleSet != plan.Revision {
		t.Errorf("delivery = %s under %d, want delivered under %d", ds[0].State, ds[0].RuleSet, plan.Revision)
	}
	sent := h.invoices()
	if len(sent) != 1 || string(sent[0].Params) != `{"amount":129.9,"billTo":"ana@example.com"}` {
		t.Errorf("create_invoice got %+v, want one call with the new map's input", sent)
	}
	want := []domain.AuditAction{domain.AuditRulePaused, domain.AuditRuleResumed}
	if diff := cmp.Diff(want, h.ruleActions(t)); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
}

// TestChangedRuleStaysPausedByHand: a change ends a rule's contract pauses
// but not its manual one, so the plan names only that one.
func TestChangedRuleStaysPausedByHand(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	if _, err := h.rules.Pause(t.Context(), h.operator, "invoice-on-order"); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	r := h.apply(t, noCurrencyRule).Rules[0]
	if r.Change != domain.RuleChanged || !r.Paused || r.Resumes {
		t.Errorf("planned = %+v, want changed, staying paused", r)
	}
	if len(r.PausedBy) != 1 || r.PausedBy[0].Cause != domain.PauseManual {
		t.Errorf("paused by %+v, want only the manual pause", r.PausedBy)
	}
	if s := h.state(t, "invoice-on-order"); len(s.Pauses) != 1 || s.Pauses[0].Cause != domain.PauseManual {
		t.Errorf("after the apply: %+v, want only the manual pause", s.Pauses)
	}
}

// TestResume: resume passes when the rule works with the contracts it is
// held to, and fails with the check's problems otherwise.
func TestResume(t *testing.T) {
	t.Parallel()

	t.Run("a manual pause", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		if s, err := h.rules.Pause(t.Context(), h.operator, "invoice-on-order"); err != nil || !s.Paused() {
			t.Fatalf("Pause = %+v, %v; want paused", s, err)
		}
		id := h.publishOrderPaid(t).ID
		s, err := h.rules.Resume(t.Context(), h.operator, "invoice-on-order")
		if err != nil || s.Paused() || s.Held != 0 {
			t.Fatalf("Resume = %+v, %v; want running with nothing held", s, err)
		}
		h.run(t)
		if d := h.final(t, id)[0]; d.State != domain.DeliveryDelivered {
			t.Errorf("the held event = %s, want delivered", d.State)
		}
		want := []domain.AuditAction{domain.AuditRulePaused, domain.AuditRuleResumed}
		if diff := cmp.Diff(want, h.ruleActions(t)); diff != "" {
			t.Errorf("audit (-want +got):\n%s", diff)
		}
	})

	t.Run("a rule the contract still breaks", func(t *testing.T) {
		t.Parallel()
		h := pausedHub(t, quickstartRule)
		_, err := h.rules.Resume(t.Context(), h.operator, "invoice-on-order")
		var incompatible *domain.RuleIncompatibleError
		if !errors.As(err, &incompatible) || len(incompatible.Problems) == 0 || incompatible.Rule != "invoice-on-order" {
			t.Fatalf("Resume = %v, want a *RuleIncompatibleError with problems", err)
		}
		for _, p := range incompatible.Problems {
			if !strings.HasPrefix(p.At, "/map/currency") {
				t.Errorf("problem %+v, want it at /map/currency", p)
			}
		}
		if s := h.state(t, "invoice-on-order"); !s.Paused() {
			t.Errorf("after a failed resume: %+v, want paused", s)
		}
	})

	t.Run("a running rule", func(t *testing.T) {
		t.Parallel()
		h := newRuleHub(t)
		h.apply(t, quickstartRule)
		if s, err := h.rules.Resume(t.Context(), h.operator, "invoice-on-order"); err != nil || s.Paused() {
			t.Errorf("Resume = %+v, %v; want running", s, err)
		}
		if got := h.ruleActions(t); len(got) != 0 {
			t.Errorf("audit = %v, want nothing written", got)
		}
	})
}

// TestPin: a pin holds the rule's input to an earlier version, which ends
// that app's pause; deleting it pauses the rule again.
func TestPin(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	id := h.publishOrderPaid(t).ID

	s, err := h.rules.Pin(t.Context(), h.operator, "invoice-on-order", "invoicer", "1.2.0")
	if err != nil {
		t.Fatalf("Pin: %v", err)
	}
	if s.Paused() || len(s.Pins) != 1 || s.Pins[0].Version.String() != "1.2.0" || s.Pins[0].By != h.operator.Token {
		t.Errorf("after Pin: %+v, want running, pinned to 1.2.0 by the operator", s)
	}
	h.run(t)
	d := h.final(t, id)[0]
	if d.State != domain.DeliveryDelivered {
		t.Fatalf("the held event = %s %s, want delivered", d.State, d.Reason)
	}
	// 2.0.0 takes no currency: only 1.2.0's input lets this call out.
	sent := h.invoices()
	if len(sent) != 1 || sent[0].Pinned.String() != "1.2.0" ||
		string(sent[0].Params) != `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}` {
		t.Fatalf("create_invoice got %+v, want one call with currency, pinned to 1.2.0", sent)
	}
	rec := h.records(t, d.Call)[0]
	if rec.Pinned.String() != "1.2.0" || rec.Version.String() != "2.0.0" || rec.Outcome != domain.CallOK {
		t.Errorf("record = pinned %q, version %s, %s; want pinned 1.2.0, version 2.0.0, ok", rec.Pinned, rec.Version, rec.Outcome)
	}

	s, err = h.rules.Unpin(t.Context(), h.operator, "invoice-on-order", "invoicer")
	if err != nil {
		t.Fatalf("Unpin: %v", err)
	}
	if !s.Paused() || len(s.Pins) != 0 || s.Pauses[0].Good.String() != "1.2.0" || s.Pauses[0].Broken.String() != "2.0.0" {
		t.Errorf("after Unpin: %+v, want paused again from 1.2.0 to 2.0.0, unpinned", s)
	}
	want := []domain.AuditAction{
		domain.AuditRulePaused, domain.AuditRulePinned, domain.AuditRuleResumed, domain.AuditRuleUnpinned, domain.AuditRulePaused,
	}
	if diff := cmp.Diff(want, h.ruleActions(t)); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
}

// TestPinEndsWhenItIsNotNeeded: a publish that works for the rule, or
// makes the pinned version current again, ends the pin.
func TestPinEndsWhenItIsNotNeeded(t *testing.T) {
	t.Parallel()
	for name, manifest := range map[string][]byte{
		"a compatible version": invoicerManifest("2.1.0", "http"),
		"the pinned version":   invoicerManifest("1.2.0", "http"),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := pausedHub(t, quickstartRule)
			if _, err := h.rules.Pin(t.Context(), h.operator, "invoice-on-order", "invoicer", "1.2.0"); err != nil {
				t.Fatalf("Pin: %v", err)
			}
			h.publish(t, manifest)
			if s := h.state(t, "invoice-on-order"); s.Paused() || len(s.Pins) != 0 {
				t.Errorf("after the publish: %+v, want running and unpinned", s)
			}
			if got := h.ruleActions(t); got[len(got)-1] != domain.AuditRuleUnpinned {
				t.Errorf("audit = %v, want it to end with rule.unpinned", got)
			}
		})
	}
}

// TestPinRefuses: a pin names an app the rule uses, and a stored version
// that isn't current.
func TestPinRefuses(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	for _, tt := range []struct {
		app     domain.AppID
		version string
		want    any
	}{
		{"crm", "1.0.0", new(*domain.PinAppUnusedError)},
		{"invoicer", "2.0.0", new(*domain.PinCurrentError)},
		{"invoicer", "9.9.9", new(*domain.NotFoundError)},
	} {
		_, err := h.rules.Pin(t.Context(), h.operator, "invoice-on-order", tt.app, tt.version)
		if !errors.As(err, tt.want) {
			t.Errorf("Pin(%s, %s) = %v, want %T", tt.app, tt.version, err, tt.want)
		}
	}
	_, err := h.rules.Pin(t.Context(), h.operator, "no-such-rule", "invoicer", "1.2.0")
	var notFound *domain.RuleNotFoundError
	if !errors.As(err, &notFound) {
		t.Errorf("Pin of an unknown rule = %v, want a *RuleNotFoundError", err)
	}
	if got := h.ruleActions(t); len(got) != 1 {
		t.Errorf("audit = %v, want only the pause", got)
	}
}

// TestRemovingARuleDropsWhatItHolds: a paused rule removed from the set
// fails its held deliveries as rule_removed, and its pause goes.
func TestRemovingARuleDropsWhatItHolds(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule, slowRule)
	id := h.publishOrderPaid(t).ID

	plan, err := h.rules.Apply(t.Context(), h.operator, h.request(t, slowRule))
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	removed := plan.Rules[slices.IndexFunc(plan.Rules, func(r domain.PlannedRule) bool { return r.ID == "invoice-on-order" })]
	if removed.Change != domain.RuleRemoved || removed.Activity == nil || removed.Activity.Held != 1 {
		t.Errorf("planned = %+v, want removed with 1 held", removed)
	}
	if d := h.deliveryOf(t, id, "invoice-on-order"); d.State != domain.DeliveryFailed || d.Reason != domain.FailRuleRemoved {
		t.Errorf("held delivery = %s %s, want failed as rule_removed", d.State, d.Reason)
	}
	var pauses []domain.RulePause
	err = h.store.View(t.Context(), func(tx core.ReadTx) error {
		pauses, err = tx.RulePauses(t.Context())
		return err
	})
	if err != nil || len(pauses) != 0 {
		t.Errorf("pauses = %+v, %v; want none", pauses, err)
	}
}

// TestApplyWithAPausedRule: an unchanged paused rule that fails its check
// doesn't refuse the set, and says why it stays paused; an unchanged
// running rule that fails does.
func TestApplyWithAPausedRule(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)

	plan := h.apply(t, quickstartRule, slowRule)
	row := plan.Rules[slices.IndexFunc(plan.Rules, func(r domain.PlannedRule) bool { return r.ID == "invoice-on-order" })]
	if row.Change != domain.RuleUnchanged || !row.Paused || row.Resumes || len(row.Problems) == 0 ||
		row.Check.From.App != "" {
		t.Errorf("planned = %+v, want unchanged, staying paused, with problems and no check", row)
	}
	if len(row.PausedBy) != 1 || row.PausedBy[0].Cause != domain.PauseContract || row.PausedBy[0].App != "invoicer" || row.PausedBy[0].Broken.String() != "2.0.0" {
		t.Errorf("paused by %+v, want the contract pause at invoicer@2.0.0", row.PausedBy)
	}

	// A running rule fails its check only if its contract changed under
	// it, which a pause prevents: take the pause away by hand.
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		return tx.DeleteRulePause(t.Context(), "invoice-on-order", "invoicer")
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = h.rules.Apply(t.Context(), h.operator, h.request(t, quickstartRule))
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) {
		t.Errorf("Apply = %v, want an *InvalidRulesError", err)
	}
}

// TestPausedDeliveriesExpire: a held delivery fails as expired 72 hours
// after its event, like a pending one.
func TestPausedDeliveriesExpire(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	id := h.publishOrderPaid(t).ID
	h.run(t)

	h.clock.Advance(domain.DeliveryExpiry + time.Millisecond)
	h.dispatcher.Notify()
	d := h.waitFor(t, id, "expired", func(d domain.Delivery) bool { return d.State == domain.DeliveryFailed })
	if d.Reason != domain.FailExpired || d.Attempts != 0 {
		t.Errorf("delivery = %s at %d, want expired with no attempt", d.Reason, d.Attempts)
	}
	if n := len(h.invoices()); n != 0 {
		t.Errorf("create_invoice got %d calls, want 0", n)
	}
}

// TestRestartWhilePaused: pauses and held events live in the store, so use
// cases built afresh on it, as after a restart, release and deliver them.
func TestRestartWhilePaused(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	ids := []domain.EventID{h.publishOrderPaid(t).ID, h.publishOrderPaid(t).ID}

	// The hub restarts: everything but the store is new.
	h.dispatcher = core.NewDispatcher(h.store, h.calls, h.clock.Now, zeros{}, h.logger(), 2, h.activity.Changed)
	h.registry = core.NewRegistry(h.store, h.feed, h.clock.Now, streamRandom(3), core.Hooks{Wake: h.dispatcher.Notify})
	h.rules = core.NewRules(h.store, h.feed, h.clock.Now, streamRandom(4), core.Hooks{})
	if s := h.state(t, "invoice-on-order"); !s.Paused() || s.Held != 2 {
		t.Fatalf("after the restart: %+v, want paused with 2 held", s)
	}
	h.run(t)

	h.publish(t, invoicerManifest("2.1.0", "http"))
	for _, id := range ids {
		if d := h.final(t, id)[0]; d.State != domain.DeliveryDelivered {
			t.Errorf("%s = %s, want delivered", id, d.State)
		}
	}
	if n := len(h.invoices()); n != 2 {
		t.Errorf("create_invoice got %d calls, want 2", n)
	}
}
