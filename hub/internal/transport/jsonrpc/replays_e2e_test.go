package jsonrpc_test

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The replays' end-to-end test runs the rule engine and core.Replays on
// SQLite with the real adapter and an httptest invoicer that keeps one
// invoice per call id (ADR-0024 §12). It is BORG-410's proof that a replay
// of an action that already ran makes no second invoice.

// invoiceBook is an invoicer whose create_invoice isn't idempotent in the
// manifest, but that de-duplicates on the call id as spec §7 advises: the
// first request for an id makes an invoice, and a repeated id gets that
// invoice back. It answers a new id only after the hub's timeout, as if it
// had stalled after making the invoice.
type invoiceBook struct {
	*httptest.Server
	mu       sync.Mutex
	invoices map[string]string // call id → invoice id
	requests []bookRequest
}

type bookRequest struct {
	ID     domain.CallID
	Params json.RawMessage
	Meta   struct {
		Attempt int `json:"attempt"`
	}
}

func newInvoiceBook(t *testing.T) *invoiceBook {
	t.Helper()
	b := &invoiceBook{invoices: map[string]string{}}
	b.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req bookRequest
		if err := json.Unmarshal(body, &req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		b.mu.Lock()
		b.requests = append(b.requests, req)
		invoice, seen := b.invoices[string(req.ID)]
		if !seen {
			invoice = "INV-" + strconv.Itoa(2041+len(b.invoices))
			b.invoices[string(req.ID)] = invoice
		}
		b.mu.Unlock()
		if !seen {
			time.Sleep(400 * time.Millisecond) // past the action's 200 ms
		}
		id, _ := json.Marshal(req.ID)
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":`+string(id)+`,"result":{"id":"`+invoice+`","status":"sent"}}`)
	}))
	t.Cleanup(b.Close)
	return b
}

func (b *invoiceBook) count() (invoices int, requests []bookRequest) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.invoices), append([]bookRequest(nil), b.requests...)
}

// slowInvoicerManifest is invoicerManifest with a 200 ms timeout, and
// create_invoice not idempotent: a timeout is never retried.
func slowInvoicerManifest(url string) []byte {
	return []byte(`{"koopla":"0.1","app":"invoicer","version":"3.2.0",
		"transport":{"kind":"http","url":"` + url + `/koopla"},
		"actions":{"create_invoice":{"input":{"$ref":"#/schemas/InvoiceInput"},"output":{"$ref":"#/schemas/Invoice"},
			"idempotent":false,"timeoutMs":200}},
		"schemas":{
			"InvoiceInput":{"type":"object","required":["billTo","amount","currency"],
				"properties":{"billTo":{"type":"string"},"amount":{"type":"number","exclusiveMinimum":0},"currency":{"type":"string"}}},
			"Invoice":{"type":"object","required":["id","status"],
				"properties":{"id":{"type":"string"},"status":{"enum":["draft","sent","paid","void"]}}}}}`)
}

// TestEndToEndReplayMakesNoSecondInvoice: a call that timed out after the
// invoicer made its invoice fails as not_retryable. Replayed, it goes out
// with the same id at attempt 2, and the invoicer answers with the invoice
// it made: one invoice. Replayed against current after an apply that
// changed the map, a second event's call carries the new input under its
// own id. A second replay finds nothing to replay.
func TestEndToEndReplayMakesNoSecondInvoice(t *testing.T) {
	t.Parallel()
	book := newInvoiceBook(t)
	h := newRulesE2E(t, &app{Server: book.Server})
	if _, err := h.registry.Publish(t.Context(), h.invoicer, slowInvoicerManifest(book.URL)); err != nil {
		t.Fatalf("Publish: %v", err)
	}
	if _, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, quickstart)); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	feed := core.NewFeed()
	t.Cleanup(feed.Close)
	replays := core.NewReplays(h.store, h.now, rand.Reader, feed, h.dispatcher.Notify, func(domain.EventID) {})

	publish := func() domain.EventID {
		t.Helper()
		receipt, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
		if err != nil {
			t.Fatalf("Publish: %v", err)
		}
		d := h.waitDelivery(t, receipt.ID, "the timeout", func(d domain.Delivery) bool { return d.State == domain.DeliveryFailed })
		if d.Reason != domain.FailNotRetryable || d.Attempts != 1 {
			t.Fatalf("delivery = %s %s at %d, want failed not_retryable at attempt 1", d.State, d.Reason, d.Attempts)
		}
		return receipt.ID
	}
	replay := func(id domain.EventID, against domain.Against) error {
		t.Helper()
		_, err := replays.Start(t.Context(), h.operator, domain.ReplayRequest{
			Select: domain.ReplaySelection{IDs: []string{string(id)}}, Against: against,
		})
		return err
	}

	first := publish()
	if n, _ := book.count(); n != 1 {
		t.Fatalf("%d invoices after the timeout, want 1: the invoicer made it before stalling", n)
	}
	if err := replay(first, domain.AgainstOriginal); err != nil {
		t.Fatalf("Start: %v", err)
	}
	d := h.waitDelivery(t, first, "delivered", func(d domain.Delivery) bool { return d.State == domain.DeliveryDelivered })
	n, sent := book.count()
	if n != 1 || len(sent) != 2 || sent[1].ID != d.Call || sent[1].ID != sent[0].ID || sent[1].Meta.Attempt != 2 {
		t.Fatalf("%d invoices from %+v, want 1, and the replay sent the same id at attempt 2", n, sent)
	}
	if string(sent[1].Params) != string(sent[0].Params) {
		t.Errorf("the replay sent %s, want the stored input %s", sent[1].Params, sent[0].Params)
	}

	// Against current after an apply that doubles the amount.
	second := publish()
	if _, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, `{"commit": "main@5b3c02d", "basedOn": 1, "rules": [{"source": "rules/invoice-on-order.yaml",
		"rule": {"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
			"map": {"billTo": "$.customer.email", "amount": "$.total * 2", "currency": "$.currency"}}}]}`)); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	if err := replay(second, domain.AgainstCurrent); err != nil {
		t.Fatalf("Start: %v", err)
	}
	d = h.waitDelivery(t, second, "delivered", func(d domain.Delivery) bool { return d.State == domain.DeliveryDelivered })
	n, sent = book.count()
	last := sent[len(sent)-1]
	if n != 2 || last.ID != d.Call || last.Meta.Attempt != 2 || d.RuleSet != 2 {
		t.Errorf("%d invoices, last request %+v, delivery revision %d; want 2, the same id at attempt 2, revision 2", n, last, d.RuleSet)
	}
	var params struct{ Amount float64 }
	if err := json.Unmarshal(last.Params, &params); err != nil || params.Amount != 259.8 {
		t.Errorf("the current replay sent %s, want the new map's amount 259.8", last.Params)
	}

	if err := replay(first, domain.AgainstOriginal); !errors.Is(err, domain.ErrNothingToReplay) {
		t.Errorf("a second replay = %v, want ErrNothingToReplay", err)
	}
	if n, _ := book.count(); n != 2 {
		t.Errorf("%d invoices at the end, want 2: one per event", n)
	}
}
