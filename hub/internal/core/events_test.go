package core_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestPublishWithNoRules(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.clock.Advance(time.Minute)

	receipt := h.publishOrderPaid(t)

	if !eventIDPattern(receipt.ID) || !receipt.ReceivedAt.Equal(h.clock.Now()) {
		t.Errorf("receipt = %+v, want an event id and the hub's time", receipt)
	}
	e, ds := h.event(t, receipt.ID)
	want := domain.EventRecord{
		ID: receipt.ID, App: "shop", Event: "order.paid", Version: version(t, "4.0.1"), ReceivedAt: receipt.ReceivedAt,
		Payload: []byte(`{"order":{"id":"ord_1","lines":[{"sku":"A","quantity":1}]},"customer":{"email":"ana@example.com"},"total":129.9,"currency":"EUR"}`),
	}
	if diff := cmp.Diff(want, e, versionText); diff != "" {
		t.Errorf("stored event (-want +got):\n%s", diff)
	}
	if len(ds) != 0 {
		t.Errorf("deliveries = %v, want none with no rule set", ds)
	}
	app := h.app(t, "shop")
	if !app.LastSeen.Equal(receipt.ReceivedAt) {
		t.Errorf("LastSeen = %v, want the event's time: an event counts towards presence", app.LastSeen)
	}
}

func TestPublishMatchesRules(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	// The check passes on the samples' total of 1.5; this event's total of
	// 129.9 makes the map fail at runtime.
	big := `{"rule": "big-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total > 100 ? $error(\"too big\") : $.total", "currency": "$.currency"}}`
	other := `{"rule": "lines", "on": "shop.line_item.added", "call": "invoicer.create_invoice",
		"map": {"billTo": "\"ops@example.com\"", "amount": "1", "currency": "\"EUR\""}}`
	h.apply(t, quickstartRule, big, other)

	receipt := h.publishOrderPaid(t)

	e, ds := h.event(t, receipt.ID)
	if e.RuleSet != 1 || e.Problems != nil {
		t.Errorf("event rule set = %d, problems = %v; want revision 1 and none", e.RuleSet, e.Problems)
	}
	if len(ds) != 2 {
		t.Fatalf("deliveries = %+v, want one for each rule on order.paid", ds)
	}
	failed, pending := ds[0], ds[1]
	if failed.Rule != "big-orders" || failed.State != domain.DeliveryFailed || failed.Reason != domain.FailMappingError ||
		failed.Params != nil || len(failed.Problems) != 1 || failed.Problems[0].Code != validate.CodeMappingError ||
		failed.Problems[0].At != "/map/amount" {
		t.Errorf("big-orders delivery = %+v, want failed with a mapping_error at /map/amount", failed)
	}
	want := domain.Delivery{
		Event: receipt.ID, Rule: "invoice-on-order", RuleSet: 1, Call: pending.Call, App: "invoicer",
		Params: []byte(`{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`), State: domain.DeliveryPending,
		DueAt: e.ReceivedAt,
	}
	if diff := cmp.Diff(want, pending); diff != "" {
		t.Errorf("invoice-on-order delivery (-want +got):\n%s", diff)
	}
	if failed.Call == pending.Call {
		t.Error("two deliveries share a call id")
	}
}

func TestPublishRecordsAnEventThatBreaksTheContract(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)

	for name, tc := range map[string]struct {
		doc  string
		want []validate.Problem
	}{
		"an undeclared event": {
			`{"event": "order.shipped", "payload": {}}`,
			[]validate.Problem{{Code: validate.CodeEventNotFound, At: "/event"}},
		},
		"a bad payload": {
			`{"event": "order.paid", "payload": {"order": {"id": "ord_1", "lines": [{"sku": "A", "quantity": 1}]}, "customer": {}, "total": 1, "currency": "EUR"}}`,
			[]validate.Problem{{Code: validate.CodeSchema, At: "/payload/customer"}},
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(tc.doc))
			var invalid *domain.InvalidEventError
			if !errors.As(err, &invalid) || invalid.ID == "" {
				t.Fatalf("got %v, want an *InvalidEventError with the event's id", err)
			}
			if diff := cmp.Diff(tc.want, invalid.Problems, ignoreMessages); diff != "" {
				t.Errorf("problems (-want +got):\n%s", diff)
			}
			e, ds := h.event(t, invalid.ID)
			if diff := cmp.Diff(tc.want, e.Problems, ignoreMessages); diff != "" {
				t.Errorf("stored problems (-want +got):\n%s", diff)
			}
			if e.RuleSet != 0 || len(ds) != 0 {
				t.Errorf("rule set %d, deliveries %v: an event that breaks the contract matches nothing", e.RuleSet, ds)
			}
		})
	}
}

func TestPublishRefusesWithoutRecording(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	crm := []byte(`{"koopla":"0.1","app":"crm","version":"1.0.0","transport":{"kind":"http","url":"https://crm.example/koopla"}}`)
	noEvents := h.pair(t, []domain.Scope{domain.ScopeContractsPublish}, crm).Principal()
	before := h.app(t, "shop").LastSeen
	h.clock.Advance(time.Minute)

	for name, tc := range map[string]struct {
		who   domain.Principal
		app   domain.AppID
		doc   string
		check func(error) bool
	}{
		"another app's token": {h.shop, "invoicer", orderPaid, isForbidden},
		"no events:publish":   {noEvents, "crm", orderPaid, isForbidden},
		"no credential":       {domain.Principal{}, "shop", orderPaid, isForbidden},
		"not JSON": {h.shop, "shop", `{"event":`, func(err error) bool {
			return errors.Is(err, domain.ErrEventNotJSON)
		}},
		"a message that breaks event.schema.json": {h.shop, "shop", `{"event": "order.paid"}`, func(err error) bool {
			var invalid *domain.InvalidEventError
			return errors.As(err, &invalid) && invalid.ID == "" && invalid.Problems[0].At == ""
		}},
		"an app the hub doesn't have": {h.operator, "billing", orderPaid, func(err error) bool {
			var notFound *domain.NotFoundError
			return errors.As(err, &notFound)
		}},
	} {
		_, err := h.events.Publish(t.Context(), tc.who, tc.app, []byte(tc.doc))
		if !tc.check(err) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	if pending := h.pending(t); len(pending) != 0 {
		t.Errorf("refused events made deliveries: %v", pending)
	}
	if got := h.app(t, "shop").LastSeen; !got.Equal(before) {
		t.Errorf("LastSeen = %v, want %v: a refused event isn't recorded", got, before)
	}
}

func TestOperatorPublishesForAnyApp(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	receipt, err := h.events.Publish(t.Context(), h.operator, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish as the operator: %v", err)
	}
	if e, _ := h.event(t, receipt.ID); e.App != "shop" {
		t.Errorf("app = %s, want shop", e.App)
	}
}

func TestAnApplyDuringIntakeDoesNotChangeItsMatches(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)

	// Events reads revision 1 in its View. Before its Update, an apply
	// removes the rule.
	wrapped := &onUpdate{Store: h.store, before: func() {
		if _, err := h.rules.Apply(t.Context(), h.operator, h.request(t)); err != nil {
			t.Errorf("Apply: %v", err)
		}
	}}
	events := core.NewEvents(wrapped, h.clock.Now, &counterRandom{}, func() {}, func(domain.EventID) {}, nil)
	receipt, err := events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}

	if active, _ := h.rules.Active(t.Context(), h.operator); active.Revision != 2 || len(active.Rules) != 0 {
		t.Fatalf("active = %+v, want revision 2 with no rules", active)
	}
	e, ds := h.event(t, receipt.ID)
	if e.RuleSet != 1 || len(ds) != 1 || ds[0].Rule != "invoice-on-order" || ds[0].RuleSet != 1 {
		t.Errorf("event matched revision %d with %+v; want revision 1's invoice-on-order", e.RuleSet, ds)
	}
}

func TestPublishCompilesEachRevisionOnce(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	first := h.publishOrderPaid(t)
	h.apply(t, `{"rule": "only", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "\"x@example.com\"", "amount": "$.total", "currency": "$.currency"}}`)
	second := h.publishOrderPaid(t)

	_, ds := h.event(t, first.ID)
	_, ds2 := h.event(t, second.ID)
	if len(ds) != 1 || ds[0].Rule != "invoice-on-order" || len(ds2) != 1 || ds2[0].Rule != "only" || ds2[0].RuleSet != 2 {
		t.Errorf("deliveries = %+v then %+v; want each event matched against the set active when it came", ds, ds2)
	}
}

func eventIDPattern(id domain.EventID) bool {
	return len(id) == len("evt_")+26 && id[:4] == "evt_"
}

func isForbidden(err error) bool {
	var forbidden *domain.ForbiddenError
	return errors.As(err, &forbidden)
}

func (h *ruleHub) app(t *testing.T, id domain.AppID) domain.App {
	t.Helper()
	var app domain.App
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		app, err = tx.App(t.Context(), id)
		return err
	})
	if err != nil {
		t.Fatalf("App(%s): %v", id, err)
	}
	return app
}

func (h *ruleHub) pending(t *testing.T) []domain.Delivery {
	t.Helper()
	var out []domain.Delivery
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		out, err = tx.DueDeliveries(t.Context(), h.clock.Now(), 100)
		return err
	})
	if err != nil {
		t.Fatalf("DueDeliveries: %v", err)
	}
	return out
}
