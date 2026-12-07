package domain_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// invoicerAt is a small invoicer at version: create_invoice takes billTo,
// amount and the fields extra adds, and invoice.paid carries id and
// amount, with payload's changes.
func invoicerAt(t *testing.T, version, input, payload string) *domain.Contract {
	t.Helper()
	doc := fmt.Sprintf(`{"koopla": "0.1", "app": "invoicer", "version": %q,
		"transport": {"kind": "http", "url": "https://invoicer.example/koopla"},
		"actions": {
			"create_invoice": {"input": {"type": "object", "required": ["billTo", "amount"],
				"properties": {"billTo": {"type": "string"}, "amount": {"type": "number"}%s}},
				"output": {"type": "object"}},
			"send_receipt": {"input": {"type": "object", "properties": {"id": {"type": "string"}}}, "output": {"type": "object"}}
		},
		"events": {"invoice.paid": {"payload": {"type": "object", "required": ["id"],
			"properties": {"id": {"type": "string"}, "amount": {"type": "number"}%s}}}}}`, version, input, payload)
	m, err := domain.ParseManifest([]byte(doc))
	if err != nil {
		t.Fatalf("ParseManifest(%s): %v", version, err)
	}
	c, err := domain.NewContract(m)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

const withCurrency = `, "currency": {"type": "string"}`

var (
	invoiceOnOrder = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`
	amountOnOrder = `{"rule": "amount-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total"}}`
	receiptOnPaid = `{"rule": "receipt-on-paid", "on": "invoicer.invoice.paid", "call": "invoicer.send_receipt",
		"map": {"id": "$.id"}}`
)

func version(t *testing.T, s string) domain.Version {
	t.Helper()
	v, err := domain.ParseVersion(s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// holdSummary is a HoldOutcome in one line per change, easy to compare.
func holdSummary(o domain.HoldOutcome) []string {
	out := []string{}
	for _, p := range o.Pause {
		var fs []string
		for _, f := range p.Findings {
			fs = append(fs, fmt.Sprintf("%s %s %s %v", f.Code, f.At, strings.Join(f.Path, "."), f.Rules))
		}
		out = append(out, fmt.Sprintf("pause %s at %s: %s → %s [%s]", p.Rule, p.App, p.Good, p.Broken, strings.Join(fs, "; ")))
	}
	for _, p := range o.Restore {
		out = append(out, fmt.Sprintf("restore %s at %s", p.Rule, p.App))
	}
	for _, p := range o.Unpin {
		out = append(out, fmt.Sprintf("unpin %s at %s %s", p.Rule, p.App, p.Version))
	}
	return out
}

func TestHoldChanges(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	contracts := map[string]*domain.Contract{
		"1.2.0": invoicerAt(t, "1.2.0", withCurrency, ""),
		"1.3.0": invoicerAt(t, "1.3.0", withCurrency+`, "dueDate": {"type": "string"}`, ""),
		"2.0.0": invoicerAt(t, "2.0.0", "", ""),
		"2.1.0": invoicerAt(t, "2.1.0", withCurrency, ""),
		"3.0.0": invoicerAt(t, "3.0.0", `, "note": {"type": "string"}`, `, "currency": {"type": "string"}`),
		"4.0.0": invoicerAt(t, "4.0.0", withCurrency, `, "id": {"type": "integer"}`),
	}
	lookup := func(v domain.Version) (*domain.Contract, error) {
		c, ok := contracts[v.String()]
		if !ok {
			return nil, fmt.Errorf("no version %s", v)
		}
		return c, nil
	}
	rules := []domain.Rule{
		parseRule(t, "a.yaml", amountOnOrder),
		parseRule(t, "i.yaml", invoiceOnOrder),
		parseRule(t, "r.yaml", receiptOnPaid),
	}
	contractPause := func(rule, app, good, broken string) domain.RulePause {
		return domain.RulePause{
			Rule: domain.RuleID(rule), Cause: domain.PauseContract, App: domain.AppID(app),
			Good: version(t, good), Broken: version(t, broken), At: now.Add(-time.Hour),
		}
	}
	pin := func(rule, v string) domain.RulePin {
		return domain.RulePin{Rule: domain.RuleID(rule), App: "invoicer", Version: version(t, v), At: now.Add(-time.Hour), By: "tok_1"}
	}

	tests := []struct {
		name       string
		prev, next string
		pauses     []domain.RulePause
		pins       []domain.RulePin
		want       []string
	}{
		{
			name: "a used breaking change pauses its rule, and an unused one pauses nothing",
			prev: "1.2.0", next: "2.0.0",
			want: []string{"pause invoice-on-order at invoicer: 1.2.0 → 2.0.0 [field_removed /actions/create_invoice/input currency [{invoice-on-order [currency]}]]"},
		},
		{name: "a safe change pauses nothing", prev: "1.2.0", next: "1.3.0", want: []string{}},
		{name: "a first version compares nothing", prev: "", next: "2.0.0", want: []string{}},
		{
			name: "the app restores the field",
			prev: "2.0.0", next: "2.1.0",
			pauses: []domain.RulePause{contractPause("invoice-on-order", "invoicer", "1.2.0", "2.0.0")},
			want:   []string{"restore invoice-on-order at invoicer"},
		},
		{
			name: "a second breaking version moves the pause, compared from good",
			prev: "2.0.0", next: "3.0.0",
			pauses: []domain.RulePause{contractPause("invoice-on-order", "invoicer", "1.2.0", "2.0.0")},
			want:   []string{"pause invoice-on-order at invoicer: 1.2.0 → 3.0.0 [field_removed /actions/create_invoice/input currency [{invoice-on-order [currency]}]]"},
		},
		{
			name: "a restore from good after a second breaking version",
			prev: "3.0.0", next: "2.1.0",
			pauses: []domain.RulePause{contractPause("invoice-on-order", "invoicer", "1.2.0", "3.0.0")},
			want:   []string{"restore invoice-on-order at invoicer"},
		},
		{
			name: "the app goes back to the version the rule worked with",
			prev: "2.0.0", next: "1.2.0",
			pauses: []domain.RulePause{contractPause("invoice-on-order", "invoicer", "1.2.0", "2.0.0")},
			want:   []string{"restore invoice-on-order at invoicer"},
		},
		{
			name: "a pinned rule stays pinned through a change that breaks it",
			prev: "2.0.0", next: "3.0.0",
			pins: []domain.RulePin{pin("invoice-on-order", "1.2.0")},
			want: []string{},
		},
		{
			name: "a pin ends when the current version works for the rule again",
			prev: "2.0.0", next: "2.1.0",
			pins: []domain.RulePin{pin("invoice-on-order", "1.2.0")},
			want: []string{"unpin invoice-on-order at invoicer 1.2.0"},
		},
		{
			name: "a pin ends when the pinned version is current again",
			prev: "2.0.0", next: "1.2.0",
			pins: []domain.RulePin{pin("invoice-on-order", "1.2.0")},
			want: []string{"unpin invoice-on-order at invoicer 1.2.0"},
		},
		{
			name: "a rule at both ends pauses once",
			prev: "1.2.0", next: "4.0.0",
			want: []string{"pause receipt-on-paid at invoicer: 1.2.0 → 4.0.0 [type_changed /events/invoice.paid/payload id [{receipt-on-paid [id]}]]"},
		},
		{
			name: "a rule paused by its other app is paused by this one too",
			prev: "1.2.0", next: "2.0.0",
			pauses: []domain.RulePause{contractPause("invoice-on-order", "shop", "4.0.1", "5.0.0")},
			want:   []string{"pause invoice-on-order at invoicer: 1.2.0 → 2.0.0 [field_removed /actions/create_invoice/input currency [{invoice-on-order [currency]}]]"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			var prev domain.Version
			if tt.prev != "" {
				prev = version(t, tt.prev)
			}
			got, err := domain.HoldChanges(prev, contracts[tt.next], rules, tt.pauses, tt.pins, lookup, now)
			if err != nil {
				t.Fatalf("HoldChanges: %v", err)
			}
			if diff := cmp.Diff(tt.want, holdSummary(got)); diff != "" {
				t.Errorf("HoldChanges (-want +got):\n%s", diff)
			}
			for _, p := range got.Pause {
				if p.By != "" || (len(tt.pauses) == 0 && !p.At.Equal(now)) {
					t.Errorf("pause %s: at %v by %q, want the hub now", p.Rule, p.At, p.By)
				}
			}
		})
	}
}

func TestHoldChangesKeepsAMovedPausesTime(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	c120, c200, c300 := invoicerAt(t, "1.2.0", withCurrency, ""), invoicerAt(t, "2.0.0", "", ""),
		invoicerAt(t, "3.0.0", `, "note": {"type": "string"}`, "")
	lookup := func(v domain.Version) (*domain.Contract, error) {
		return map[string]*domain.Contract{"1.2.0": c120, "2.0.0": c200}[v.String()], nil
	}
	paused := domain.RulePause{
		Rule: "invoice-on-order", Cause: domain.PauseContract, App: "invoicer",
		Good: version(t, "1.2.0"), Broken: version(t, "2.0.0"), At: now.Add(-time.Hour),
	}
	got, err := domain.HoldChanges(version(t, "2.0.0"), c300, []domain.Rule{parseRule(t, "i.yaml", invoiceOnOrder)},
		[]domain.RulePause{paused}, nil, lookup, now)
	if err != nil || len(got.Pause) != 1 || !got.Pause[0].At.Equal(paused.At) || got.Pause[0].Broken.String() != "3.0.0" {
		t.Errorf("HoldChanges = %+v, %v; want the pause moved to 3.0.0 and paused at its first time", got, err)
	}
}

func TestRuleStates(t *testing.T) {
	t.Parallel()

	pauses := []domain.RulePause{
		{Rule: "b", Cause: domain.PauseManual},
		{Rule: "b", Cause: domain.PauseContract, App: "shop"},
		{Rule: "b", Cause: domain.PauseContract, App: "invoicer"},
	}
	pins := []domain.RulePin{{Rule: "a", App: "shop"}, {Rule: "a", App: "invoicer"}}
	got := domain.RuleStates([]domain.RuleID{"a", "b"}, pauses, pins, map[domain.RuleID]int{"b": 3})
	if got[0].Paused() || len(got[0].Pins) != 2 || got[0].Pins[0].App != "invoicer" {
		t.Errorf("a = %+v, want running with pins by app", got[0])
	}
	if !got[1].Paused() || got[1].Held != 3 || got[1].Pauses[0].App != "invoicer" || got[1].Pauses[2].Cause != domain.PauseManual {
		t.Errorf("b = %+v, want paused: invoicer, shop, then manual, holding 3", got[1])
	}
	if _, ok := got[0].Pin("shop"); !ok {
		t.Error("Pin(shop) = false")
	}
}

func TestMatchPaused(t *testing.T) {
	t.Parallel()

	r := parseRule(t, "i.yaml", invoiceOnOrder)
	e := domain.EventRecord{ID: "evt_1", RuleSet: 4, ReceivedAt: time.Now(), Payload: []byte(`{}`)}
	d := domain.MatchPaused(r, e, "call_1")
	want := domain.Delivery{Event: "evt_1", Rule: "invoice-on-order", RuleSet: 4, Call: "call_1", App: "invoicer", State: domain.DeliveryPaused}
	if diff := cmp.Diff(want, d); diff != "" || d.Mapped() {
		t.Errorf("MatchPaused (-want +got):\n%s", diff)
	}
	pending := d
	pending.State, pending.DueAt = domain.DeliveryPending, e.ReceivedAt
	mapped, err := domain.MapReleased(context.Background(), r, pending, []byte(`{"customer": {"email": "a@b.c"}, "total": 3, "currency": "EUR"}`))
	if err != nil || string(mapped.Params) != `{"amount":3,"billTo":"a@b.c","currency":"EUR"}` || mapped.State != domain.DeliveryPending {
		t.Errorf("MapReleased = %+v, %v", mapped, err)
	}
	failing := parseRule(t, "f.yaml", `{"rule": "f", "on": "shop.order.paid", "call": "a.b", "map": {"amount": "$.total + 1"}}`)
	failed, err := domain.MapReleased(context.Background(), failing, pending, []byte(`{"total": "3"}`))
	if err != nil || failed.State != domain.DeliveryFailed || failed.Reason != domain.FailMappingError || len(failed.Problems) == 0 ||
		failed.Params != nil || !failed.DueAt.IsZero() {
		t.Errorf("MapReleased with a failing map = %+v, %v", failed, err)
	}
}
