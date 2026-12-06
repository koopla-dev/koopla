package core_test

import (
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// delivered waits until the event's deliveries are all done, and returns
// them.
func (h *ruleHub) delivered(t *testing.T, id domain.EventID) []domain.Delivery {
	t.Helper()
	var ds []domain.Delivery
	eventually(t, "the deliveries of "+string(id), func() bool {
		_, ds = h.event(t, id)
		for _, d := range ds {
			if d.State != domain.DeliveryDone {
				return false
			}
		}
		return true
	})
	return ds
}

func TestDispatcherSendsEachDeliveryOnce(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)

	// More events than workers.
	var ids []domain.EventID
	for range 5 {
		ids = append(ids, h.publishOrderPaid(t).ID)
	}
	calls := map[domain.CallID]domain.EventID{}
	for _, id := range ids {
		for _, d := range h.delivered(t, id) {
			calls[d.Call] = id
		}
	}

	sent := h.caller.requests()
	if len(sent) != 5 {
		t.Fatalf("sent %d calls, want 5", len(sent))
	}
	for _, req := range sent {
		event, ok := calls[req.ID]
		switch {
		case !ok:
			t.Errorf("sent %s, which is no delivery's call", req.ID)
		case req.App != "invoicer" || req.Action != "create_invoice":
			t.Errorf("sent to %s.%s, want invoicer.create_invoice", req.App, req.Action)
		case req.Meta != domain.CallMeta{Rule: "invoice-on-order", Event: string(event), Attempt: 1}:
			t.Errorf("meta = %+v, want the rule, the event %s and attempt 1", req.Meta, event)
		case string(req.Params) != `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`:
			t.Errorf("params = %s, want the mapped input", req.Params)
		}
		delete(calls, req.ID)
	}
	for _, rec := range h.records(t, sent[0].ID) {
		if rec.Outcome != domain.CallOK || rec.Rule != "invoice-on-order" {
			t.Errorf("record = %+v, want an ok call for the rule", rec)
		}
	}
}

func TestDispatcherSendsWhatWasPendingAtStart(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	// No dispatcher runs: the deliveries wait, as in a hub that stopped.
	id := h.publishOrderPaid(t).ID
	if len(h.pending(t)) != 1 {
		t.Fatal("no pending delivery")
	}

	h.run(t)
	h.delivered(t, id)
	if len(h.caller.requests()) != 1 {
		t.Errorf("sent %d calls, want 1", len(h.caller.requests()))
	}
}

func TestDispatcherDoesNotResendARecordedCall(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	id := h.publishOrderPaid(t).ID
	_, ds := h.event(t, id)
	// The hub stopped after recording the call, before the delivery's
	// state was set.
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		return tx.AddCallRecord(t.Context(), domain.CallRecord{
			ID: ds[0].Call, Attempt: 1, App: "invoicer", Action: "create_invoice", StartedAt: h.clock.Now(),
			Outcome: domain.CallOK, Params: ds[0].Params,
		})
	})
	if err != nil {
		t.Fatal(err)
	}

	h.run(t)
	h.delivered(t, id)
	if sent := h.caller.requests(); len(sent) != 0 {
		t.Errorf("sent %v, want nothing: the call is already recorded", sent)
	}
}

func TestNotifyWakesRun(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)

	// Run has found nothing and waits for its 5-second tick; Publish
	// wakes it.
	id := h.publishOrderPaid(t).ID
	h.delivered(t, id)
}
