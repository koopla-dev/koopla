package jsonrpc_test

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The rule engine's end-to-end tests run core.Events, core.Rules and the
// Dispatcher on SQLite with the real adapter, the shop.json fixture and an
// httptest invoicer (ADR-0010 §12). They are BORG-396's "done when".

// The quickstart's rule set and an order.paid event (README §9).
const (
	quickstart = `{"commit": "main@4f2a91c", "rules": [{"source": "rules/invoice-on-order.yaml",
		"rule": {"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
			"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}}]}`
	orderPaid = `{"event": "order.paid", "payload": {"order": {"id": "ord_1", "lines": [{"sku": "A", "quantity": 1}]},
		"customer": {"email": "ana@example.com"}, "total": 129.9, "currency": "EUR"}}`
)

// TestEndToEndRuleCallsTheAction: an order.paid event from the shop reaches
// the invoicer as create_invoice, with the mapped input and meta.rule and
// meta.event set.
func TestEndToEndRuleCallsTheAction(t *testing.T) {
	t.Parallel()
	invoicer := newEchoApp(t, `{"jsonrpc":"2.0","id":"ID","result":{"id":"INV-2041","status":"sent"}}`)
	h := newRulesE2E(t, invoicer.app)
	if _, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, quickstart)); err != nil {
		t.Fatalf("Apply: %v", err)
	}

	receipt, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}

	deadline := time.Now().Add(5 * time.Second)
	for invoicer.hits.Load() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the invoicer got no call")
		}
		time.Sleep(5 * time.Millisecond)
	}
	ds := h.delivered(t, receipt.ID)
	if len(ds) != 1 {
		t.Fatalf("deliveries = %+v, want one", ds)
	}
	want := `{"jsonrpc":"2.0","id":"` + string(ds[0].Call) + `","method":"create_invoice",` +
		`"params":{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"},` +
		`"meta":{"rule":"invoice-on-order","event":"` + string(receipt.ID) + `","attempt":1}}`
	if diff := cmp.Diff(want, string(*invoicer.body.Load())); diff != "" {
		t.Errorf("the invoicer received (-want +got):\n%s", diff)
	}
	if n := invoicer.hits.Load(); n != 1 {
		t.Errorf("the invoicer got %d calls, want 1", n)
	}

	var records []domain.CallRecord
	err = h.store.View(t.Context(), func(tx core.ReadTx) error {
		records, err = tx.CallRecords(t.Context(), ds[0].Call)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 || records[0].Outcome != domain.CallOK ||
		records[0].Rule != "invoice-on-order" || records[0].Event != string(receipt.ID) {
		t.Errorf("call log = %+v, want one ok call for the rule and the event", records)
	}
}

// TestEndToEndMisspelledFieldIsRefused: a rule that maps a field the event
// doesn't declare is refused when it is applied, naming the field.
func TestEndToEndMisspelledFieldIsRefused(t *testing.T) {
	t.Parallel()
	h := newRulesE2E(t, newApp(t, 200, `{}`))

	misspelled := strings.Replace(quickstart, "customer.email", "customer.emial", 1)
	_, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, misspelled))

	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) || len(invalid.Problems) != 1 {
		t.Fatalf("got %v, want an *InvalidRulesError with one problem", err)
	}
	p := invalid.Problems[0]
	if p.Code != validate.CodeSourceNotFound || p.At != "/rules/0/rule/map/billTo" || !strings.Contains(p.Message, "customer.emial") {
		t.Errorf("problem = %+v, want source_not_found at /rules/0/rule/map/billTo naming customer.emial", p)
	}
	if active, _ := h.rules.Active(t.Context(), h.operator); active.Revision != 0 {
		t.Errorf("active revision = %d, want nothing applied", active.Revision)
	}
}

type rulesE2E struct {
	*e2e
	events     *core.Events
	rules      *core.Rules
	registry   *core.Registry
	dispatcher *core.Dispatcher
	shop       domain.Principal
}

// newRulesE2E is newE2E with the shop.json fixture paired, and the rule
// engine running until the test ends.
func newRulesE2E(t *testing.T, invoicer *app) *rulesE2E {
	t.Helper()
	h := newStoppedRulesE2E(t, invoicer)
	h.run(t, h.dispatcher)
	return h
}

// run runs dispatcher until the test ends.
func (h *rulesE2E) run(t *testing.T, dispatcher *core.Dispatcher) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.WithoutCancel(t.Context()))
	var running sync.WaitGroup
	running.Go(func() { dispatcher.Run(ctx, 0) })
	t.Cleanup(func() {
		cancel()
		running.Wait()
	})
}

// newStoppedRulesE2E is newRulesE2E with no dispatcher running, as a hub
// that stopped.
func newStoppedRulesE2E(t *testing.T, invoicer *app) *rulesE2E {
	t.Helper()
	h := &rulesE2E{e2e: newE2E(t, invoicer)}
	shop, err := fs.ReadFile(spec.Fixtures, "manifests/valid/shop.json")
	if err != nil {
		t.Fatal(err)
	}
	code, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := h.access.Pair(t.Context(), code.Code, shop)
	if err != nil {
		t.Fatalf("Pair shop: %v", err)
	}
	h.shop = paired.Token.Principal()

	feed := core.NewFeed()
	t.Cleanup(feed.Close)
	h.dispatcher = core.NewDispatcher(h.store, h.calls, h.now, rand.Reader, slog.New(slog.NewTextHandler(io.Discard, nil)), core.DefaultWorkers, func(domain.EventID) {})
	h.events = core.NewEvents(h.store, h.now, rand.Reader, h.dispatcher.Notify, func(domain.EventID) {}, nil)
	h.rules = core.NewRules(h.store, feed, h.now, rand.Reader, core.Hooks{})
	h.registry = core.NewRegistry(h.store, feed, h.now, rand.Reader, core.Hooks{Wake: h.dispatcher.Notify})
	return h
}

// delivered waits until the event's deliveries are delivered or failed.
func (h *rulesE2E) delivered(t *testing.T, id domain.EventID) []domain.Delivery {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var ds []domain.Delivery
		err := h.store.View(t.Context(), func(tx core.ReadTx) error {
			var err error
			_, ds, err = tx.Event(t.Context(), id)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		done := true
		for _, d := range ds {
			done = done && (d.State == domain.DeliveryDelivered || d.State == domain.DeliveryFailed)
		}
		if done {
			return ds
		}
		if time.Now().After(deadline) {
			t.Fatalf("the deliveries of %s are still pending: %+v", id, ds)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func ruleSet(t *testing.T, body string) domain.RuleSetRequest {
	t.Helper()
	req, err := domain.ParseRuleSetRequest([]byte(body))
	if err != nil {
		t.Fatalf("ParseRuleSetRequest: %v", err)
	}
	return req
}
