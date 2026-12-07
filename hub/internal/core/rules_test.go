package core_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestApplyStoresARevision(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	sub := h.feed.Subscribe(t.Context())

	empty, err := h.rules.Active(t.Context(), h.operator)
	if err != nil || empty.Revision != 0 || empty.Rules != nil {
		t.Fatalf("Active before any apply = %+v, %v; want revision 0", empty, err)
	}
	planned, err := h.rules.Plan(t.Context(), h.operator, h.request(t, quickstartRule))
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	h.clock.Advance(time.Minute)
	applied := h.apply(t, quickstartRule)

	wantRule := domain.PlannedRule{ID: "invoice-on-order", Change: domain.RuleAdded}
	if len(planned.Rules) != 1 || planned.Rules[0].ID != wantRule.ID || planned.Rules[0].Change != wantRule.Change ||
		planned.Revision != 0 || planned.BasedOn != 0 {
		t.Errorf("Plan = %+v, want invoice-on-order added on revision 0", planned)
	}
	check := applied.Rules[0].Check
	if check.From.String() != "shop@4.0.1" || check.To.String() != "invoicer@1.2.0" ||
		!cmp.Equal(check.Fields, []string{"amount", "billTo", "currency"}) || len(check.Unchecked) != 0 {
		t.Errorf("Check = %+v, want shop 4.0.1 to invoicer 1.2.0 with three checked fields", check)
	}
	if applied.BasedOn != 0 || applied.Revision != 1 || !applied.AppliedAt.Equal(h.clock.Now()) {
		t.Errorf("Apply = %+v, want revision 1 on 0, applied now", applied)
	}
	if got := sub.Take(); !cmp.Equal(got, []core.Topic{core.TopicAudit, core.TopicRules}) {
		t.Errorf("published %v, want audit and rules", got)
	}

	active, err := h.rules.Active(t.Context(), h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if active.Revision != 1 || active.AppliedBy != h.operator.Token || active.Commit != "main@4f2a91c" ||
		len(active.Rules) != 1 || active.Rules[0].Source != "rules/a.yaml" {
		t.Errorf("Active = %+v, want revision 1 by the operator's token from rules/a.yaml", active)
	}
}

func TestApplyWithoutChangesStoresNothing(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	first := h.apply(t, quickstartRule)
	sub := h.feed.Subscribe(t.Context())
	h.clock.Advance(time.Hour)

	again := h.apply(t, quickstartRule)

	if again.Revision != 1 || again.BasedOn != 1 || !again.AppliedAt.Equal(first.AppliedAt) || again.Rules[0].Change != domain.RuleUnchanged {
		t.Errorf("Apply again = %+v, want revision 1 unchanged", again)
	}
	if got := sub.Take(); len(got) != 0 {
		t.Errorf("published %v, want nothing", got)
	}

	// A new source is a change, and removing every rule is one too.
	req := h.request(t, quickstartRule)
	req.Rules[0].Source = "rules/moved.yaml"
	moved, err := h.rules.Apply(t.Context(), h.operator, req)
	if err != nil || moved.Revision != 2 || moved.Rules[0].Change != domain.RuleChanged {
		t.Errorf("Apply from a new source = %+v, %v; want revision 2, changed", moved, err)
	}
	cleared := h.apply(t)
	if cleared.Revision != 3 || len(cleared.Rules) != 1 || cleared.Rules[0].Change != domain.RuleRemoved {
		t.Errorf("Apply of no rules = %+v, want revision 3 removing invoice-on-order", cleared)
	}
}

func TestApplyOnAnOldRevision(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	stale := h.request(t, quickstartRule)
	h.apply(t, quickstartRule)

	stale.Commit = "main@0000000"
	_, err := h.rules.Apply(t.Context(), h.operator, stale)
	var changed *domain.RulesChangedError
	if !errors.As(err, &changed) || changed.BasedOn != 0 || changed.Revision != 1 {
		t.Errorf("got %v, want a *RulesChangedError from 0 to 1", err)
	}
}

func TestApplyWhenAContractChangesDuringTheCheck(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	rules := core.NewRules(&onUpdate{Store: h.store, before: func() {
		h.publish(t, invoicerManifest("1.3.0", "http"))
	}}, h.feed, h.clock.Now, &counterRandom{}, core.Hooks{})

	_, err := rules.Apply(t.Context(), h.operator, h.request(t, quickstartRule))
	if !errors.Is(err, domain.ErrContractsChanged) {
		t.Errorf("got %v, want ErrContractsChanged", err)
	}
	if active, _ := h.rules.Active(t.Context(), h.operator); active.Revision != 0 {
		t.Errorf("active revision = %d, want nothing stored", active.Revision)
	}
}

func TestPlanReportsEveryProblem(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	misspelled := `{"rule": "emial", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.emial", "amount": "$.total", "currency": "$.currency"}}`
	noApp := `{"rule": "no-app", "on": "shop.order.paid", "call": "crm.add_contact"}`
	noEvent := `{"rule": "no-event", "on": "shop.order.shipped", "call": "invoicer.create_invoice",
		"map": {"billTo": "\"x\"", "amount": "1", "currency": "\"EUR\""}}`

	for _, use := range []func(context.Context, domain.Principal, domain.RuleSetRequest) (domain.RulePlan, error){
		h.rules.Plan, h.rules.Apply,
	} {
		_, err := use(t.Context(), h.operator, h.request(t, misspelled, noApp, noEvent))
		var invalid *domain.InvalidRulesError
		if !errors.As(err, &invalid) {
			t.Fatalf("got %v, want an *InvalidRulesError", err)
		}
		want := []validate.Problem{
			{Code: validate.CodeSourceNotFound, At: "/rules/0/rule/map/billTo"},
			{Code: validate.CodeAppNotFound, At: "/rules/1/rule/call"},
			{Code: validate.CodeEventNotFound, At: "/rules/2/rule/on"},
		}
		if diff := cmp.Diff(want, invalid.Problems, ignoreMessages); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	}
	if active, _ := h.rules.Active(t.Context(), h.operator); active.Revision != 0 {
		t.Errorf("active revision = %d, want nothing stored", active.Revision)
	}
}

func TestOnlyTheOperatorUsesRules(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	req := h.request(t, quickstartRule)
	_, err := h.rules.Active(t.Context(), h.shop)
	wantForbidden(t, "Active", err)
	_, err = h.rules.Plan(t.Context(), h.shop, req)
	wantForbidden(t, "Plan", err)
	_, err = h.rules.Apply(t.Context(), h.shop, req)
	wantForbidden(t, "Apply", err)
}
