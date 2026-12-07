package sqlite_test

import (
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/validate"
)

// pauseA pauses rule a by hand, as of t0.
func (h *deliveriesHub) pauseA(t *testing.T) {
	t.Helper()
	h.update(t, func(tx core.Tx) error {
		return tx.PutRulePause(t.Context(), domain.RulePause{Rule: "a", Cause: domain.PauseManual, At: t0, By: "tok_operator"})
	})
}

func (h *deliveriesHub) update(t *testing.T, f func(tx core.Tx) error) {
	t.Helper()
	if err := h.store.Update(t.Context(), f); err != nil {
		t.Fatal(err)
	}
}

// moved runs one of Hold, Release and DropDeliveries and returns the
// events it moved.
func (h *deliveriesHub) moved(t *testing.T, f func(tx core.Tx) ([]domain.EventID, error)) []domain.EventID {
	t.Helper()
	var out []domain.EventID
	h.update(t, func(tx core.Tx) error {
		var err error
		out, err = f(tx)
		return err
	})
	return out
}

// TestNoPendingDeliveryWhilePaused: every write that would make a delivery
// pending stores it paused instead while its rule has a pause (ADR-0022 §6).
func TestNoPendingDeliveryWhilePaused(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	retried := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 1})
	unclaimed := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 2})
	h.pauseA(t)

	added := h.pending(t, "up", 0, t0)
	if got := h.delivery(t, added); got.State != domain.DeliveryPaused || !got.DueAt.IsZero() {
		t.Errorf("AddEvent of a pending delivery: %s due %v, want paused with no due time", got.State, got.DueAt)
	}

	next := retried
	next.State, next.Attempts, next.DueAt = domain.DeliveryPending, 1, t0.Add(time.Minute)
	h.update(t, func(tx core.Tx) error {
		ok, err := tx.SetDelivery(ctx, retried.Call, 1, next)
		if !ok {
			t.Error("SetDelivery moved nothing")
		}
		return err
	})
	if got := h.delivery(t, retried); got.State != domain.DeliveryPaused || got.Attempts != 1 || !got.DueAt.IsZero() {
		t.Errorf("SetDelivery to a retry: %+v, want paused at attempt 1", got)
	}

	h.update(t, func(tx core.Tx) error {
		ok, err := tx.UnclaimDelivery(ctx, unclaimed.Call, 2, t0)
		if !ok {
			t.Error("UnclaimDelivery moved nothing")
		}
		return err
	})
	if got := h.delivery(t, unclaimed); got.State != domain.DeliveryPaused || got.Attempts != 1 || !got.DueAt.IsZero() {
		t.Errorf("UnclaimDelivery: %+v, want paused at attempt 1", got)
	}

	if diff := gocmp.Diff([]domain.CallID(nil), h.due(t, t0.Add(time.Hour), 10)); diff != "" {
		t.Errorf("DueDeliveries reads paused rows (-want +got):\n%s", diff)
	}
}

// TestHoldReleaseAndDrop: a pause holds a rule's pending deliveries, with
// their attempts; a release makes them due under a revision, unmapped; a
// removal fails them as rule_removed (ADR-0022 §4, §6).
func TestHoldReleaseAndDrop(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	first := h.pending(t, "up", 0, t0)
	retry := h.pending(t, "down", 2, t0.Add(time.Minute))
	sending := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 1})

	h.pauseA(t)
	held := h.moved(t, func(tx core.Tx) ([]domain.EventID, error) { return tx.HoldDeliveries(ctx, "a") })
	if diff := gocmp.Diff([]domain.EventID{first.Event, retry.Event}, held, cmpopts.SortSlices(func(a, b domain.EventID) bool { return a < b })); diff != "" {
		t.Errorf("HoldDeliveries (-want +got):\n%s", diff)
	}
	if got := h.delivery(t, retry); got.State != domain.DeliveryPaused || got.Attempts != 2 || !got.DueAt.IsZero() || got.Changes != 1 {
		t.Errorf("a held retry = %+v, want paused at attempt 2, one change", got)
	}
	if got := h.delivery(t, sending); got.State != domain.DeliverySending {
		t.Errorf("a sending delivery = %s, want it left to finish", got.State)
	}
	if got := h.due(t, t0.Add(time.Hour), 10); len(got) != 0 {
		t.Errorf("DueDeliveries = %v, want no paused row", got)
	}

	// Revision 2 changes rule a: the release maps it again under it.
	h.update(t, func(tx core.Tx) error {
		if err := tx.DeleteRulePause(ctx, "a", ""); err != nil {
			return err
		}
		return tx.AddRuleSet(ctx, domain.RuleSetRecord{Revision: 2, AppliedAt: t0, AppliedBy: "tok_operator", Rules: []domain.RuleRecord{
			{ID: "a", Source: "rules/a.yaml", Digest: "sha256:1a", Document: []byte(`{"rule":"a","v":2}`)},
		}})
	})
	due := t0.Add(time.Hour)
	released := h.moved(t, func(tx core.Tx) ([]domain.EventID, error) { return tx.ReleaseDeliveries(ctx, "a", 2, due) })
	if len(released) != 2 {
		t.Errorf("ReleaseDeliveries moved %v, want both held", released)
	}
	got := h.delivery(t, first)
	want := first
	want.RuleSet, want.Params, want.DueAt, want.Changes = 2, nil, due, 2
	if diff := gocmp.Diff(want, got); diff != "" {
		t.Errorf("a released delivery (-want +got):\n%s", diff)
	}

	// An unmapped delivery is claimed only with the input built for it,
	// which the claim stores.
	h.claim(t, first.Call, 1, false)
	h.update(t, func(tx core.Tx) error {
		ok, err := tx.ClaimDelivery(ctx, first.Call, 1, []byte(`{"v":2}`))
		if !ok {
			t.Error("ClaimDelivery with params claimed nothing")
		}
		return err
	})
	if got := h.delivery(t, first); got.State != domain.DeliverySending || string(got.Params) != `{"v":2}` {
		t.Errorf("claimed = %+v, want sending with the new input", got)
	}

	// A map that fails moves the delivery to failed, once.
	problems := []validate.Problem{{Code: validate.CodeTypeMismatch, At: "/map/amount", Message: "wrong"}}
	failed := h.delivery(t, retry)
	failed.Problems = problems
	for _, want := range []bool{true, false} {
		h.update(t, func(tx core.Tx) error {
			ok, err := tx.FailUnmapped(ctx, failed)
			if ok != want {
				t.Errorf("FailUnmapped = %t, want %t", ok, want)
			}
			return err
		})
	}
	if got := h.delivery(t, retry); got.State != domain.DeliveryFailed || got.Reason != domain.FailMappingError || len(got.Problems) != 1 || got.Params != nil {
		t.Errorf("failed map = %+v, want failed as mapping_error with its problems", got)
	}

	// Removing the rule fails what it holds.
	third := h.pending(t, "up", 0, t0)
	h.pauseA(t)
	h.moved(t, func(tx core.Tx) ([]domain.EventID, error) { return tx.HoldDeliveries(ctx, "a") })
	dropped := h.moved(t, func(tx core.Tx) ([]domain.EventID, error) { return tx.DropDeliveries(ctx, "a") })
	if diff := gocmp.Diff([]domain.EventID{third.Event}, dropped); diff != "" {
		t.Errorf("DropDeliveries (-want +got):\n%s", diff)
	}
	if got := h.delivery(t, third); got.State != domain.DeliveryFailed || got.Reason != domain.FailRuleRemoved {
		t.Errorf("dropped = %+v, want failed as rule_removed", got)
	}
}

// TestPausedExpiresAndIsKept: a paused delivery expires 72 hours after its
// event like a pending one, and keeps its event from retention until then.
func TestPausedExpiresAndIsKept(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	h.pauseA(t)
	old := h.pending(t, "up", 0, t0)
	young := h.add(t, t0.Add(2*time.Hour), domain.Delivery{App: "up", State: domain.DeliveryPending, DueAt: t0})

	h.update(t, func(tx core.Tx) error { return tx.DeleteEvents(ctx, t0.Add(3*time.Hour), 10) })
	if got := h.delivery(t, old); got.State != domain.DeliveryPaused {
		t.Errorf("after retention the paused delivery is %s, want kept", got.State)
	}
	var expired []domain.Delivery
	h.update(t, func(tx core.Tx) error {
		var err error
		expired, err = tx.ExpireDeliveries(ctx, t0.Add(time.Hour), 10)
		return err
	})
	if len(expired) != 1 || expired[0].Call != old.Call || expired[0].Reason != domain.FailExpired {
		t.Errorf("ExpireDeliveries = %+v, want the old paused one, expired", expired)
	}
	if got := h.delivery(t, young); got.State != domain.DeliveryPaused {
		t.Errorf("young = %s, want still paused", got.State)
	}
}

// TestPausesPinsAndChecks round-trips rule_pauses, rule_pins and an app's
// check, and holds their foreign keys and CHECKs.
func TestPausesPinsAndChecks(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	v1, v2 := version(t, "1.0.0"), version(t, "2.0.0")
	h.update(t, func(tx core.Tx) error {
		m := record(t, "up", "2.0.0", t0)
		if err := tx.AddManifest(ctx, m); err != nil {
			return err
		}
		return tx.PutApp(ctx, domain.App{ID: "up", Current: m.Version, LastSeen: t0})
	})
	findings := []domain.CompatFinding{{
		Code: compat.CodeFieldRemoved, Effect: compat.Breaking, At: "/actions/create_invoice/input", Path: []string{"currency"},
		Reason: "removed", Rules: []compat.Use{{Rule: "a", Fields: []string{"currency"}}},
	}}
	pause := domain.RulePause{Rule: "a", Cause: domain.PauseContract, App: "up", Good: v1, Broken: v2, Findings: findings, At: t0}
	manual := domain.RulePause{Rule: "a", Cause: domain.PauseManual, At: t0.Add(time.Second), By: "tok_operator"}
	pin := domain.RulePin{Rule: "b", App: "up", Version: v1, At: t0, By: "tok_operator"}
	check := domain.ContractCheck{App: "up", Version: v2, Against: v1, Report: domain.CompatReport{Findings: findings}}
	h.update(t, func(tx core.Tx) error {
		for _, p := range []domain.RulePause{pause, manual} {
			if err := tx.PutRulePause(ctx, p); err != nil {
				return err
			}
		}
		if err := tx.PutRulePin(ctx, pin); err != nil {
			return err
		}
		return tx.PutAppCheck(ctx, check)
	})

	err := h.store.View(ctx, func(tx core.ReadTx) error {
		pauses, err := tx.RulePauses(ctx)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff([]domain.RulePause{manual, pause}, pauses, cmpopts.EquateEmpty(), versionText); diff != "" {
			t.Errorf("RulePauses (-want +got):\n%s", diff)
		}
		pins, err := tx.RulePins(ctx)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff([]domain.RulePin{pin}, pins, versionText); diff != "" {
			t.Errorf("RulePins (-want +got):\n%s", diff)
		}
		got, err := tx.AppCheck(ctx, "up")
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(check, got, cmpopts.EquateEmpty(), versionText); diff != "" {
			t.Errorf("AppCheck (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	for name, put := range map[string]func(tx core.Tx) error{
		"a pin to a version not stored": func(tx core.Tx) error {
			return tx.PutRulePin(ctx, domain.RulePin{Rule: "a", App: "up", Version: version(t, "9.0.0"), At: t0, By: "tok_operator"})
		},
		"a manual pause naming an app": func(tx core.Tx) error {
			p := manual
			p.Rule, p.App = "b", "up"
			return tx.PutRulePause(ctx, p)
		},
		"a contract pause from a version not stored": func(tx core.Tx) error {
			p := pause
			p.Rule, p.Good = "b", version(t, "0.9.0")
			return tx.PutRulePause(ctx, p)
		},
	} {
		if err := h.store.Update(ctx, put); err == nil {
			t.Errorf("%s: stored, want a constraint error", name)
		}
	}
}
