package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func draftBody(source, base, rule string) []byte {
	b := "null"
	if base != "" {
		b = `"` + base + `"`
	}
	return []byte(`{"source": "` + source + `", "base": ` + b + `, "rule": ` + rule + `}`)
}

func TestParseRuleDraft(t *testing.T) {
	t.Parallel()

	at := time.UnixMilli(1_700_000_000_000).UTC()
	sent := `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": {"billTo": "$.customer.email", "amount": "$.total"}}`
	base := "sha256:" + strings.Repeat("ab", 32)
	d, err := domain.ParseRuleDraft("invoice-on-order", draftBody("rules/invoice-on-order.yaml", base, sent), at, "tok_operator")
	if err != nil {
		t.Fatalf("ParseRuleDraft: %v", err)
	}
	rule := parseRule(t, "rules/invoice-on-order.yaml", sent)
	want := domain.RuleDraft{
		Rule: "invoice-on-order", Source: "rules/invoice-on-order.yaml", Base: base,
		Digest:   rule.Digest,
		Document: []byte(`{"rule":"invoice-on-order","on":"shop.order.paid","call":"invoicer.create_invoice","map":{"billTo":"$.customer.email","amount":"$.total"}}`),
		SavedAt:  at, SavedBy: "tok_operator",
	}
	if diff := cmp.Diff(want, d); diff != "" {
		t.Errorf("ParseRuleDraft (-want +got):\n%s", diff)
	}

	added, err := domain.ParseRuleDraft("invoice-on-order", draftBody("rules/invoice-on-order.yaml", "", sent), at, "tok_operator")
	if err != nil || added.Base != "" {
		t.Errorf("a new rule: Base = %q, err = %v; want no base", added.Base, err)
	}
}

func TestParseRuleDraftRefuses(t *testing.T) {
	t.Parallel()

	rule := `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice"}`
	for name, tc := range map[string]struct {
		id   domain.RuleID
		body string
		code validate.Code
		at   string
	}{
		"a .. segment":          {"invoice-on-order", string(draftBody("rules/../secrets.yaml", "", rule)), validate.CodeSchema, "/source"},
		"a . segment":           {"invoice-on-order", string(draftBody("./rules/a.yaml", "", rule)), validate.CodeSchema, "/source"},
		"an absolute path":      {"invoice-on-order", string(draftBody("/etc/rules.yaml", "", rule)), validate.CodeSchema, "/source"},
		"an empty segment":      {"invoice-on-order", string(draftBody("rules//a.yaml", "", rule)), validate.CodeSchema, "/source"},
		"a backslash separator": {"invoice-on-order", string(draftBody(`rules\\a.yaml`, "", rule)), validate.CodeSchema, "/source"},
		"the wrong extension":   {"invoice-on-order", string(draftBody("rules/a.txt", "", rule)), validate.CodeSchema, "/source"},
		"a bad base":            {"invoice-on-order", string(draftBody("rules/a.yaml", "sha256:x", rule)), validate.CodeSchema, "/base"},
		"a bad rule": {
			"invoice-on-order", string(draftBody("rules/a.yaml", "", `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "a.b", "map": {"x": "("}}`)),
			validate.CodeMappingSyntax, "/rule/map/x",
		},
		"another rule's id": {"other", string(draftBody("rules/a.yaml", "", rule)), domain.CodeRuleMismatch, "/rule/rule"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := domain.ParseRuleDraft(tc.id, []byte(tc.body), time.Time{}, "tok")
			var invalid *domain.InvalidRulesError
			if !errors.As(err, &invalid) {
				t.Fatalf("got %v, want an *InvalidRulesError", err)
			}
			found := false
			for _, p := range invalid.Problems {
				found = found || (p.Code == tc.code && p.At == tc.at)
				if p.At == "/source" && strings.Contains(p.Message, "^") {
					t.Errorf("the source's message quotes the pattern: %s", p.Message)
				}
			}
			if !found {
				t.Errorf("problems = %v, want %s at %s", invalid.Problems, tc.code, tc.at)
			}
		})
	}

	if _, err := domain.ParseRuleDraft("a", []byte(`{`), time.Time{}, "tok"); !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrNotJSON", err)
	}
}

func TestRuleDraftSourcesAccepted(t *testing.T) {
	t.Parallel()

	rule := `{"rule": "a", "on": "shop.order.paid", "call": "invoicer.create_invoice"}`
	for _, source := range []string{"a.yaml", "rules/a.yml", "rules/billing/a.json", ".rules/a.yaml", "rules/..a/a.yaml", "rules/a..b.yaml"} {
		if _, err := domain.ParseRuleDraft("a", draftBody(source, "", rule), time.Time{}, "tok"); err != nil {
			t.Errorf("source %q: %v", source, err)
		}
	}
}

func TestRuleDraftStale(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		base, active string
		want         bool
	}{
		"an edit of the active rule":      {"sha256:a", "sha256:a", false},
		"the rule changed in git":         {"sha256:a", "sha256:b", true},
		"the rule was removed in git":     {"sha256:a", "", true},
		"a new rule":                      {"", "", false},
		"a new rule whose id git now has": {"", "sha256:b", true},
	} {
		d := domain.RuleDraft{Base: tc.base}
		if got := d.StaleAgainst(tc.active); got != tc.want {
			t.Errorf("%s: StaleAgainst = %t, want %t", name, got, tc.want)
		}
	}
}

func TestDraftUnchanged(t *testing.T) {
	t.Parallel()

	err := domain.DraftUnchanged("invoice-on-order")
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) || len(invalid.Problems) != 1 ||
		invalid.Problems[0].Code != domain.CodeDraftUnchanged || invalid.Problems[0].At != "/rule" {
		t.Errorf("DraftUnchanged = %v, want one draft_unchanged at /rule", err)
	}
}
