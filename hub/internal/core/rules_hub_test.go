package core_test

import (
	"context"
	"io/fs"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
)

// The quickstart's rule (README §9), and the payload of an order.paid event
// of the shop.json fixture that it maps.
const (
	quickstartRule = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`
	orderPaid = `{"event": "order.paid", "payload": {"order": {"id": "ord_1", "lines": [{"sku": "A", "quantity": 1}]},
		"customer": {"email": "ana@example.com"}, "total": 129.9, "currency": "EUR"}}`
)

// ruleHub is a callsHub with the rule engine: Events, Rules and a
// Dispatcher with two workers that Events and the Registry wake. Its jitter
// is 0, so a retry is due exactly Backoff after its attempt. The shop.json
// fixture and invoicer 1.2.0 are paired with the default scopes, so both
// may publish events and serve.
type ruleHub struct {
	*callsHub
	feed       *core.Feed
	activity   *core.Activity
	events     *core.Events
	rules      *core.Rules
	drafts     *core.Drafts
	dispatcher *core.Dispatcher
	shop       domain.Principal
	invoicer   domain.Principal
}

func newRuleHub(t *testing.T) *ruleHub {
	t.Helper()
	return newRuleHubFor(t, domain.TransportHTTP)
}

// newRuleHubFor is newRuleHub, with the fake caller registered for each of
// kinds.
func newRuleHubFor(t *testing.T, kinds ...domain.TransportKind) *ruleHub {
	t.Helper()
	h := &ruleHub{callsHub: newCallsHubFor(t, kinds...), feed: core.NewFeed()}
	t.Cleanup(h.feed.Close)
	h.activity = core.NewActivity(h.store, h.feed, h.logger())
	h.dispatcher = core.NewDispatcher(h.store, h.calls, h.clock.Now, zeros{}, h.logger(), 2, h.activity.Changed)
	h.registry = core.NewRegistry(h.store, h.feed, h.clock.Now, streamRandom(1), core.Hooks{Wake: h.dispatcher.Notify})
	h.events = core.NewEvents(h.store, h.clock.Now, &counterRandom{}, h.dispatcher.Notify, h.activity.Changed, nil)
	h.rules = core.NewRules(h.store, h.feed, h.clock.Now, streamRandom(2), core.Hooks{})
	h.drafts = core.NewDrafts(h.store, h.feed, h.clock.Now)

	shop, err := fs.ReadFile(spec.Fixtures, "manifests/valid/shop.json")
	if err != nil {
		t.Fatal(err)
	}
	h.shop = h.pair(t, domain.DefaultScopes(), shop).Principal()
	h.invoicer = h.pairInvoicer(t).Principal()
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-2041","status":"sent"}`), nil
	})
	return h
}

// apply applies rules, each from rules/<id>.yaml, on top of the active set.
func (h *ruleHub) apply(t *testing.T, rules ...string) domain.RulePlan {
	t.Helper()
	plan, err := h.rules.Apply(t.Context(), h.operator, h.request(t, rules...))
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	return plan
}

func (h *ruleHub) request(t *testing.T, rules ...string) domain.RuleSetRequest {
	t.Helper()
	active, err := h.rules.Active(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("Active: %v", err)
	}
	req := domain.RuleSetRequest{Commit: "main@4f2a91c", BasedOn: active.Revision}
	for i, r := range rules {
		req.Rules = append(req.Rules, domain.RuleSource{Source: "rules/" + string(rune('a'+i)) + ".yaml", Document: []byte(r)})
	}
	return req
}

// publishOrderPaid publishes orderPaid as the shop.
func (h *ruleHub) publishOrderPaid(t *testing.T) core.EventReceipt {
	t.Helper()
	receipt, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	return receipt
}

func (h *ruleHub) event(t *testing.T, id domain.EventID) (domain.EventRecord, []domain.Delivery) {
	t.Helper()
	var (
		e  domain.EventRecord
		ds []domain.Delivery
	)
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		e, ds, err = tx.Event(t.Context(), id)
		return err
	})
	if err != nil {
		t.Fatalf("Event(%s): %v", id, err)
	}
	return e, ds
}

// run runs the dispatcher until the test ends, when the calls it has in
// flight are interrupted at once.
func (h *ruleHub) run(t *testing.T) {
	t.Helper()
	stop := h.runDraining(t, 0)
	t.Cleanup(stop)
}

// runDraining runs the dispatcher with drain, and returns the function that
// stops it and waits for Run to return.
func (h *ruleHub) runDraining(t *testing.T, drain time.Duration) (stop func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.WithoutCancel(t.Context()))
	var wg sync.WaitGroup
	wg.Go(func() { h.dispatcher.Run(ctx, drain) })
	var once sync.Once
	stop = func() {
		once.Do(func() {
			cancel()
			wg.Wait()
		})
	}
	t.Cleanup(stop)
	return stop
}

// zeros reads as zero bytes: the dispatcher's jitter is then 0.
type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// eventually waits up to 2 seconds for cond, well under the dispatcher's
// 5-second tick, so only Notify or a finished send can satisfy it in time.
func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// onUpdate wraps a store and runs before once, just before the first
// Update, so a test can change the store between a use case's View and its
// Update.
type onUpdate struct {
	core.Store
	once   sync.Once
	before func()
}

func (s *onUpdate) Update(ctx context.Context, fn func(core.Tx) error) error {
	s.once.Do(s.before)
	return s.Store.Update(ctx, fn)
}
