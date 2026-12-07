package core_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The tests of drafts (ADR-0026 §12). Each starts from newRuleHub: shop
// 4.0.1 and invoicer 1.2.0, paired.

// emialRule is quickstartRule with billTo misspelled, as the done-when
// edits it.
const emialRule = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.emial", "amount": "$.total", "currency": "$.currency"}}`

// eurRule is quickstartRule with a literal currency: a change that passes
// its check against invoicer 1.2.0.
const eurRule = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "\"EUR\""}}`

// draftBody is a RuleDraftRequest for rule, from base: "" for a new rule.
func draftBody(rule, source, base string) []byte {
	b := "null"
	if base != "" {
		b = fmt.Sprintf("%q", base)
	}
	return fmt.Appendf(nil, `{"source": %q, "base": %s, "rule": %s}`, source, b, rule)
}

// digest returns the active digest of rule id.
func (h *ruleHub) digest(t *testing.T, id domain.RuleID) string {
	t.Helper()
	active, err := h.rules.Active(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("Active: %v", err)
	}
	for _, r := range active.Rules {
		if r.ID == id {
			return r.Digest
		}
	}
	t.Fatalf("no active rule %s", id)
	return ""
}

func (h *ruleHub) listDrafts(t *testing.T) []core.Draft {
	t.Helper()
	drafts, err := h.drafts.List(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	return drafts
}

func TestSaveDraft(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	base := h.digest(t, "invoice-on-order")
	sub := h.feed.Subscribe(t.Context())

	saved, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", base))
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.Base != base || saved.Stale || saved.SavedBy != h.operator.Token || !saved.SavedAt.Equal(h.clock.Now()) {
		t.Errorf("Save = %+v, want base %s, not stale, saved now by the operator", saved, base)
	}
	if got := sub.Take(); !slices.Contains(got, core.TopicRuleDrafts) {
		t.Errorf("topics = %v, want rule-drafts", got)
	}
	if diff := cmp.Diff([]core.Draft{saved}, h.listDrafts(t)); diff != "" {
		t.Errorf("List (-want +got):\n%s", diff)
	}

	// A draft that fails its check is saved: the preview shows why.
	broken := `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": {"billTo": "$.customer.email"}}`
	if _, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(broken, "rules/a.yaml", base)); err != nil {
		t.Errorf("Save of a rule that fails its check: %v", err)
	}

	// A new rule.
	added := `{"rule": "audit-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice"}`
	if _, err := h.drafts.Save(t.Context(), h.operator, "audit-orders", draftBody(added, "rules/audit-orders.yaml", "")); err != nil {
		t.Errorf("Save of a new rule: %v", err)
	}
	if n := len(h.listDrafts(t)); n != 2 {
		t.Errorf("drafts = %d, want 2", n)
	}
}

func TestSaveDraftRefuses(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	base := h.digest(t, "invoice-on-order")

	_, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(quickstartRule, "rules/a.yaml", base))
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) || invalid.Problems[0].Code != domain.CodeDraftUnchanged {
		t.Errorf("a draft equal to the active rule: got %v, want draft_unchanged", err)
	}

	_, err = h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", ""))
	var stale *domain.DraftStaleError
	if !errors.As(err, &stale) || stale.Digest != base {
		t.Errorf("a new rule whose id is active: got %v, want draft_stale with the active digest", err)
	}

	_, err = h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", "sha256:"+fmt.Sprintf("%064d", 0)))
	if !errors.As(err, &stale) {
		t.Errorf("an old base: got %v, want draft_stale", err)
	}

	_, err = h.drafts.Save(t.Context(), h.shop, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", base))
	var forbidden *domain.ForbiddenError
	if !errors.As(err, &forbidden) {
		t.Errorf("an app saves: got %v, want *ForbiddenError", err)
	}
	if n := len(h.listDrafts(t)); n != 0 {
		t.Errorf("drafts = %d, want none saved", n)
	}
}

func TestSaveDraftAfterAnApplyIsStale(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	base := h.digest(t, "invoice-on-order")
	h.apply(t, eurRule) // someone applies while the operator edits

	_, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", base))
	var stale *domain.DraftStaleError
	if !errors.As(err, &stale) || stale.Digest != h.digest(t, "invoice-on-order") {
		t.Fatalf("Save: got %v, want draft_stale with the new digest", err)
	}
	// Keep my version: save again on the new base.
	if _, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order", draftBody(emialRule, "rules/a.yaml", stale.Digest)); err != nil {
		t.Errorf("Save on the new base: %v", err)
	}
}

func TestTooManyDrafts(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		for i := range domain.MaxRuleDrafts {
			err := tx.PutRuleDraft(t.Context(), domain.RuleDraft{
				Rule: domain.RuleID(fmt.Sprintf("r%d", i)), Source: "rules/r.yaml", Digest: "sha256:0", Document: []byte(`{}`),
				SavedAt: h.clock.Now(), SavedBy: h.operator.Token,
			})
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	added := `{"rule": "one-more", "on": "shop.order.paid", "call": "invoicer.create_invoice"}`
	if _, err := h.drafts.Save(t.Context(), h.operator, "one-more", draftBody(added, "rules/one-more.yaml", "")); !errors.Is(err, domain.ErrTooManyDrafts) {
		t.Errorf("a new draft past the limit: got %v, want ErrTooManyDrafts", err)
	}
	again := `{"rule": "r7", "on": "shop.order.paid", "call": "invoicer.create_invoice"}`
	if _, err := h.drafts.Save(t.Context(), h.operator, "r7", draftBody(again, "rules/r7.yaml", "")); err != nil {
		t.Errorf("saving an existing draft at the limit: %v", err)
	}
}

func TestDiscardDraft(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	if _, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order",
		draftBody(emialRule, "rules/a.yaml", h.digest(t, "invoice-on-order"))); err != nil {
		t.Fatal(err)
	}
	sub := h.feed.Subscribe(t.Context())
	if err := h.drafts.Discard(t.Context(), h.operator, "invoice-on-order"); err != nil {
		t.Fatalf("Discard: %v", err)
	}
	if got := sub.Take(); !slices.Contains(got, core.TopicRuleDrafts) {
		t.Errorf("topics = %v, want rule-drafts", got)
	}
	var notFound *domain.DraftNotFoundError
	if err := h.drafts.Discard(t.Context(), h.operator, "invoice-on-order"); !errors.As(err, &notFound) {
		t.Errorf("Discard again: got %v, want *DraftNotFoundError", err)
	}
}

func TestApplyLandsDrafts(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	slow := `{"rule": "slow", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 2}}`
	h.apply(t, quickstartRule, slow)
	quick, slowBase := h.digest(t, "invoice-on-order"), h.digest(t, "slow")
	slowEdit := `{"rule": "slow", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 4}}`
	for id, body := range map[domain.RuleID][]byte{
		"invoice-on-order": draftBody(eurRule, "rules/a.yaml", quick),
		"slow":             draftBody(slowEdit, "rules/b.yaml", slowBase),
	} {
		if _, err := h.drafts.Save(t.Context(), h.operator, id, body); err != nil {
			t.Fatalf("Save %s: %v", id, err)
		}
	}

	// The apply brings the quickstart draft's change exactly, and changes
	// slow differently.
	sub := h.feed.Subscribe(t.Context())
	slowOther := `{"rule": "slow", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 3}}`
	h.apply(t, eurRule, slowOther)
	if got := sub.Take(); !slices.Contains(got, core.TopicRuleDrafts) {
		t.Errorf("topics = %v, want rule-drafts", got)
	}
	drafts := h.listDrafts(t)
	if len(drafts) != 1 || drafts[0].Rule != "slow" || !drafts[0].Stale {
		t.Fatalf("drafts = %+v, want only slow's, stale", drafts)
	}

	// A later apply that brings the stale draft's change lands it too.
	h.apply(t, eurRule, slowEdit)
	if drafts := h.listDrafts(t); len(drafts) != 0 {
		t.Errorf("drafts after an apply that lands slow = %+v, want none", drafts)
	}
}

func TestRollbackLandsDrafts(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	first := h.digest(t, "invoice-on-order")
	h.apply(t, eurRule)
	// A draft that goes back to the quickstart rule, then a rollback to
	// revision 1, which holds exactly it.
	if _, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order",
		draftBody(quickstartRule, "rules/a.yaml", h.digest(t, "invoice-on-order"))); err != nil {
		t.Fatal(err)
	}
	restore := 1
	if _, err := h.rules.Apply(t.Context(), h.operator, domain.RuleSetRequest{BasedOn: 2, Restore: &restore}); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if h.digest(t, "invoice-on-order") != first {
		t.Fatal("the rollback didn't restore the quickstart rule")
	}
	if drafts := h.listDrafts(t); len(drafts) != 0 {
		t.Errorf("drafts after the rollback = %+v, want none", drafts)
	}
}

func TestDraftOfARemovedRuleStaysStale(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	slow := `{"rule": "slow", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`
	h.apply(t, quickstartRule, slow)
	if _, err := h.drafts.Save(t.Context(), h.operator, "invoice-on-order",
		draftBody(emialRule, "rules/a.yaml", h.digest(t, "invoice-on-order"))); err != nil {
		t.Fatal(err)
	}
	h.apply(t, slow)
	drafts := h.listDrafts(t)
	if len(drafts) != 1 || !drafts[0].Stale {
		t.Errorf("drafts after the rule was removed = %+v, want it, stale", drafts)
	}
}
