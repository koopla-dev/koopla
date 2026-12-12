package jsonrpc_test

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
)

// The retries' end-to-end tests run the rule engine on SQLite with the real
// adapter and an httptest invoicer, with the hub's clock moved by hand
// (ADR-0013 §10). They are BORG-397's first two "done when".

const invoiceSent = `{"jsonrpc":"2.0","id":"ID","result":{"id":"INV-2041","status":"sent"}}`

// waitDelivery waits until the event's one delivery satisfies cond.
func (h *rulesE2E) waitDelivery(t *testing.T, id domain.EventID, what string, cond func(domain.Delivery) bool) domain.Delivery {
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
		if len(ds) == 1 && cond(ds[0]) {
			return ds[0]
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s: %+v", what, ds)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (h *rulesE2E) records(t *testing.T, call domain.CallID) []domain.CallRecord {
	t.Helper()
	var out []domain.CallRecord
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		out, err = tx.CallRecords(t.Context(), call)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.SortFunc(out, func(a, b domain.CallRecord) int { return a.Attempt - b.Attempt })
	return out
}

// TestEndToEndOfflineAppGetsItsCallWhenItIsBack: a call to an app that is
// down fails once, waits however long the backoffs are while the app stays
// down, and arrives as attempt 2, with the same id and webhook-id, once the
// app is back and sends a heartbeat.
func TestEndToEndOfflineAppGetsItsCallWhenItIsBack(t *testing.T) {
	t.Parallel()
	invoicer := newEchoApp(t, invoiceSent)
	addr, handler := invoicer.Listener.Addr().String(), invoicer.Config.Handler
	invoicer.Close() // the invoicer is down
	h := newRulesE2E(t, invoicer.app)
	if _, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, quickstart)); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	// The invoicer was last heard from when it paired, before the call.
	h.advance(time.Second)

	receipt, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	d := h.waitDelivery(t, receipt.ID, "the first attempt", func(d domain.Delivery) bool {
		return d.State == domain.DeliveryPending && d.Attempts == 1
	})
	if records := h.records(t, d.Call); len(records) != 1 || records[0].Outcome != domain.CallUnreachable {
		t.Fatalf("records = %+v, want one unreachable attempt", records)
	}

	// Every backoff ends while the invoicer is down: nothing more is sent.
	h.advance(24 * time.Hour)
	h.dispatcher.Notify()
	time.Sleep(100 * time.Millisecond)
	if records := h.records(t, d.Call); len(records) != 1 {
		t.Fatalf("records = %+v, want still one attempt: the call is held", records)
	}

	// The invoicer comes back on the same address and sends a heartbeat.
	ln, err := new(net.ListenConfig).Listen(t.Context(), "tcp", addr)
	if err != nil {
		t.Fatalf("listen on %s again: %v", addr, err)
	}
	back := &http.Server{Handler: handler, ReadHeaderTimeout: time.Second}
	go func() { _ = back.Serve(ln) }()
	t.Cleanup(func() { _ = back.Close() })
	if err := h.registry.Heartbeat(t.Context(), h.invoicer, "invoicer"); err != nil {
		t.Fatalf("Heartbeat: %v", err)
	}

	d = h.waitDelivery(t, receipt.ID, "delivered", func(d domain.Delivery) bool { return d.State == domain.DeliveryDelivered })
	if d.Attempts != 2 {
		t.Errorf("delivered at attempt %d, want 2", d.Attempts)
	}
	var got struct {
		ID   domain.CallID `json:"id"`
		Meta struct {
			Attempt int `json:"attempt"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(*invoicer.body.Load(), &got); err != nil {
		t.Fatal(err)
	}
	if got.ID != d.Call || got.Meta.Attempt != 2 {
		t.Errorf("the invoicer got %s attempt %d, want %s attempt 2", got.ID, got.Meta.Attempt, d.Call)
	}
	if id := invoicer.request.Load().Header.Get("webhook-id"); id != string(d.Call) {
		t.Errorf("webhook-id = %q, want the call's id %s", id, d.Call)
	}
	if n := invoicer.hits.Load(); n != 1 {
		t.Errorf("the invoicer got %d requests, want 1", n)
	}
}

// TestEndToEndRestartLosesNothing: a new hub on the same database delivers
// every pending and sending delivery a stopped hub left, and no (id,
// attempt) reaches the app twice.
func TestEndToEndRestartLosesNothing(t *testing.T) {
	t.Parallel()
	var (
		mu       sync.Mutex
		received []string // id/attempt
	)
	invoicer := newReplyingApp(t, http.StatusOK, func(request []byte) string {
		var r struct {
			ID   string `json:"id"`
			Meta struct {
				Attempt int `json:"attempt"`
			} `json:"meta"`
		}
		_ = json.Unmarshal(request, &r)
		mu.Lock()
		received = append(received, r.ID+"/"+strconv.Itoa(r.Meta.Attempt))
		mu.Unlock()
		return `{"jsonrpc":"2.0","id":"` + r.ID + `","result":{"id":"INV-2041","status":"sent"}}`
	})
	h := newStoppedRulesE2E(t, invoicer)
	ctx := t.Context()
	if _, err := h.registry.Publish(ctx, h.operator, invoicerManifest(invoicer.URL, "3.1.1", true)); err != nil {
		t.Fatalf("Publish: %v", err)
	}
	if _, err := h.rules.Apply(ctx, h.operator, ruleSet(t, quickstart)); err != nil {
		t.Fatalf("Apply: %v", err)
	}

	// The stopped hub took 5 events in. It had claimed the fourth's first
	// attempt and the app ran it, and it had claimed the fifth's and
	// stopped before sending it.
	var deliveries []domain.Delivery
	for range 5 {
		receipt, err := h.events.Publish(ctx, h.shop, "shop", []byte(orderPaid))
		if err != nil {
			t.Fatalf("Publish: %v", err)
		}
		deliveries = append(deliveries, h.waitDelivery(t, receipt.ID, "pending", func(domain.Delivery) bool { return true }))
	}
	sent, unsent := deliveries[3], deliveries[4]
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for _, d := range []domain.Delivery{sent, unsent} {
			if ok, err := tx.ClaimDelivery(ctx, d.Call, 1, nil); err != nil || !ok {
				return errors.Join(err, errors.New("not claimed"))
			}
		}
		return tx.AddCallRecord(ctx, domain.CallRecord{
			ID: sent.Call, Attempt: 1, App: "invoicer", Action: "create_invoice", StartedAt: h.now(),
			Outcome: domain.CallOK, Params: sent.Params,
		})
	})
	if err != nil {
		t.Fatal(err)
	}

	// The new hub opens the same file.
	store, err := sqlite.Open(ctx, h.path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	callers := map[domain.TransportKind]core.Caller{domain.TransportHTTP: jsonrpc.New(jsonrpc.Options{Version: "test", Key: hubKey})}
	dispatcher := core.NewDispatcher(store, core.NewCalls(store, core.NewFeed(), callers, h.now, rand.Reader, log, testSealingKey, core.Hooks{}), h.now, rand.Reader, log, core.DefaultWorkers, func(domain.EventID) {})
	h.run(t, dispatcher)

	// The unsent attempt may have run, and the action is idempotent: it is
	// retried after its backoff.
	h.waitDelivery(t, unsent.Event, "the unsent attempt resolved", func(d domain.Delivery) bool {
		return d.State == domain.DeliveryPending && d.Attempts == 1
	})
	h.advance(domain.Backoff(1, 0))
	dispatcher.Notify()
	for _, d := range deliveries {
		got := h.waitDelivery(t, d.Event, "delivered", func(d domain.Delivery) bool { return d.State == domain.DeliveryDelivered })
		want := 1
		if d.Call == unsent.Call {
			want = 2
		}
		if got.Attempts != want {
			t.Errorf("%s delivered at attempt %d, want %d", d.Call, got.Attempts, want)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	seen := map[string]bool{}
	for _, r := range received {
		if seen[r] {
			t.Errorf("the app got %s twice", r)
		}
		seen[r] = true
	}
	if len(received) != 4 {
		t.Errorf("the app got %v, want 4 calls: the 3 pending, and attempt 2 of the unsent one", received)
	}
	if seen[string(sent.Call)+"/1"] {
		t.Errorf("the app got %s again, which it had run", sent.Call)
	}
}
