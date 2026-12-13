package core_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The tests of comparing any two stored versions of an app (ADR-0023 §11).
// Each starts from newRuleHub: shop 4.0.1 and invoicer 1.2.0, paired.

// billOnOrderRule calls create_invoice without currency, so it still works
// with invoicerNoCurrency.
const billOnOrderRule = `{"rule": "bill-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total"}}`

// compare compares two versions of invoicer as the operator.
func (h *ruleHub) compare(t *testing.T, from, to string) domain.ContractComparison {
	t.Helper()
	c, err := h.registry.Compare(t.Context(), h.operator, "invoicer", from, to)
	if err != nil {
		t.Fatalf("Compare(%s, %s): %v", from, to, err)
	}
	if c.App != "invoicer" || c.From.String() != from || c.To.String() != to {
		t.Errorf("Compare(%s, %s) compared %s from %s to %s", from, to, c.App, c.From, c.To)
	}
	return c
}

// check returns invoicer's stored check.
func (h *ruleHub) check(t *testing.T) domain.AppCheck {
	t.Helper()
	c, err := h.registry.Check(t.Context(), h.operator, "invoicer")
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	return c
}

// TestCompareRefuses: only the operator and members compare, and an unknown app or
// version is not found, naming what is missing.
func TestCompareRefuses(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	ctx := t.Context()

	var forbidden *domain.ForbiddenError
	for _, who := range []domain.Principal{h.invoicer, {}} {
		_, err := h.registry.Compare(ctx, who, "invoicer", "1.2.0", "1.2.0")
		if !errors.As(err, &forbidden) || *forbidden != (domain.ForbiddenError{Role: domain.RoleViewer}) {
			t.Errorf("Compare by %+v: error = %v, want ForbiddenError{Role: viewer}", who, err)
		}
	}

	missing := []struct {
		name      string
		app       domain.AppID
		from, to  string
		wantError domain.NotFoundError
	}{
		{"an unknown app", "nope", "1.2.0", "1.2.0", domain.NotFoundError{App: "nope"}},
		{"an unknown from", "invoicer", "0.9.0", "1.2.0", domain.NotFoundError{App: "invoicer", Version: "0.9.0"}},
		{"an unknown to", "invoicer", "1.2.0", "2.0.0", domain.NotFoundError{App: "invoicer", Version: "2.0.0"}},
	}
	for _, tt := range missing {
		_, err := h.registry.Compare(ctx, h.operator, tt.app, tt.from, tt.to)
		var notFound *domain.NotFoundError
		if !errors.As(err, &notFound) || *notFound != tt.wantError {
			t.Errorf("Compare %s: error = %v, want %+v", tt.name, err, tt.wantError)
		}
	}
}

// TestCompareAnyTwoVersions: any two stored versions compare, in either
// order and whichever is current, as the publish that moved between them
// did. A version compared with itself has no findings. With no rule set,
// the revision is 0 and no finding has rules.
func TestCompareAnyTwoVersions(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.publish(t, invoicerNoCurrency("2.0.0"))
	removed := h.check(t).Report
	h.publish(t, invoicerManifest("3.0.0", "http"))
	restored := h.check(t).Report
	if len(removed.Findings) == 0 || len(restored.Findings) == 0 {
		t.Fatalf("the stored checks have no findings: %+v, %+v", removed, restored)
	}

	// 3.0.0 is 1.2.0 again, so 2.0.0 to 1.2.0 is the change 3.0.0 made.
	for _, tt := range []struct {
		from, to string
		want     domain.CompatReport
	}{
		{"1.2.0", "2.0.0", removed},
		{"2.0.0", "1.2.0", restored},
		{"2.0.0", "3.0.0", restored},
		{"1.2.0", "3.0.0", domain.CompatReport{}},
		{"2.0.0", "2.0.0", domain.CompatReport{}},
	} {
		got := h.compare(t, tt.from, tt.to)
		if got.Revision != 0 {
			t.Errorf("%s to %s: revision %d, want 0", tt.from, tt.to, got.Revision)
		}
		if diff := cmp.Diff(tt.want, got.Report); diff != "" {
			t.Errorf("%s to %s: report (-want +got):\n%s", tt.from, tt.to, diff)
		}
		for _, f := range got.Report.Findings {
			if f.Used() {
				t.Errorf("%s to %s: %+v has rules, with no rule set", tt.from, tt.to, f)
			}
		}
	}
}

// TestCompareUsesTodaysRules: comparing a check's two versions gives the
// stored check's report while the rules are the same. After an apply adds
// a rule that uses a change, the stored check stays as it was published,
// and Compare lists the new rule.
func TestCompareUsesTodaysRules(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	check := h.check(t)

	got := h.compare(t, check.Against.String(), check.Version.String())
	if got.Revision != 1 {
		t.Errorf("revision %d, want 1", got.Revision)
	}
	if diff := cmp.Diff(check.Report, got.Report); diff != "" {
		t.Errorf("report (-check +compare):\n%s", diff)
	}

	h.apply(t, quickstartRule, billOnOrderRule)
	if diff := cmp.Diff(check, h.check(t), versionText); diff != "" {
		t.Errorf("the apply changed the stored check (-before +after):\n%s", diff)
	}
	got = h.compare(t, check.Against.String(), check.Version.String())
	if got.Revision != 2 {
		t.Errorf("after the apply: revision %d, want 2", got.Revision)
	}
	// The input's root closed, which every rule that calls create_invoice
	// uses: bill-on-order joins its rules, by id. Only the quickstart rule
	// maps currency.
	want := domain.CompatReport{Findings: slices.Clone(check.Report.Findings)}
	root := slices.IndexFunc(want.Findings, func(f domain.CompatFinding) bool { return len(f.Path) == 0 })
	if root < 0 {
		t.Fatalf("the check has no change at the input's root: %+v", check.Report)
	}
	use := want.Findings[root].Rules[0]
	use.Rule, use.Fields = "bill-on-order", []string{}
	want.Findings[root].Rules = slices.Insert(slices.Clone(want.Findings[root].Rules), 0, use)
	if diff := cmp.Diff(want, got.Report); diff != "" {
		t.Errorf("after the apply, report (-want +got):\n%s", diff)
	}
}
