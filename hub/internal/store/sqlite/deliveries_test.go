package sqlite_test

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// deliveriesHub is a store with seedRules, the apps up (reachable), down and
// busy (both unreachable), and one event per delivery a test adds.
type deliveriesHub struct {
	store *sqlite.Store
	n     int
}

func newDeliveriesHub(t *testing.T) *deliveriesHub {
	t.Helper()
	h := &deliveriesHub{store: open(t, filepath.Join(t.TempDir(), "hub.db"))}
	seedRules(t, h.store)
	ctx := t.Context()
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for _, app := range []domain.App{
			{ID: "up", LastSeen: t0, UnreachedAt: t0.Add(-time.Second)},
			{ID: "down", LastSeen: t0, UnreachedAt: t0.Add(time.Second)},
			{ID: "busy", LastSeen: t0, UnreachedAt: t0.Add(time.Second)},
		} {
			m := record(t, string(app.ID), "1.0.0", t0)
			app.Current = m.Version
			if err := tx.AddManifest(ctx, m); err != nil {
				return err
			}
			if err := tx.PutApp(ctx, app); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

// add stores d, filling in its event, received at received, its rule and
// its params. It returns d as stored.
func (h *deliveriesHub) add(t *testing.T, received time.Time, d domain.Delivery) domain.Delivery {
	t.Helper()
	h.n++
	e := domain.EventRecord{
		ID: domain.EventID(fmt.Sprintf("evt_%026d", h.n)), App: "shop", Event: "order.paid", Version: shopVersion(t),
		ReceivedAt: received, Payload: []byte(`{}`), RuleSet: 1,
	}
	d.Event, d.Rule, d.RuleSet, d.Params = e.ID, "a", 1, []byte(`{}`)
	if d.Call == "" {
		d.Call = domain.CallID(fmt.Sprintf("call_%016d", h.n))
	}
	if err := h.store.Update(t.Context(), func(tx core.Tx) error { return tx.AddEvent(t.Context(), e, []domain.Delivery{d}) }); err != nil {
		t.Fatalf("AddEvent: %v", err)
	}
	return d
}

// pending adds a pending delivery to app with attempts, due at due.
func (h *deliveriesHub) pending(t *testing.T, app domain.AppID, attempts int, due time.Time) domain.Delivery {
	t.Helper()
	return h.add(t, t0, domain.Delivery{App: app, State: domain.DeliveryPending, Attempts: attempts, DueAt: due})
}

func (h *deliveriesHub) due(t *testing.T, now time.Time, limit int) []domain.CallID {
	t.Helper()
	var out []domain.CallID
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		ds, err := tx.DueDeliveries(t.Context(), now, limit)
		for _, d := range ds {
			out = append(out, d.Call)
		}
		return err
	})
	if err != nil {
		t.Fatalf("DueDeliveries: %v", err)
	}
	return out
}

func (h *deliveriesHub) delivery(t *testing.T, d domain.Delivery) domain.Delivery {
	t.Helper()
	var out domain.Delivery
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		_, ds, err := tx.Event(t.Context(), d.Event)
		if err == nil {
			out = ds[0]
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestDueDeliveries(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	now := t0.Add(time.Hour)

	upLate := h.pending(t, "up", 2, now.Add(-time.Second))
	upFirst := h.pending(t, "up", 0, now.Add(-time.Minute))
	upTie := h.pending(t, "up", 1, now.Add(-time.Second))    // the same due_at as upLate, a newer event
	h.pending(t, "up", 1, now.Add(time.Second))              // not due yet
	downHeld := h.pending(t, "down", 1, now.Add(-time.Hour)) // held: a retry to an unreachable app
	downSecond := h.pending(t, "down", 0, now.Add(-time.Second))
	downProbe := h.pending(t, "down", 0, now.Add(-2*time.Second))
	h.pending(t, "busy", 0, now.Add(-time.Hour)) // held: busy has an attempt in flight
	h.add(t, t0, domain.Delivery{App: "busy", State: domain.DeliverySending, Attempts: 1})
	h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryDelivered, Attempts: 1})

	want := []domain.CallID{upFirst.Call, downProbe.Call, upLate.Call, upTie.Call}
	if diff := gocmp.Diff(want, h.due(t, now, 10)); diff != "" {
		t.Errorf("DueDeliveries: up's due deliveries and down's earliest first attempt, by due_at (-want +got):\n%s", diff)
	}
	if diff := gocmp.Diff(want[:2], h.due(t, now, 2)); diff != "" {
		t.Errorf("DueDeliveries(limit 2) (-want +got):\n%s", diff)
	}

	// The probe goes out: down has an attempt in flight, so it gets none.
	h.claim(t, downProbe.Call, 1, true)
	if diff := gocmp.Diff([]domain.CallID{upFirst.Call, upLate.Call, upTie.Call}, h.due(t, now, 10)); diff != "" {
		t.Errorf("DueDeliveries with down's probe in flight (-want +got):\n%s", diff)
	}

	// down answers: it is reachable, and everything of it that is due goes.
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		app, err := tx.App(t.Context(), "down")
		if err != nil {
			return err
		}
		app.LastSeen = app.UnreachedAt.Add(time.Millisecond)
		return tx.PutApp(t.Context(), app)
	})
	if err != nil {
		t.Fatal(err)
	}
	want = []domain.CallID{downHeld.Call, upFirst.Call, upLate.Call, upTie.Call, downSecond.Call}
	if diff := gocmp.Diff(want, h.due(t, now, 10)); diff != "" {
		t.Errorf("DueDeliveries once down is reachable: every due delivery (-want +got):\n%s", diff)
	}
}

func (h *deliveriesHub) claim(t *testing.T, call domain.CallID, attempt int, want bool) {
	t.Helper()
	var got bool
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		var err error
		got, err = tx.ClaimDelivery(t.Context(), call, attempt, nil)
		return err
	})
	if err != nil || got != want {
		t.Errorf("ClaimDelivery(%s, %d) = %t, %v; want %t", call, attempt, got, err, want)
	}
}

// TestDeliveryMoves: each move happens only from the state and attempt it
// expects, and changes nothing otherwise.
func TestDeliveryMoves(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	d := h.pending(t, "up", 1, t0)

	unclaim := func(attempt int, due time.Time) bool {
		var ok bool
		err := h.store.Update(ctx, func(tx core.Tx) error {
			var err error
			ok, err = tx.UnclaimDelivery(ctx, d.Call, attempt, due)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	set := func(attempt int, next domain.Delivery) bool {
		var ok bool
		err := h.store.Update(ctx, func(tx core.Tx) error {
			var err error
			ok, err = tx.SetDelivery(ctx, d.Call, attempt, next)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	want := func(state domain.DeliveryState, attempts int, due time.Time, reason domain.FailReason) {
		t.Helper()
		got := h.delivery(t, d)
		if got.State != state || got.Attempts != attempts || !got.DueAt.Equal(due) || got.Reason != reason {
			t.Errorf("delivery = %s at %d due %s %q, want %s at %d due %s %q",
				got.State, got.Attempts, got.DueAt, got.Reason, state, attempts, due, reason)
		}
	}

	h.claim(t, d.Call, 1, false) // pending at 1 claims attempt 2, not 1
	h.claim(t, d.Call, 3, false)
	if set(1, domain.Delivery{State: domain.DeliveryDelivered, Attempts: 1}) {
		t.Error("SetDelivery of a pending delivery changed it")
	}
	want(domain.DeliveryPending, 1, t0, "")

	h.claim(t, d.Call, 2, true)
	want(domain.DeliverySending, 2, time.Time{}, "")
	h.claim(t, d.Call, 2, false)
	if unclaim(3, t0) {
		t.Error("UnclaimDelivery at the wrong attempt changed it")
	}
	if !unclaim(2, t0.Add(time.Minute)) {
		t.Error("UnclaimDelivery at the claimed attempt changed nothing")
	}
	want(domain.DeliveryPending, 1, t0.Add(time.Minute), "")

	h.claim(t, d.Call, 2, true)
	retry := domain.Delivery{State: domain.DeliveryPending, Attempts: 2, DueAt: t0.Add(time.Hour)}
	if set(1, retry) {
		t.Error("SetDelivery at the wrong attempt changed it")
	}
	if !set(2, retry) {
		t.Error("SetDelivery at the claimed attempt changed nothing")
	}
	want(domain.DeliveryPending, 2, t0.Add(time.Hour), "")

	h.claim(t, d.Call, 3, true)
	if !set(3, domain.Delivery{State: domain.DeliveryFailed, Attempts: 3, Reason: domain.FailAttemptsExhausted}) {
		t.Error("SetDelivery to failed changed nothing")
	}
	want(domain.DeliveryFailed, 3, time.Time{}, domain.FailAttemptsExhausted)
	h.claim(t, d.Call, 4, false)
}

// TestClaimKeepsTheHold: a claim checks the hold and the one-probe rule
// again, in the write, so a dispatcher that read DueDeliveries before
// another claim, or before its app became unreachable, can't break them
// (ADR-0013 §5, §7).
func TestClaimKeepsTheHold(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)

	// A reachable app: any number of first attempts and retries at once.
	h.claim(t, h.pending(t, "up", 0, t0).Call, 1, true)
	h.claim(t, h.pending(t, "up", 0, t0).Call, 1, true)
	h.claim(t, h.pending(t, "up", 1, t0).Call, 2, true)

	// An unreachable app: one first attempt at a time, and no retries.
	retry := h.pending(t, "down", 1, t0)
	probe, second := h.pending(t, "down", 0, t0), h.pending(t, "down", 0, t0)
	h.claim(t, retry.Call, 2, false)
	h.claim(t, second.Call, 1, true) // any first attempt may be the probe
	h.claim(t, probe.Call, 1, false) // but only one at a time
	for _, d := range []domain.Delivery{retry, probe} {
		if got := h.delivery(t, d); got.State != domain.DeliveryPending || got.Attempts != d.Attempts {
			t.Errorf("unclaimed delivery = %s at %d, want pending at %d", got.State, got.Attempts, d.Attempts)
		}
	}
}

func TestSendingDeliveries(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	h.pending(t, "up", 0, t0)
	first := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 1})
	second := h.add(t, t0, domain.Delivery{App: "down", State: domain.DeliverySending, Attempts: 3})

	var got []domain.Delivery
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		got, err = tx.SendingDeliveries(t.Context(), 10)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff([]domain.Delivery{first, second}, got); diff != "" {
		t.Errorf("SendingDeliveries, oldest event first (-want +got):\n%s", diff)
	}
}

func TestExpireDeliveries(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	cutoff := t0.Add(time.Hour)

	var old []domain.Delivery
	for i := range 4 {
		old = append(old, h.add(t, t0.Add(time.Duration(3-i)*time.Minute), domain.Delivery{
			App: "down", State: domain.DeliveryPending, Attempts: 1, DueAt: t0,
		}))
	}
	sending := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 1})
	young := h.add(t, cutoff, domain.Delivery{App: "down", State: domain.DeliveryPending, DueAt: cutoff})

	// expire returns the deliveries it failed, as they are now.
	expire := func(limit int) []domain.Delivery {
		var out []domain.Delivery
		err := h.store.Update(ctx, func(tx core.Tx) error {
			var err error
			out, err = tx.ExpireDeliveries(ctx, cutoff, limit)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	// Oldest event first: the last two old ones arrived first.
	got := expire(2)
	want := []domain.Delivery{old[3], old[2]}
	for i := range want {
		want[i].State, want[i].Reason, want[i].DueAt, want[i].Changes = domain.DeliveryFailed, domain.FailExpired, time.Time{}, 1
	}
	if diff := gocmp.Diff(want, got, sortDeliveries); diff != "" {
		t.Errorf("ExpireDeliveries(2) (-want +got):\n%s", diff)
	}
	if got := expire(10); len(got) != 2 {
		t.Errorf("ExpireDeliveries(10) expired %v, want the 2 old ones left", got)
	}
	for _, d := range old {
		if got := h.delivery(t, d); got.State != domain.DeliveryFailed || got.Reason != domain.FailExpired || !got.DueAt.IsZero() {
			t.Errorf("old delivery = %+v, want failed as expired", got)
		}
	}
	if got := h.delivery(t, sending); got.State != domain.DeliverySending {
		t.Errorf("a sending delivery is %s, want it never to expire", got.State)
	}
	if got := h.delivery(t, young); got.State != domain.DeliveryPending {
		t.Errorf("a delivery received at the cut-off is %s, want pending", got.State)
	}
}

// sortDeliveries compares lists of deliveries in any order, by call.
var sortDeliveries = gocmp.Transformer("sort", func(in []domain.Delivery) []domain.Delivery {
	return slices.SortedFunc(slices.Values(in), func(a, b domain.Delivery) int { return strings.Compare(string(a.Call), string(b.Call)) })
})
