package core_test

import (
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestTrafficRead reads the traffic of a log on SQLite with an attempt on
// each side of every window's start: exactly at at − W is in, a millisecond
// earlier is out (ADR-0012 §11).
func TestTrafficRead(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.publish(t, []byte(`{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`))
	at := h.clock.Now()
	traffic := core.NewTraffic(h.store, h.clock.Now)

	rec := func(id domain.CallID, app domain.AppID, outcome domain.CallOutcome, started time.Time) domain.CallRecord {
		r := domain.CallRecord{ID: id, Attempt: 1, App: app, Action: "create_invoice", StartedAt: started, Outcome: outcome, Params: []byte(`{}`)}
		if outcome == domain.CallRefused {
			r.Reason = domain.RefusedAppNotFound
		}
		return r
	}
	ms := time.Millisecond
	failIn := rec("call_fail_in", "invoicer", domain.CallTimeout, at.Add(-15*time.Minute))
	records := []domain.CallRecord{
		rec("call_rate_in", "invoicer", domain.CallOK, at.Add(-5*time.Minute)),     // minute 55
		rec("call_rate_out", "invoicer", domain.CallOK, at.Add(-5*time.Minute-ms)), // minute 54
		rec("call_hour_in", "invoicer", domain.CallOK, at.Add(-time.Hour)),         // minute 0
		rec("call_hour_out", "invoicer", domain.CallOK, at.Add(-time.Hour-ms)),     // before the hour
		failIn, // minute 45, failing
		rec("call_fail_out", "invoicer", domain.CallTimeout, at.Add(-15*time.Minute-ms)), // minute 44, not failing
		rec("call_now", "invoicer", domain.CallOK, at),                                   // the next read's
		rec("call_ghost", "ghost", domain.CallRefused, at.Add(-time.Minute)),             // minute 59, the hub's only
	}
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		for _, r := range records {
			if err := tx.AddCallRecord(t.Context(), r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	got, err := traffic.Read(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	hub := make([]int, 60)
	hub[0], hub[44], hub[45], hub[54], hub[55], hub[59] = 1, 1, 1, 1, 1, 1
	invoicer := make([]int, 12)
	invoicer[0], invoicer[8], invoicer[9], invoicer[10], invoicer[11] = 1, 1, 1, 1, 1
	want := domain.Traffic{
		At: at,
		Hub: domain.HubTraffic{
			CallsPerMinute: 2.0 / 5,
			LastHour:       domain.Series{Bucket: time.Minute, Counts: hub},
		},
		Apps: []domain.AppTraffic{
			{
				App:            "invoicer",
				CallsPerMinute: 1.0 / 5,
				LastHour:       domain.Series{Bucket: 5 * time.Minute, Counts: invoicer},
				FailingCalls:   1,
				LastFailure: &domain.CallSummary{
					ID: failIn.ID, Attempt: 1, App: "invoicer", Action: failIn.Action,
					StartedAt: failIn.StartedAt, Outcome: domain.CallTimeout,
				},
				LastCallAt: at,
			},
			{App: "notes", LastHour: domain.Series{Bucket: 5 * time.Minute, Counts: make([]int, 12)}},
		},
		Rules: []domain.RuleTraffic{},
	}
	if diff := cmp.Diff(want, got, versionText); diff != "" {
		t.Errorf("Read (-want +got):\n%s", diff)
	}
}

// TestTrafficReadRules reads the numbers of each active rule from the same
// snapshot as the apps' (ADR-0012 §9).
func TestTrafficReadRules(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	at := h.clock.Now()
	traffic := core.NewTraffic(h.store, h.clock.Now)

	newest := domain.CallRecord{
		ID: "call_2", Attempt: 1, App: "invoicer", Action: "create_invoice", Rule: "invoice-on-order",
		StartedAt: at.Add(-time.Minute), Duration: 59 * time.Millisecond, Outcome: domain.CallOK, Params: []byte(`{}`),
	}
	older := newest
	older.ID, older.StartedAt = "call_1", at.Add(-4*time.Minute)
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		for _, r := range []domain.CallRecord{older, newest} {
			if err := tx.AddCallRecord(t.Context(), r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	got, err := traffic.Read(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	want := []domain.RuleTraffic{{
		Rule:           "invoice-on-order",
		CallsPerMinute: 2.0 / 5,
		LastCall: &domain.CallSummary{
			ID: newest.ID, Attempt: 1, App: "invoicer", Action: "create_invoice", Rule: "invoice-on-order",
			StartedAt: newest.StartedAt, Duration: newest.Duration, Outcome: domain.CallOK,
		},
	}}
	if diff := cmp.Diff(want, got.Rules, versionText); diff != "" {
		t.Errorf("Read's Rules (-want +got):\n%s", diff)
	}
}

func TestTrafficIsForTheOperator(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	token := h.pairInvoicer(t)
	traffic := core.NewTraffic(h.store, h.clock.Now)

	app := domain.Principal{Kind: domain.PrincipalApp, App: "invoicer", Scopes: token.Scopes, Token: token.ID}
	for _, who := range []domain.Principal{app, {}} {
		_, err := traffic.Read(t.Context(), who)
		wantForbidden(t, "Traffic.Read", err)
	}
}
