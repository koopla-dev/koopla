package core

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The bounds of Activity (ADR-0015 §7).
const (
	// ActivityInterval is how often cmd runs Activity.
	ActivityInterval = 250 * time.Millisecond
	// activityBatch is the most changed events one send reads: the most
	// rows an activity message carries.
	activityBatch = 200
	// activityBacklog is the most changed events Activity holds. Past it,
	// far beyond 50 events a second, it drops them all for a gap.
	activityBacklog = 10_000
)

// Activity sends the rows of changed events to the Feed (ADR-0015 §7).
// Events and the Dispatcher report each event they change after its commit,
// and Activity reads the rows of up to 200 of them, the oldest change first,
// in one View every interval. One read serves every subscriber, and an event
// that changes several times between two sends is read and sent once.
type Activity struct {
	store Store
	feed  *Feed
	log   *slog.Logger

	mu sync.Mutex
	// changed holds the events changed since they were last sent, oldest
	// change first, and queued the same events as a set.
	changed []domain.EventID
	queued  map[domain.EventID]struct{}
}

// NewActivity returns an Activity that reads store and sends to feed. log
// gets a line for each read that fails.
func NewActivity(store Store, feed *Feed, log *slog.Logger) *Activity {
	return &Activity{store: store, feed: feed, log: log, queued: map[domain.EventID]struct{}{}}
}

// Changed marks an event as changed after a commit. It never blocks.
func (a *Activity) Changed(id domain.EventID) {
	a.mu.Lock()
	if _, ok := a.queued[id]; ok {
		a.mu.Unlock()
		return
	}
	a.queued[id] = struct{}{}
	a.changed = append(a.changed, id)
	overflow := len(a.changed) > activityBacklog
	if overflow {
		a.changed = nil
		clear(a.queued)
	}
	a.mu.Unlock()
	if overflow {
		a.feed.PublishGap()
	}
}

// Run sends the rows of changed events every interval until ctx ends.
func (a *Activity) Run(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.Send(ctx)
		}
	}
}

// Send reads the rows of up to 200 changed events, the oldest change first,
// and hands them to the feed. The rest wait for the next send. Events that
// retention deleted are left out. While the feed has no subscriber, it
// drops the changed events and reads nothing. A read that fails drops its
// events and sends a gap, so clients refetch.
func (a *Activity) Send(ctx context.Context) {
	if !a.feed.Watched() {
		a.mu.Lock()
		a.changed = nil
		clear(a.queued)
		a.mu.Unlock()
		return
	}
	ids := a.take()
	if len(ids) == 0 {
		return
	}
	var rows []domain.EventSummary
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		rows, err = tx.EventsByID(ctx, ids)
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			a.log.Error("the events feed could not read changed events", "events", len(ids), "error", err)
		}
		a.feed.PublishGap()
		return
	}
	a.feed.PublishActivity(rows)
}

// take removes and returns up to activityBatch changed events, the oldest
// change first.
func (a *Activity) take() []domain.EventID {
	a.mu.Lock()
	defer a.mu.Unlock()
	n := min(len(a.changed), activityBatch)
	ids := a.changed[:n:n]
	a.changed = a.changed[n:]
	for _, id := range ids {
		delete(a.queued, id)
	}
	return ids
}
