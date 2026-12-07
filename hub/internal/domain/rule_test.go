package domain_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

const quickstart = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
	"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}, "retry": {"attempts": 3}}`

func parseRule(t *testing.T, source, doc string) domain.Rule {
	t.Helper()

	r, err := domain.ParseRule(source, []byte(doc))
	if err != nil {
		t.Fatalf("ParseRule: %v", err)
	}
	return r
}

func TestParseRule(t *testing.T) {
	t.Parallel()

	r := parseRule(t, "rules/invoice-on-order.yaml", quickstart)
	want := domain.Rule{
		RuleRecord: domain.RuleRecord{
			ID:     "invoice-on-order",
			Source: "rules/invoice-on-order.yaml",
			Document: []byte(`{"call":"invoicer.create_invoice","map":{"amount":"$.total","billTo":"$.customer.email","currency":"$.currency"},` +
				`"on":"shop.order.paid","retry":{"attempts":3},"rule":"invoice-on-order"}`),
			Sent: []byte(`{"rule":"invoice-on-order","on":"shop.order.paid","call":"invoicer.create_invoice",` +
				`"map":{"billTo":"$.customer.email","amount":"$.total","currency":"$.currency"},"retry":{"attempts":3}}`),
		},
		On:          domain.EventAddress{App: "shop", Event: "order.paid"},
		Call:        domain.ActionAddress{App: "invoicer", Action: "create_invoice"},
		Retry:       domain.Retry{Attempts: 3, Backoff: "exponential"},
		Expressions: map[string]string{"amount": "$.total", "billTo": "$.customer.email", "currency": "$.currency"},
	}
	if diff := cmp.Diff(want, r, cmpopts.IgnoreFields(domain.Rule{}, "Map"), cmpopts.IgnoreFields(domain.RuleRecord{}, "Digest")); diff != "" {
		t.Errorf("ParseRule (-want +got):\n%s", diff)
	}
	if !strings.HasPrefix(r.Digest, "sha256:") || len(r.Digest) != len("sha256:")+64 {
		t.Errorf("Digest = %q, want sha256: and 64 hex characters", r.Digest)
	}
	if got := r.Map.Fields(); !cmp.Equal(got, []string{"amount", "billTo", "currency"}) {
		t.Errorf("Map.Fields = %v", got)
	}
	if r.On.String() != "shop.order.paid" || r.Call.String() != "invoicer.create_invoice" {
		t.Errorf("addresses = %s, %s", r.On, r.Call)
	}

	same := parseRule(t, "rules/x.yaml", `{"retry":{"attempts":3},"rule":"invoice-on-order","on":"shop.order.paid",
		"call":"invoicer.create_invoice","map":{"currency":"$.currency","amount":"$.total","billTo":"$.customer.email"}}`)
	if same.Digest != r.Digest {
		t.Error("the digest depends on the order of members or whitespace")
	}
	if string(r.Definition()) != string(r.Sent) {
		t.Error("Definition isn't the rule as sent")
	}
	if old := (domain.RuleRecord{Document: r.Document}); string(old.Definition()) != string(r.Document) {
		t.Error("Definition of a rule stored without Sent isn't its canonical document")
	}

	minimal := parseRule(t, "r.yaml", `{"rule": "ping", "on": "shop.order.paid", "call": "monitor.record_ping"}`)
	if minimal.Retry != domain.DefaultRetry || len(minimal.Map.Fields()) != 0 {
		t.Errorf("a rule without retry or map: Retry = %v, fields = %v", minimal.Retry, minimal.Map.Fields())
	}
}

func TestRuleUses(t *testing.T) {
	t.Parallel()

	r := parseRule(t, "rules/a.yaml", quickstart)
	for app, want := range map[domain.AppID]bool{"shop": true, "invoicer": true, "notes": false} {
		if got := r.Uses(app); got != want {
			t.Errorf("Uses(%s) = %t, want %t", app, got, want)
		}
	}
}

func TestParseRuleRefuses(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		doc  string
		code validate.Code
		at   string
	}{
		"a schema problem": {`{"rule": "r", "on": "shop.order.paid", "call": "a.b", "retries": {}}`, validate.CodeSchema, "/retries"},
		"a syntax error":   {`{"rule": "r", "on": "shop.order.paid", "call": "a.b", "map": {"x": "$.a.{b, c}"}}`, validate.CodeMappingSyntax, "/map/x"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := domain.ParseRule("r.yaml", []byte(tc.doc))
			var invalid *domain.InvalidRuleError
			if !errors.As(err, &invalid) {
				t.Fatalf("got %v, want an *InvalidRuleError", err)
			}
			if p := invalid.Problems[0]; p.Code != tc.code || p.At != tc.at {
				t.Errorf("problem = %v, want %s at %s", p, tc.code, tc.at)
			}
		})
	}
}

func TestParseRuleSetRequest(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseRuleSetRequest([]byte(`{"commit": "main@4f2a91c", "basedOn": 7,
		"rules": [{"source": "rules/a.yaml", "rule": {"rule": "a"}}]}`))
	if err != nil {
		t.Fatalf("ParseRuleSetRequest: %v", err)
	}
	want := domain.RuleSetRequest{
		Commit: "main@4f2a91c", BasedOn: 7,
		Rules: []domain.RuleSource{{Source: "rules/a.yaml", Document: []byte(`{"rule": "a"}`)}},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseRuleSetRequest (-want +got):\n%s", diff)
	}
	if got, err := domain.ParseRuleSetRequest([]byte(`{"rules": []}`)); err != nil || got.BasedOn != 0 {
		t.Errorf("no basedOn: got %+v, %v; want 0", got, err)
	}

	_, err = domain.ParseRuleSetRequest([]byte(`{"commit": "` + strings.Repeat("c", 101) + `",
		"rules": [{"source": "", "rule": {}}, {"rule": {}}]}`))
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidRulesError", err)
	}
	var at []string
	for _, p := range invalid.Problems {
		at = append(at, p.At)
	}
	if diff := cmp.Diff([]string{"/commit", "/rules/0/source", "/rules/1"}, at); diff != "" {
		t.Errorf("problems (-want +got):\n%s", diff)
	}
	for _, doc := range []string{`{"basedOn": 1}`, `{"rules": [], "extra": 1}`} {
		if _, err := domain.ParseRuleSetRequest([]byte(doc)); !errors.As(err, &invalid) {
			t.Errorf("%s: got %v, want an *InvalidRulesError", doc, err)
		}
	}
	if _, err := domain.ParseRuleSetRequest([]byte(`{`)); !errors.Is(err, domain.ErrRulesNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrRulesNotJSON", err)
	}
}

func TestParseRuleSet(t *testing.T) {
	t.Parallel()

	rule := func(id string) []byte {
		return []byte(`{"rule": "` + id + `", "on": "shop.order.paid", "call": "monitor.record"}`)
	}
	_, err := domain.ParseRuleSet(domain.RuleSetRequest{
		Rules: []domain.RuleSource{
			{Source: "a.yaml", Document: rule("a")},
			{Source: "b.yaml", Document: rule("b")},
			{Source: "c.yaml", Document: rule("a")},
			{Source: "d.yaml", Document: []byte(`{"rule": "d"}`)},
		},
	})
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidRulesError", err)
	}
	var got []string
	for _, p := range invalid.Problems {
		got = append(got, string(p.Code)+" "+p.At)
	}
	want := []string{"rule_duplicate /rules/2/rule/rule", "schema /rules/3/rule"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("problems (-want +got):\n%s", diff)
	}

	rules, err := domain.ParseRuleSet(domain.RuleSetRequest{Rules: []domain.RuleSource{
		{Source: "b.yaml", Document: rule("b")}, {Source: "a.yaml", Document: rule("a")},
	}})
	if err != nil || len(rules) != 2 || rules[0].ID != "b" {
		t.Errorf("a valid set: got %v, %v; want both rules in the request's order", rules, err)
	}
}

func TestClassifyRules(t *testing.T) {
	t.Parallel()

	r := func(id, source, doc string) domain.Rule {
		return parseRule(t, source, `{"rule": "`+id+`", "on": "shop.order.paid", "call": "`+doc+`"}`)
	}
	active := []domain.RuleRecord{
		r("same", "same.yaml", "a.b").RuleRecord,
		r("by-digest", "d.yaml", "a.b").RuleRecord,
		r("by-source", "old.yaml", "a.b").RuleRecord,
		r("gone", "gone.yaml", "a.b").RuleRecord,
	}
	next := []domain.Rule{
		r("new", "new.yaml", "a.b"),
		r("same", "same.yaml", "a.b"),
		r("by-digest", "d.yaml", "a.c"),
		r("by-source", "new.yaml", "a.b"),
	}
	want := []domain.PlannedRule{
		{ID: "by-digest", Change: domain.RuleChanged},
		{ID: "by-source", Change: domain.RuleChanged},
		{ID: "gone", Change: domain.RuleRemoved},
		{ID: "new", Change: domain.RuleAdded},
		{ID: "same", Change: domain.RuleUnchanged},
	}
	got := domain.ClassifyRules(active, next)
	if diff := cmp.Diff(want, got, cmpopts.IgnoreFields(domain.PlannedRule{}, "Check")); diff != "" {
		t.Errorf("ClassifyRules (-want +got):\n%s", diff)
	}
	if !(domain.RulePlan{Rules: got}).Changed() {
		t.Error("Changed = false for a plan with changes")
	}
	if (domain.RulePlan{Rules: domain.ClassifyRules(active[:1], next[1:2])}).Changed() {
		t.Error("Changed = true for a plan without changes")
	}
}

func TestCheckRule(t *testing.T) {
	t.Parallel()

	contract := func(name string) *domain.Contract {
		m, err := domain.ParseManifest(fixture(t, "manifests/valid/"+name+".json"))
		if err != nil {
			t.Fatal(err)
		}
		c, err := domain.NewContract(m)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	r := parseRule(t, "r.yaml", quickstart)
	got, err := domain.CheckRule(context.Background(), r, contract("shop"), contract("invoicer"))
	if err != nil {
		t.Fatalf("CheckRule: %v", err)
	}
	if got.From.String() != "shop@4.0.1" || got.To.String() != "invoicer@1.2.0" || len(got.Fields) != 3 {
		t.Errorf("CheckRule = %+v", got)
	}

	_, err = domain.CheckRule(context.Background(), r, nil, nil)
	var invalid *domain.InvalidRuleError
	if !errors.As(err, &invalid) || len(invalid.Problems) != 2 ||
		invalid.Problems[0].At != "/on" || invalid.Problems[1].At != "/call" {
		t.Errorf("missing apps: got %v, want app_not_found at /on and /call", err)
	}
}

func TestMatch(t *testing.T) {
	t.Parallel()

	r := parseRule(t, "r.yaml", quickstart)
	received := time.Date(2026, 12, 6, 15, 20, 15, 0, time.UTC)
	e := domain.EventRecord{ID: "evt_1", RuleSet: 3, ReceivedAt: received, Payload: []byte(`{"customer":{"email":"a@b"},"total":2,"currency":"EUR"}`)}
	got, err := domain.Match(context.Background(), r, e, "call_1")
	if err != nil {
		t.Fatalf("Match: %v", err)
	}
	want := domain.Delivery{
		Event: "evt_1", Rule: "invoice-on-order", RuleSet: 3, Call: "call_1", App: "invoicer",
		Params: []byte(`{"amount":2,"billTo":"a@b","currency":"EUR"}`), State: domain.DeliveryPending, DueAt: received,
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Match (-want +got):\n%s", diff)
	}

	e.Payload = []byte(`{"total":"2"}`)
	failing := parseRule(t, "r.yaml", `{"rule": "r", "on": "shop.order.paid", "call": "a.b", "map": {"amount": "$.total + 1"}}`)
	got, err = domain.Match(context.Background(), failing, e, "call_2")
	if err != nil {
		t.Fatalf("Match: %v", err)
	}
	if got.State != domain.DeliveryFailed || got.Reason != domain.FailMappingError || !got.DueAt.IsZero() ||
		got.Params != nil || len(got.Problems) != 1 || got.Problems[0].Code != validate.CodeMappingError {
		t.Errorf("Match of a failing map = %+v, want failed with a mapping_error", got)
	}
}
