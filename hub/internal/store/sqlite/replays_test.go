package sqlite_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// seededReplay is the replay newFeedHub stores, an hour after t0.
var seededReplay = domain.ReplayRecord{
	ID: "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S", At: t0.Add(time.Hour), Actor: domain.AuditByOperator, Token: "tok_operator",
	Against: domain.AgainstOriginal, Select: domain.ReplaySelection{App: "invoicer"}, Count: 3,
}

func addReplay(t *testing.T, store *sqlite.Store, r domain.ReplayRecord) {
	t.Helper()
	if err := store.Update(t.Context(), func(tx core.Tx) error { return tx.AddReplay(t.Context(), r) }); err != nil {
		t.Fatalf("AddReplay: %v", err)
	}
}

// replay moves d, read at changes, as replay r against original would.
func replay(t *testing.T, store *sqlite.Store, d domain.Delivery, changes int, r domain.ReplayRecord) bool {
	t.Helper()
	dr := r.DeliveryReplay()
	next := d
	next.State, next.DueAt, next.Reason, next.Base, next.Replay = domain.DeliveryPending, r.At, "", d.Attempts, &dr
	var moved bool
	err := store.Update(t.Context(), func(tx core.Tx) error {
		var err error
		moved, err = tx.ReplayDelivery(t.Context(), d.Call, changes, next)
		return err
	})
	if err != nil {
		t.Fatalf("ReplayDelivery: %v", err)
	}
	return moved
}

func (h *feedHub) deliveries(t *testing.T, id domain.EventID) ([]domain.Delivery, domain.EventSummary) {
	t.Helper()
	var (
		ds   []domain.Delivery
		rows []domain.EventSummary
	)
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		if _, ds, err = tx.Event(t.Context(), id); err != nil {
			return err
		}
		rows, err = tx.EventsByID(t.Context(), []domain.EventID{id})
		return err
	})
	if err != nil || len(rows) != 1 {
		t.Fatalf("read %s: %v, %d rows", id, err, len(rows))
	}
	return ds, rows[0]
}

func TestReplayDelivery(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	r := seededReplay
	r.ID, r.At = "rpl_01KC2D5A7B9C1D3E5F7G9H1J3K", t0.Add(2*time.Hour)
	addReplay(t, h.store, r)

	failedD := del("invoice-on-order", domain.DeliveryFailed, 3)
	failedD.Changes = 5
	id := h.event(t, "shop", "order.paid", false, failedD, del("notify", domain.DeliveryPending, 0))
	ds, _ := h.deliveries(t, id)
	d, pending := ds[0], ds[1]

	if replay(t, h.store, d, 4, r) {
		t.Error("ReplayDelivery at the wrong changes moved it")
	}
	if replay(t, h.store, pending, 0, r) {
		t.Error("ReplayDelivery moved a pending delivery")
	}
	if !replay(t, h.store, d, 5, r) {
		t.Fatal("ReplayDelivery of a failed delivery at its changes didn't move it")
	}
	if replay(t, h.store, d, 6, r) {
		t.Error("ReplayDelivery moved a delivery that is pending now")
	}

	ds, row := h.deliveries(t, id)
	dr := r.DeliveryReplay()
	want := d
	want.State, want.DueAt, want.Reason, want.Base, want.Replay, want.Changes = domain.DeliveryPending, r.At, "", 3, &dr, 6
	if diff := gocmp.Diff(want, ds[0]); diff != "" {
		t.Errorf("the replayed delivery (-want +got):\n%s", diff)
	}
	if got := row.Deliveries[0]; got.Base != 3 || got.Replay == nil || *got.Replay != dr {
		t.Errorf("its row = base %d, replay %+v; want base 3 and %+v", got.Base, got.Replay, dr)
	}
	if row.Status() != domain.EventPending {
		t.Errorf("its event is %s, want pending: a replay starts a run", row.Status())
	}
	if ds[1].Replay != nil || row.Deliveries[1].Replay != nil {
		t.Error("the other delivery names the replay")
	}
}

// TestReplayRunsAsProbe: an unreachable app's held retries stay held, and
// a replayed delivery is the first attempt of a run, so it goes out as the
// app's one probe (ADR-0021 §2).
func TestReplayRunsAsProbe(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	addReplay(t, h.store, seededReplay)

	held := h.pending(t, "down", 1, t0)
	failedD := h.add(t, t0, domain.Delivery{App: "down", State: domain.DeliveryFailed, Attempts: 5, Reason: domain.FailAttemptsExhausted})
	if !replay(t, h.store, failedD, 0, seededReplay) {
		t.Fatal("ReplayDelivery didn't move it")
	}
	now := seededReplay.At
	if diff := gocmp.Diff([]domain.CallID{failedD.Call}, h.due(t, now, 10)); diff != "" {
		t.Errorf("due while down (-want +got):\n%s", diff)
	}
	h.claim(t, held.Call, 2, false)
	h.claim(t, failedD.Call, 6, true)
	if got := h.due(t, now, 10); len(got) != 0 {
		t.Errorf("due with the probe in flight = %v, want none", got)
	}
}

// TestReplayIntoAPausedRule: a replayed delivery whose rule is paused is
// stored paused, as every write that would make it pending (ADR-0022 §6),
// and its replay counts it as waiting.
func TestReplayIntoAPausedRule(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	addReplay(t, h.store, seededReplay)
	failedD := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryFailed, Attempts: 5, Reason: domain.FailAttemptsExhausted})
	h.pauseA(t)

	if !replay(t, h.store, failedD, 0, seededReplay) {
		t.Fatal("ReplayDelivery didn't move it")
	}
	got := h.delivery(t, failedD)
	if got.State != domain.DeliveryPaused || !got.DueAt.IsZero() || got.Base != 5 || got.Replay == nil {
		t.Errorf("the replayed delivery = %+v, want paused with no due time, base 5 and the replay", got)
	}
	if due := h.due(t, seededReplay.At.Add(time.Hour), 10); len(due) != 0 {
		t.Errorf("due while its rule is paused = %v, want none", due)
	}
	var progress domain.ReplayProgress
	if err := h.store.View(ctx, func(tx core.ReadTx) error {
		var err error
		progress, _, err = tx.ReplayProgress(ctx, seededReplay.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if want := (domain.ReplayProgress{Pending: 1, Untracked: 2}); progress != want {
		t.Errorf("its progress = %+v, want %+v: a paused call is waiting", progress, want)
	}
}

func TestExpiryAndRetentionCountFromTheReplay(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	ctx := t.Context()
	addReplay(t, h.store, seededReplay)

	// Both events arrived at t0; one delivery was replayed an hour later.
	plain := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryFailed, Attempts: 1, Reason: domain.FailNotRetryable})
	replayedD := h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryFailed, Attempts: 1, Reason: domain.FailNotRetryable})
	if !replay(t, h.store, replayedD, 0, seededReplay) {
		t.Fatal("ReplayDelivery didn't move it")
	}
	// A cut-off between the events and the replay expires nothing: the
	// replayed delivery counts from its replay.
	cutoff := t0.Add(30 * time.Minute)
	var expired []domain.Delivery
	if err := h.store.Update(ctx, func(tx core.Tx) error {
		var err error
		expired, err = tx.ExpireDeliveries(ctx, cutoff, 10)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(expired) != 0 {
		t.Errorf("ExpireDeliveries before the replay's cut-off expired %v", expired)
	}
	if err := h.store.Update(ctx, func(tx core.Tx) error {
		var err error
		expired, err = tx.ExpireDeliveries(ctx, seededReplay.At.Add(time.Millisecond), 10)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(expired) != 1 || expired[0].Call != replayedD.Call || expired[0].Replay == nil || expired[0].Base != 1 {
		t.Errorf("ExpireDeliveries after the replay's cut-off = %+v, want the replayed one, as it is now", expired)
	}

	// Retention: the plain event goes, the replayed one stays until 7 days
	// after its replay.
	if err := h.store.Update(ctx, func(tx core.Tx) error { return tx.DeleteEvents(ctx, cutoff, 10) }); err != nil {
		t.Fatal(err)
	}
	gone := func(d domain.Delivery) bool {
		err := h.store.View(ctx, func(tx core.ReadTx) error { _, _, err := tx.Event(ctx, d.Event); return err })
		var nf *domain.EventNotFoundError
		return errors.As(err, &nf)
	}
	if !gone(plain) || gone(replayedD) {
		t.Errorf("after retention at the cut-off: plain gone %t, replayed gone %t; want true, false", gone(plain), gone(replayedD))
	}
	if err := h.store.Update(ctx, func(tx core.Tx) error {
		return tx.DeleteEvents(ctx, seededReplay.At.Add(time.Millisecond), 10)
	}); err != nil {
		t.Fatal(err)
	}
	if !gone(replayedD) {
		t.Error("the replayed event outlived its replay's cut-off")
	}
}

func TestReplayProgress(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	ctx := t.Context()
	r := seededReplay
	r.ID, r.Count = "rpl_01KC2D5A7B9C1D3E5F7G9H1J3K", 5
	addReplay(t, h.store, r)
	again := r
	again.ID, again.At = "rpl_01KC2D6B8C0D2E4F6G8H0J2K4M", r.At.Add(time.Minute)
	addReplay(t, h.store, again)

	var calls []domain.Delivery
	for range 5 {
		id := h.event(t, "shop", "order.paid", false, del("invoice-on-order", domain.DeliveryFailed, 1))
		ds, _ := h.deliveries(t, id)
		if !replay(t, h.store, ds[0], 0, r) {
			t.Fatal("ReplayDelivery didn't move it")
		}
		calls = append(calls, ds[0])
	}
	// 0 is still pending. 1 is sending. 2 is delivered. 3 failed again,
	// with an attempt. 4 failed again, then was replayed again.
	err := h.store.Update(ctx, func(tx core.Tx) error {
		if ok, err := tx.ClaimDelivery(ctx, calls[1].Call, 2, nil); !ok || err != nil {
			return errors.Join(err, errors.New("claim 1"))
		}
		for i, next := range map[int]domain.Delivery{
			2: {State: domain.DeliveryDelivered, Attempts: 2},
			3: {State: domain.DeliveryFailed, Attempts: 2, Reason: domain.FailNotRetryable},
			4: {State: domain.DeliveryFailed, Attempts: 2, Reason: domain.FailAttemptsExhausted},
		} {
			if ok, err := tx.ClaimDelivery(ctx, calls[i].Call, 2, nil); !ok || err != nil {
				return errors.Join(err, errors.New("claim"))
			}
			if ok, err := tx.SetDelivery(ctx, calls[i].Call, 2, next); !ok || err != nil {
				return errors.Join(err, errors.New("set"))
			}
		}
		return tx.AddCallRecord(ctx, domain.CallRecord{
			ID: calls[3].Call, Attempt: 2, App: "invoicer", Action: "create_invoice", Rule: "invoice-on-order",
			Event: string(calls[3].Event), StartedAt: r.At, Duration: 38 * time.Millisecond,
			Outcome: domain.CallAppError, ErrorCode: -32001, Params: []byte(`{}`),
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	ds, _ := h.deliveries(t, calls[4].Event)
	if !replay(t, h.store, ds[0], ds[0].Changes, again) {
		t.Fatal("the second ReplayDelivery didn't move it")
	}

	var (
		p        domain.ReplayProgress
		failures []domain.ReplayFailure
		rec      domain.ReplayRecord
	)
	if err := h.store.View(ctx, func(tx core.ReadTx) error {
		var err error
		if rec, err = tx.Replay(ctx, r.ID); err != nil {
			return err
		}
		p, failures, err = tx.ReplayProgress(ctx, r.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff(r, rec); diff != "" {
		t.Errorf("Replay (-want +got):\n%s", diff)
	}
	if want := (domain.ReplayProgress{Pending: 1, Sending: 1, Delivered: 1, Failed: 1, Untracked: 1}); p != want {
		t.Errorf("ReplayProgress = %+v, want %+v", p, want)
	}
	if len(failures) != 1 || failures[0].Call != calls[3].Call || failures[0].Action != "create_invoice" ||
		failures[0].App != "invoicer" || failures[0].Reason != domain.FailNotRetryable ||
		failures[0].Last == nil || failures[0].Last.ErrorCode != -32001 {
		t.Errorf("failures = %+v, want call 3 with its app error", failures)
	}

	err = h.store.View(ctx, func(tx core.ReadTx) error {
		_, _, err := tx.ReplayProgress(ctx, "rpl_01KC2D7C9D1E3F5G7H9J1K3M5N")
		return err
	})
	var nf *domain.ReplayNotFoundError
	if !errors.As(err, &nf) {
		t.Errorf("ReplayProgress of an unknown replay = %v, want a *ReplayNotFoundError", err)
	}
}

// TestMigrateFrom0012: a delivery made before replays has base 0 and no
// replay, and can be replayed.
func TestMigrateFrom0012(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")
	if err := sqlite.MigrateForTest(ctx, path, 12); err != nil {
		t.Fatal(err)
	}
	const id = "evt_01M95W1M3YKGZ538QGFD6HHSN1"
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_operator', '')`,
		`INSERT INTO rules VALUES (1, 'r', 'rules/r.yaml', 'sha256:00', '{"rule":"r","on":"shop.order.paid","call":"shop.refund"}')`,
		`INSERT INTO events VALUES ('` + id + `', 'shop', 'order.paid', '1.0.0', 1000, '{}', NULL, 1)`,
		`INSERT INTO deliveries (event, rule, rule_set, call, app, params, state, attempts, reason, changes)
		 VALUES ('` + id + `', 'r', 1, 'call_0000000000000001', 'shop', '{}', 'failed', 5, 'attempts_exhausted', 7)`,
	} {
		if err := sqlite.ExecSQLForTest(ctx, path, stmt); err != nil {
			t.Fatal(err)
		}
	}
	store := open(t, path)
	var ds []domain.Delivery
	if err := store.View(ctx, func(tx core.ReadTx) error {
		var err error
		_, ds, err = tx.Event(ctx, id)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(ds) != 1 || ds[0].Base != 0 || ds[0].Replay != nil || ds[0].Run() != 5 {
		t.Fatalf("the delivery after the upgrade = %+v, want base 0 and no replay", ds)
	}
	addReplay(t, store, seededReplay)
	if !replay(t, store, ds[0], 7, seededReplay) {
		t.Error("ReplayDelivery of the upgraded delivery didn't move it")
	}
}
