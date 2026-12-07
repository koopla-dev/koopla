package jsonrpc_test

import (
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestEndToEndPausedRuleWaitsForTheFix is ADR-0022 §12's end to end on
// httptest apps: invoicer 4.0.0 drops currency, so the quickstart rule
// pauses and two orders wait with nothing sent. Then a fix lets each one
// through once: 4.1.0 brings currency back, or the rule is pinned to
// 3.1.0, the version newE2E pairs.
func TestEndToEndPausedRuleWaitsForTheFix(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name string
		fix  func(t *testing.T, h *rulesE2E, url string)
		// The record's version, and the version the input was checked
		// against when pinned.
		version, pinned string
	}{
		{
			name: "a version that brings the field back",
			fix: func(t *testing.T, h *rulesE2E, url string) {
				h.publish(t, invoicerManifest(url, "4.1.0", false))
			},
			version: "4.1.0",
		},
		{
			name: "a pin to the version before",
			fix: func(t *testing.T, h *rulesE2E, _ string) {
				if _, err := h.rules.Pin(t.Context(), h.operator, "invoice-on-order", "invoicer", "3.1.0"); err != nil {
					t.Fatalf("Pin: %v", err)
				}
			},
			version: "4.0.0", pinned: "3.1.0",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			invoicer := newEchoApp(t, `{"jsonrpc":"2.0","id":"ID","result":{"id":"INV-2041","status":"sent"}}`)
			h := newRulesE2E(t, invoicer.app)
			if _, err := h.rules.Apply(t.Context(), h.operator, ruleSet(t, quickstart)); err != nil {
				t.Fatalf("Apply: %v", err)
			}

			h.publish(t, invoicerWithoutCurrency(invoicer.URL, "4.0.0"))
			var ids []domain.EventID
			for range 2 {
				receipt, err := h.events.Publish(t.Context(), h.shop, "shop", []byte(orderPaid))
				if err != nil {
					t.Fatalf("Publish: %v", err)
				}
				ids = append(ids, receipt.ID)
			}
			// The dispatcher runs: give it time to send what it shouldn't.
			time.Sleep(100 * time.Millisecond)
			for _, id := range ids {
				if d := h.deliveries(t, id); len(d) != 1 || d[0].State != domain.DeliveryPaused {
					t.Fatalf("deliveries of %s = %+v, want one, paused", id, d)
				}
			}
			if n := invoicer.hits.Load(); n != 0 {
				t.Fatalf("the invoicer got %d calls while the rule was paused, want 0", n)
			}

			tt.fix(t, h, invoicer.URL)
			calls := map[domain.CallID]bool{}
			for _, id := range ids {
				ds := h.delivered(t, id)
				if ds[0].State != domain.DeliveryDelivered || ds[0].Attempts != 1 {
					t.Errorf("delivery of %s = %s at %d, want delivered first try", id, ds[0].State, ds[0].Attempts)
				}
				calls[ds[0].Call] = true
				rec := h.record(t, ds[0].Call)
				if rec.Version.String() != tt.version || rec.Pinned.String() != tt.pinned || rec.Outcome != domain.CallOK {
					t.Errorf("record = version %s, pinned %q, %s; want %s, %q, ok", rec.Version, rec.Pinned, rec.Outcome, tt.version, tt.pinned)
				}
			}
			if n := invoicer.hits.Load(); n != 2 || len(calls) != 2 {
				t.Errorf("the invoicer got %d calls for %d deliveries, want one each", n, len(calls))
			}
			if body := string(*invoicer.body.Load()); !strings.Contains(body, `"currency":"EUR"`) {
				t.Errorf("the invoicer received %s, want the currency mapped", body)
			}
		})
	}
}

// invoicerWithoutCurrency is invoicerManifest with currency gone from
// create_invoice's input.
func invoicerWithoutCurrency(url, version string) []byte {
	m := string(invoicerManifest(url, version, false))
	m = strings.Replace(m, `"required":["billTo","amount","currency"]`, `"required":["billTo","amount"]`, 1)
	return []byte(strings.Replace(m, `,"currency":{"type":"string"}`, "", 1))
}

func (h *rulesE2E) publish(t *testing.T, manifest []byte) {
	t.Helper()
	if _, err := h.registry.Publish(t.Context(), h.operator, manifest); err != nil {
		t.Fatalf("Publish: %v", err)
	}
}

func (h *rulesE2E) deliveries(t *testing.T, id domain.EventID) []domain.Delivery {
	t.Helper()
	var ds []domain.Delivery
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		_, ds, err = tx.Event(t.Context(), id)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return ds
}

// record returns the call's one attempt.
func (h *rulesE2E) record(t *testing.T, id domain.CallID) domain.CallRecord {
	t.Helper()
	var records []domain.CallRecord
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		records, err = tx.CallRecords(t.Context(), id)
		return err
	})
	if err != nil || len(records) != 1 {
		t.Fatalf("CallRecords(%s) = %+v, %v; want one", id, records, err)
	}
	return records[0]
}
