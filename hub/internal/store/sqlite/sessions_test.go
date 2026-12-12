package sqlite_test

import (
	"slices"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// putApp adds an app with a manifest, as the publish step stores it.
func (h *deliveriesHub) putApp(t *testing.T, app domain.App) {
	t.Helper()
	ctx := t.Context()
	err := h.store.Update(ctx, func(tx core.Tx) error {
		m := record(t, string(app.ID), "1.0.0", t0)
		app.Current = m.Version
		if err := tx.AddManifest(ctx, m); err != nil {
			return err
		}
		return tx.PutApp(ctx, app)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestSessionHold: a websocket app with no session gets nothing, not even a
// probe; one with a session is held only as ADR-0013 says (ADR-0031 §4).
func TestSessionHold(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	h.putApp(t, domain.App{ID: "closed", Kind: domain.TransportWebSocket, LastSeen: t0.Add(time.Minute)})
	h.putApp(t, domain.App{ID: "open", Kind: domain.TransportWebSocket, LastSeen: t0, ConnectedAt: t0})
	h.putApp(t, domain.App{
		ID: "missed", Kind: domain.TransportWebSocket, LastSeen: t0, ConnectedAt: t0, UnreachedAt: t0.Add(time.Second),
	})

	closedFirst := h.pending(t, "closed", 0, t0)
	closedRetry := h.pending(t, "closed", 1, t0)
	openFirst := h.pending(t, "open", 0, t0)
	openRetry := h.pending(t, "open", 1, t0)
	missedRetry := h.pending(t, "missed", 1, t0)
	missedProbe := h.pending(t, "missed", 0, t0)

	got := h.due(t, t0.Add(time.Hour), 100)
	for _, d := range []domain.Delivery{closedFirst, closedRetry, missedRetry} {
		if slices.Contains(got, d.Call) {
			t.Errorf("DueDeliveries returned %s of %s at attempt %d: held", d.Call, d.App, d.Attempts)
		}
	}
	for _, d := range []domain.Delivery{openFirst, openRetry, missedProbe} {
		if !slices.Contains(got, d.Call) {
			t.Errorf("DueDeliveries left out %s of %s at attempt %d: %v", d.Call, d.App, d.Attempts, got)
		}
	}

	// The claim keeps the session hold, for a first attempt too.
	h.claim(t, closedFirst.Call, 1, false)
	h.claim(t, closedRetry.Call, 2, false)
	h.claim(t, openFirst.Call, 1, true)
	h.claim(t, openRetry.Call, 2, true)
	h.claim(t, missedRetry.Call, 2, false)
	h.claim(t, missedProbe.Call, 1, true)

	// Contact alone releases nothing: only a session does.
	ctx := t.Context()
	setApp := func(f func(*domain.App)) {
		t.Helper()
		err := h.store.Update(ctx, func(tx core.Tx) error {
			a, err := tx.App(ctx, "closed")
			if err != nil {
				return err
			}
			f(&a)
			return tx.PutApp(ctx, a)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	setApp(func(a *domain.App) { a.LastSeen = t0.Add(time.Hour) })
	if got := h.due(t, t0.Add(time.Hour), 100); slices.Contains(got, closedFirst.Call) {
		t.Errorf("contact released the session hold: %v", got)
	}
	setApp(func(a *domain.App) { a.ConnectedAt = t0.Add(time.Hour) })
	got = h.due(t, t0.Add(time.Hour), 100)
	if !slices.Contains(got, closedFirst.Call) || !slices.Contains(got, closedRetry.Call) {
		t.Errorf("a session didn't release the held deliveries: %v", got)
	}
	h.claim(t, closedRetry.Call, 2, true)
}

func TestClearSessions(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	h.putApp(t, domain.App{ID: "desk", Kind: domain.TransportWebSocket, LastSeen: t0, ConnectedAt: t0})
	ctx := t.Context()

	if err := h.store.Update(ctx, func(tx core.Tx) error { return tx.ClearSessions(ctx) }); err != nil {
		t.Fatalf("ClearSessions: %v", err)
	}
	err := h.store.View(ctx, func(tx core.ReadTx) error {
		apps, err := tx.Apps(ctx)
		for _, a := range apps {
			if !a.ConnectedAt.IsZero() {
				t.Errorf("%s: ConnectedAt = %s after ClearSessions, want zero", a.ID, a.ConnectedAt)
			}
			if a.ID == "desk" && (a.Kind != domain.TransportWebSocket || !a.LastSeen.Equal(t0)) {
				t.Errorf("ClearSessions changed more than connected_at: %+v", a)
			}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
