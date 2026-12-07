package core_test

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// notesRule is a second rule on the quickstart's apps, so a set can hold two.
const notesRule = `{"rule": "notes-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "\"EUR\""}}`

// restore asks to restore revision on top of the active set.
func (h *ruleHub) restore(t *testing.T, revision int) domain.RuleSetRequest {
	t.Helper()
	req := h.request(t)
	req.Commit, req.Rules, req.Restore = "", nil, &revision
	return req
}

func TestRestoreAppliesAnOlderRevisionAgain(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	second := h.request(t, quickstartRule, notesRule)
	second.Commit = "main@1d0e9aa"
	if _, err := h.rules.Apply(t.Context(), h.operator, second); err != nil {
		t.Fatal(err)
	}

	plan, err := h.rules.Plan(t.Context(), h.operator, h.restore(t, 1))
	if err != nil {
		t.Fatalf("Plan restore 1: %v", err)
	}
	changes := map[domain.RuleID]domain.RuleChange{}
	for _, r := range plan.Rules {
		changes[r.ID] = r.Change
	}
	want := map[domain.RuleID]domain.RuleChange{"invoice-on-order": domain.RuleUnchanged, "notes-on-order": domain.RuleRemoved}
	if diff := cmp.Diff(want, changes); diff != "" || plan.BasedOn != 2 {
		t.Errorf("Plan restore 1 based on %d (-want +got):\n%s", plan.BasedOn, diff)
	}

	h.clock.Advance(time.Minute)
	applied, err := h.rules.Apply(t.Context(), h.operator, h.restore(t, 1))
	if err != nil || applied.Revision != 3 || applied.BasedOn != 2 {
		t.Fatalf("Apply restore 1 = %+v, %v; want revision 3 on 2", applied, err)
	}
	active, err := h.rules.Active(t.Context(), h.operator)
	if err != nil {
		t.Fatal(err)
	}
	// The new revision keeps the restored revision's commit and sources.
	if active.Revision != 3 || active.Commit != "main@4f2a91c" || len(active.Rules) != 1 ||
		active.Rules[0].ID != "invoice-on-order" || active.Rules[0].Source != "rules/a.yaml" {
		t.Errorf("Active = %+v, want revision 3 from main@4f2a91c with invoice-on-order", active)
	}

	// Revision 0 is the empty set.
	cleared, err := h.rules.Apply(t.Context(), h.operator, h.restore(t, 0))
	if err != nil || cleared.Revision != 4 || len(cleared.Rules) != 1 || cleared.Rules[0].Change != domain.RuleRemoved {
		t.Errorf("Apply restore 0 = %+v, %v; want revision 4 removing everything", cleared, err)
	}
}

func TestRestoreOfAnUnknownRevision(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	for _, use := range []func(context.Context, domain.Principal, domain.RuleSetRequest) (domain.RulePlan, error){
		h.rules.Plan, h.rules.Apply,
	} {
		_, err := use(t.Context(), h.operator, h.restore(t, 7))
		var missing *domain.RevisionNotFoundError
		if !errors.As(err, &missing) || missing.Revision != 7 {
			t.Errorf("got %v, want a *RevisionNotFoundError for 7", err)
		}
	}
	_, err := h.rules.Revision(t.Context(), h.operator, 7)
	var missing *domain.RevisionNotFoundError
	if !errors.As(err, &missing) {
		t.Errorf("Revision(7) = %v, want a *RevisionNotFoundError", err)
	}
}

func TestRestoreRefusedByANewerContract(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, notesRule, quickstartRule)
	h.apply(t)
	h.publish(t, invoicerWithout("3.0.0"))

	_, err := h.rules.Apply(t.Context(), h.operator, h.restore(t, 1))
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidRulesError", err)
	}
	// Problems index the revision's rules, which it orders by id.
	want := []validate.Problem{
		{Code: validate.CodeActionNotFound, At: "/rules/0/rule/call"},
		{Code: validate.CodeActionNotFound, At: "/rules/1/rule/call"},
	}
	if diff := cmp.Diff(want, invalid.Problems, ignoreMessages); diff != "" {
		t.Errorf("problems (-want +got):\n%s", diff)
	}
	if active, _ := h.rules.Active(t.Context(), h.operator); active.Revision != 2 {
		t.Errorf("active revision = %d, want 2: a refused rollback changes nothing", active.Revision)
	}
}

func TestRevisionReadsAnyRevision(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.apply(t, quickstartRule, notesRule)

	first, err := h.rules.Revision(t.Context(), h.operator, 1)
	if err != nil || first.Revision != 1 || len(first.Rules) != 1 || first.Commit != "main@4f2a91c" {
		t.Errorf("Revision(1) = %+v, %v; want revision 1 with one rule", first, err)
	}
	empty, err := h.rules.Revision(t.Context(), h.operator, 0)
	if err != nil || empty.Revision != 0 || len(empty.Rules) != 0 {
		t.Errorf("Revision(0) = %+v, %v; want the empty set", empty, err)
	}
	_, err = h.rules.Revision(t.Context(), h.shop, 1)
	wantForbidden(t, "Revision", err)
}

func TestPlanReportsEachActiveRulesActivity(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule, notesRule)
	h.clock.Advance(time.Minute)
	ranAt := h.clock.Now()
	// The dispatcher isn't running, so both deliveries stay pending.
	h.publishOrderPaid(t)
	h.clock.Advance(time.Hour)

	added := `{"rule": "new-rule", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "\"USD\""}}`
	changed := `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "\"USD\""}}`
	plan, err := h.rules.Plan(t.Context(), h.operator, h.request(t, added, changed))
	if err != nil {
		t.Fatal(err)
	}
	got := map[domain.RuleID]*domain.RuleActivity{}
	for _, r := range plan.Rules {
		got[r.ID] = r.Activity
	}
	ran := &domain.RuleActivity{LastRanAt: ranAt, Queued: 1}
	want := map[domain.RuleID]*domain.RuleActivity{"new-rule": nil, "invoice-on-order": ran, "notes-on-order": ran}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("activity (-want +got):\n%s", diff)
	}

	// A rule that never ran has a zero time and nothing queued.
	h.apply(t, added, changed)
	again, err := h.rules.Plan(t.Context(), h.operator, h.request(t, added))
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range again.Rules {
		if r.ID == "new-rule" && (r.Activity == nil || !r.Activity.LastRanAt.IsZero() || r.Activity.Queued != 0) {
			t.Errorf("new-rule's activity = %+v, want never ran", r.Activity)
		}
	}
}

func TestEveryStoredRevisionIsAudited(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	audit := &auditRecorder{Store: h.store}
	rules := core.NewRules(audit, h.feed, h.clock.Now, streamRandom(3), core.Hooks{})
	apply := func(req domain.RuleSetRequest) error {
		_, err := rules.Apply(t.Context(), h.operator, req)
		return err
	}

	if err := apply(h.request(t, quickstartRule, notesRule)); err != nil {
		t.Fatal(err)
	}
	if err := apply(h.request(t, quickstartRule)); err != nil {
		t.Fatal(err)
	}
	// A no-op and a conflict store no revision, so they log nothing.
	if err := apply(h.request(t, quickstartRule)); err != nil {
		t.Fatal(err)
	}
	stale := h.request(t)
	stale.BasedOn = 1
	var changed *domain.RulesChangedError
	if err := apply(stale); !errors.As(err, &changed) {
		t.Fatalf("stale apply = %v, want a *RulesChangedError", err)
	}
	h.clock.Advance(time.Minute)
	if err := apply(h.restore(t, 1)); err != nil {
		t.Fatal(err)
	}

	entries := audit.taken()
	if len(entries) != 3 {
		t.Fatalf("got %d audit entries, want 3: %+v", len(entries), entries)
	}
	type detail struct {
		Revision, BasedOn int
		Commit            string
		Restores          *int
		Added             []string
		Changed           []string
		Removed           []string
		Unchanged         int
	}
	one := 1
	wants := []struct {
		action domain.AuditAction
		detail detail
	}{
		{domain.AuditRuleApplied, detail{
			Revision: 1, Commit: "main@4f2a91c",
			Added: []string{"invoice-on-order", "notes-on-order"}, Changed: []string{}, Removed: []string{},
		}},
		{domain.AuditRuleApplied, detail{
			Revision: 2, BasedOn: 1, Commit: "main@4f2a91c",
			Added: []string{}, Changed: []string{}, Removed: []string{"notes-on-order"}, Unchanged: 1,
		}},
		{domain.AuditRuleRolledBack, detail{
			Revision: 3, BasedOn: 2, Commit: "main@4f2a91c", Restores: &one,
			Added: []string{"notes-on-order"}, Changed: []string{}, Removed: []string{}, Unchanged: 1,
		}},
	}
	for i, e := range entries {
		var got detail
		if err := json.Unmarshal(e.Detail, &got); err != nil {
			t.Fatalf("entry %d's detail: %v", i, err)
		}
		if e.Actor != domain.AuditByOperator || e.Token != h.operator.Token || e.App != "" || e.Action != wants[i].action {
			t.Errorf("entry %d = %+v, want %s by the operator's token", i, e, wants[i].action)
		}
		if diff := cmp.Diff(wants[i].detail, got); diff != "" {
			t.Errorf("entry %d's detail (-want +got):\n%s", i, diff)
		}
	}
	if !entries[2].At.Equal(h.clock.Now()) || entries[0].ID >= entries[2].ID {
		t.Errorf("entries at %v with ids %s, %s; want the rollback now, sorting after the first apply",
			entries[2].At, entries[0].ID, entries[2].ID)
	}
}

// auditRecorder wraps a store and keeps the audit entries of every Update
// that committed.
type auditRecorder struct {
	core.Store
	mu      sync.Mutex
	entries []domain.AuditEntry
}

func (s *auditRecorder) Update(ctx context.Context, fn func(core.Tx) error) error {
	var pending []domain.AuditEntry
	err := s.Store.Update(ctx, func(tx core.Tx) error {
		pending = nil
		return fn(auditTx{Tx: tx, add: func(e domain.AuditEntry) { pending = append(pending, e) }})
	})
	if err == nil {
		s.mu.Lock()
		s.entries = append(s.entries, pending...)
		s.mu.Unlock()
	}
	return err
}

func (s *auditRecorder) taken() []domain.AuditEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.entries
}

type auditTx struct {
	core.Tx
	add func(domain.AuditEntry)
}

func (tx auditTx) AddAuditEntry(ctx context.Context, e domain.AuditEntry) error {
	tx.add(e)
	return tx.Tx.AddAuditEntry(ctx, e)
}
