package core

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Health is the latest result of the hub's health checks.
type Health struct {
	Checks []CheckResult
}

// Degraded reports whether any check fails.
func (h Health) Degraded() bool {
	return slices.ContainsFunc(h.Checks, func(c CheckResult) bool { return c.Failing })
}

// CheckResult is the result of one health check. A failing check has a
// Detail for people and the Since time of its first failure in this run of
// failures. The error itself goes to the hub's log, not to clients.
type CheckResult struct {
	Name    string
	Failing bool
	Detail  string
	Since   time.Time
}

const (
	checkStore       = "store"
	storeFailing     = "The database can't be read."
	defaultCheckTime = 2 * time.Second
	// trafficTail is how long after the newest call the monitor keeps
	// publishing TopicTraffic: the hour of the series, and one more minute
	// so a check sees the hour's last bucket roll out (ADR-0012 §2).
	trafficTail = domain.TrafficHistory + time.Minute
)

// Monitor checks the hub's health and notices when apps go online or offline
// (ADR-0008 §4). Each check is one read-only transaction that lists the apps
// and reads when the newest call started and the newest event arrived:
//
//   - the store check fails if that read errors or times out
//   - when any app's presence differs from the previous check, it publishes
//     TopicApps
//   - while the newest call started less than an hour and a minute ago, it
//     publishes TopicTraffic, so windows that empty are seen too
//     (ADR-0012 §2)
//   - while the newest call or the newest event is that recent, it
//     publishes TopicEventStats (ADR-0015 §6). An idle hub publishes
//     nothing.
//
// It publishes TopicHub when the health changes. Presence is still computed
// when it is read (ADR-0005 §2); the monitor only notices when it changes.
type Monitor struct {
	store   Store
	feed    *Feed
	now     func() time.Time
	log     *slog.Logger
	timeout time.Duration

	mu     sync.Mutex
	health Health
	// online is each app's presence at the last check that read the store.
	online map[domain.AppID]bool
}

// NewMonitor returns a monitor whose health is empty until its first Check.
func NewMonitor(store Store, feed *Feed, now func() time.Time, log *slog.Logger) *Monitor {
	return &Monitor{store: store, feed: feed, now: now, log: log, timeout: defaultCheckTime}
}

// SetTimeout changes how long the store read may take before the store check
// fails. The default is 2 seconds. Call it before Check or Run.
func (m *Monitor) SetTimeout(d time.Duration) { m.timeout = d }

// Health returns the result of the latest check. Only the operator reads
// it; anyone else gets a *domain.ForbiddenError.
func (m *Monitor) Health(who domain.Principal) (Health, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return Health{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return Health{Checks: slices.Clone(m.health.Checks)}, nil
}

// Run checks every interval until ctx ends. Call Check once before it, so
// the health is known from the start.
func (m *Monitor) Run(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.Check(ctx)
		}
	}
}

// Check runs every check once and publishes what changed.
func (m *Monitor) Check(ctx context.Context) {
	now := m.now()
	read, err := m.read(ctx, now)

	m.mu.Lock()
	defer m.mu.Unlock()

	previous := m.storeCheck()
	store := m.storeResult(previous, err, now)
	m.health = Health{Checks: []CheckResult{store}}
	if store.Failing != previous.Failing {
		m.feed.Publish(TopicHub)
	}

	if err != nil {
		return // presence is unknown: keep the last one
	}
	if m.online != nil && presenceFlipped(m.online, read.online) {
		m.feed.Publish(TopicApps)
	}
	m.online = read.online
	calls := read.called && now.Sub(read.latestCall) < trafficTail
	if calls {
		m.feed.Publish(TopicTraffic)
	}
	if calls || read.evented && now.Sub(read.latestEvent) < trafficTail {
		m.feed.Publish(TopicEventStats)
	}
}

// checkRead is what one check reads from the store.
type checkRead struct {
	// online is each app's presence.
	online map[domain.AppID]bool
	// latestCall is when the newest call started, if called.
	latestCall time.Time
	called     bool
	// latestEvent is when the newest event was received, if evented.
	latestEvent time.Time
	evented     bool
}

func (m *Monitor) read(ctx context.Context, now time.Time) (checkRead, error) {
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	var out checkRead
	err := m.store.View(ctx, func(tx ReadTx) error {
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		out.online = make(map[domain.AppID]bool, len(apps))
		for _, app := range apps {
			out.online[app.ID] = app.Online(now)
		}
		if out.latestCall, out.called, err = tx.LatestCallAt(ctx); err != nil {
			return err
		}
		out.latestEvent, out.evented, err = tx.LatestEventAt(ctx)
		return err
	})
	return out, err
}

// storeCheck is the store check's last result; before the first check, a
// passing one. m.mu is held.
func (m *Monitor) storeCheck() CheckResult {
	if len(m.health.Checks) == 0 {
		return CheckResult{Name: checkStore}
	}
	return m.health.Checks[0]
}

// storeResult is the store check's result for a read that returned err. It
// logs the start and the end of a run of failures. m.mu is held.
func (m *Monitor) storeResult(previous CheckResult, err error, now time.Time) CheckResult {
	if err == nil {
		if previous.Failing {
			m.log.Info("health check passes again", "check", checkStore)
		}
		return CheckResult{Name: checkStore}
	}
	if previous.Failing {
		return previous
	}
	m.log.Error("health check failed", "check", checkStore, "error", err)
	return CheckResult{Name: checkStore, Failing: true, Detail: storeFailing, Since: now}
}

// presenceFlipped reports whether an app in both sets changed presence. Apps
// that appear are published by the Registry when they publish.
func presenceFlipped(before, after map[domain.AppID]bool) bool {
	for id, was := range before {
		if is, ok := after[id]; ok && is != was {
			return true
		}
	}
	return false
}
