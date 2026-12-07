package core_test

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// flakyStore is a real store whose reads fail while fail is set.
type flakyStore struct {
	core.Store
	fail atomic.Bool
}

var errDiskGone = errors.New("disk gone")

func (s *flakyStore) View(ctx context.Context, fn func(core.ReadTx) error) error {
	if s.fail.Load() {
		return errDiskGone
	}
	return s.Store.View(ctx, fn)
}

type monitorEnv struct {
	reg     *core.Registry
	monitor *core.Monitor
	store   *flakyStore
	clock   *clock
	sub     *core.Subscription
	logs    *bytes.Buffer
}

func newMonitor(t *testing.T) monitorEnv {
	t.Helper()
	db, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	store := &flakyStore{Store: db}
	c := &clock{now: t0}
	feed := core.NewFeed()
	var logs bytes.Buffer
	return monitorEnv{
		reg:     core.NewRegistry(store, feed, c.Now, &counterRandom{}, core.Hooks{}),
		monitor: core.NewMonitor(store, feed, c.Now, slog.New(slog.NewTextHandler(&logs, nil))),
		store:   store,
		clock:   c,
		sub:     feed.Subscribe(t.Context()),
		logs:    &logs,
	}
}

// check runs one check and returns what it published.
func (e monitorEnv) check(t *testing.T) []core.Topic {
	t.Helper()
	e.sub.Take() // drop what came before
	e.monitor.Check(t.Context())
	if got := e.sub.Take(); len(got) > 0 {
		return got
	}
	return nil
}

func TestMonitorPublishesPresenceFlips(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)
	mustPublish(t, env.reg, manifest("1.2.0", "create_invoice"))

	if got := env.check(t); got != nil {
		t.Errorf("the first check published %v; it only learns presence", got)
	}
	env.clock.Advance(domain.PresenceTimeout - time.Millisecond)
	if got := env.check(t); got != nil {
		t.Errorf("a check while the app is still online published %v", got)
	}
	env.clock.Advance(time.Millisecond)
	if diff := cmp.Diff([]core.Topic{core.TopicApps}, env.check(t)); diff != "" {
		t.Errorf("the check at the timeout (-want +got):\n%s", diff)
	}
	if got := env.check(t); got != nil {
		t.Errorf("a second check while offline published %v", got)
	}
	if err := env.reg.Heartbeat(t.Context(), operator, "invoicer"); err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]core.Topic{core.TopicApps}, env.check(t)); diff != "" {
		t.Errorf("the check after a heartbeat (-want +got):\n%s", diff)
	}
}

// TestMonitorPublishesTrafficForAnHourAndAMinute checks that every check
// publishes TopicTraffic, and TopicEventStats with it, while the newest call
// started less than 61 minutes ago, and none on an empty log or after that
// (ADR-0012 §2, ADR-0015 §6).
func TestMonitorPublishesTrafficForAnHourAndAMinute(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)

	if got := env.check(t); got != nil {
		t.Errorf("a check on an empty log published %v", got)
	}
	called := env.clock.Now()
	err := env.store.Update(t.Context(), func(tx core.Tx) error {
		return tx.AddCallRecord(t.Context(), domain.CallRecord{
			ID: "call_1", Attempt: 1, App: "nope", Action: "a", StartedAt: called,
			Outcome: domain.CallRefused, Reason: domain.RefusedAppNotFound, Params: []byte(`{}`),
		})
	})
	if err != nil {
		t.Fatal(err)
	}

	traffic := []core.Topic{core.TopicEventStats, core.TopicTraffic}
	for _, after := range []time.Duration{0, 5 * time.Second, time.Hour, 61*time.Minute - time.Millisecond} {
		env.clock.Set(called.Add(after))
		if diff := cmp.Diff(traffic, env.check(t)); diff != "" {
			t.Errorf("the check %s after the call (-want +got):\n%s", after, diff)
		}
	}
	for _, after := range []time.Duration{61 * time.Minute, 2 * time.Hour} {
		env.clock.Set(called.Add(after))
		if got := env.check(t); got != nil {
			t.Errorf("the check %s after the call published %v, want nothing: the hour has rolled out", after, got)
		}
	}

	env.store.fail.Store(true)
	env.clock.Set(called)
	if got := env.check(t); slices.Contains(got, core.TopicTraffic) {
		t.Errorf("a check that can't read the store published %v", got)
	}
}

// TestMonitorPublishesEventStatsForAnHourAndAMinute checks that an event
// with no call keeps TopicEventStats coming, without TopicTraffic, while it
// is less than 61 minutes old (ADR-0015 §6).
func TestMonitorPublishesEventStatsForAnHourAndAMinute(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)
	mustPublish(t, env.reg, manifest("1.2.0", "create_invoice"))
	env.check(t)

	received := env.clock.Now()
	err := env.store.Update(t.Context(), func(tx core.Tx) error {
		app, err := tx.App(t.Context(), "invoicer")
		if err != nil {
			return err
		}
		return tx.AddEvent(t.Context(), domain.EventRecord{
			ID: "evt_01M95W1M3YKGZ538QGFD6HHSN1", App: "invoicer", Event: "invoice.paid", Version: app.Current,
			ReceivedAt: received, Payload: []byte(`{}`),
		}, nil)
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, after := range []time.Duration{0, 61*time.Minute - time.Millisecond} {
		env.clock.Set(received.Add(after))
		// The app went offline meanwhile, which the check also publishes.
		got := slices.DeleteFunc(env.check(t), func(topic core.Topic) bool { return topic == core.TopicApps })
		if diff := cmp.Diff([]core.Topic{core.TopicEventStats}, got); diff != "" {
			t.Errorf("the check %s after the event (-want +got):\n%s", after, diff)
		}
	}
	env.clock.Set(received.Add(61 * time.Minute))
	if got := env.check(t); slices.Contains(got, core.TopicEventStats) {
		t.Errorf("the check 61m after the event published %v, want no event-stats", got)
	}
}

func TestMonitorHealth(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)

	ok := core.Health{Checks: []core.CheckResult{{Name: "store"}}}
	if got := env.check(t); got != nil {
		t.Errorf("a healthy first check published %v", got)
	}
	if diff := cmp.Diff(ok, health(t, env.monitor)); diff != "" {
		t.Errorf("healthy (-want +got):\n%s", diff)
	}

	env.store.fail.Store(true)
	failedAt := env.clock.Now()
	if diff := cmp.Diff([]core.Topic{core.TopicHub}, env.check(t)); diff != "" {
		t.Errorf("the first failing check (-want +got):\n%s", diff)
	}
	degraded := core.Health{Checks: []core.CheckResult{{
		Name: "store", Failing: true, Detail: "The database can't be read.", Since: failedAt,
	}}}
	if diff := cmp.Diff(degraded, health(t, env.monitor)); diff != "" {
		t.Errorf("degraded (-want +got):\n%s", diff)
	}
	if !health(t, env.monitor).Degraded() {
		t.Error("Degraded() = false with a failing check")
	}
	if !strings.Contains(env.logs.String(), "disk gone") {
		t.Errorf("the store's error is not logged: %q", env.logs.String())
	}

	env.clock.Advance(5 * time.Second)
	if got := env.check(t); got != nil {
		t.Errorf("a second failing check published %v", got)
	}
	if diff := cmp.Diff(degraded, health(t, env.monitor)); diff != "" {
		t.Errorf("still degraded; since must stay at the first failure (-want +got):\n%s", diff)
	}

	env.store.fail.Store(false)
	if diff := cmp.Diff([]core.Topic{core.TopicHub}, env.check(t)); diff != "" {
		t.Errorf("the recovering check (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff(ok, health(t, env.monitor)); diff != "" {
		t.Errorf("recovered (-want +got):\n%s", diff)
	}
}

func TestMonitorStoreTimeout(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	m := core.NewMonitor(blockingStore{}, feed, func() time.Time { return t0 }, slog.New(slog.DiscardHandler))
	m.SetTimeout(10 * time.Millisecond)

	m.Check(t.Context())
	if !health(t, m).Degraded() {
		t.Errorf("a store that never answers is healthy: %+v", health(t, m))
	}
}

func TestMonitorRunStopsWithItsContext(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		env.monitor.Run(ctx, time.Millisecond)
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Run did not return after its context ended")
	}
}

// blockingStore never answers until the context ends.
type blockingStore struct{ core.Store }

func (blockingStore) View(ctx context.Context, _ func(core.ReadTx) error) error {
	<-ctx.Done()
	return ctx.Err()
}

// health is the monitor's health as the operator reads it.
func health(t *testing.T, m *core.Monitor) core.Health {
	t.Helper()
	h, err := m.Health(operator)
	if err != nil {
		t.Fatalf("Health: %v", err)
	}
	return h
}

func TestHealthIsForTheOperator(t *testing.T) {
	t.Parallel()
	env := newMonitor(t)
	app := domain.Principal{Kind: domain.PrincipalApp, App: "invoicer", Token: "tok_0000000000000001"}
	for _, who := range []domain.Principal{app, {}} {
		var forbidden *domain.ForbiddenError
		if _, err := env.monitor.Health(who); !errors.As(err, &forbidden) {
			t.Errorf("Health by %+v: error = %v, want a ForbiddenError", who, err)
		}
	}
}
