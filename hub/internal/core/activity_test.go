package core_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// row is an event's row whose one delivery has changed n times.
func row(id domain.EventID, n int) domain.EventSummary {
	return domain.EventSummary{ID: id, Deliveries: []domain.DeliverySummary{{Delivery: domain.Delivery{Event: id, Changes: n}}}}
}

func eventID(i int) domain.EventID {
	return domain.EventID(fmt.Sprintf("evt_01M95W1M3YKGZ538QG%08d", i))
}

func ids(rows []domain.EventSummary) []domain.EventID {
	out := make([]domain.EventID, len(rows))
	for i, r := range rows {
		out[i] = r.ID
	}
	return out
}

// rowStore answers EventsByID with a row of one change for each id, and
// records each read.
type rowStore struct {
	core.Store
	fail error

	mu    sync.Mutex
	reads [][]domain.EventID
}

type rowTx struct {
	core.ReadTx
	s *rowStore
}

func (s *rowStore) View(_ context.Context, fn func(core.ReadTx) error) error {
	return fn(rowTx{s: s})
}

func (tx rowTx) EventsByID(_ context.Context, ids []domain.EventID) ([]domain.EventSummary, error) {
	tx.s.mu.Lock()
	defer tx.s.mu.Unlock()
	tx.s.reads = append(tx.s.reads, ids)
	if tx.s.fail != nil {
		return nil, tx.s.fail
	}
	out := make([]domain.EventSummary, len(ids))
	for i, id := range ids {
		out[i] = row(id, 1)
	}
	return out, nil
}

func (s *rowStore) taken() [][]domain.EventID {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reads
}

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func TestActivityReadsEachChangedEventOnce(t *testing.T) {
	t.Parallel()
	store, feed := &rowStore{}, core.NewFeed()
	sub := feed.Subscribe(t.Context())
	a := core.NewActivity(store, feed, quiet())

	a.Changed(eventID(1))
	a.Changed(eventID(2))
	a.Changed(eventID(1))
	a.Send(t.Context())

	want := []domain.EventID{eventID(1), eventID(2)}
	if diff := cmp.Diff([][]domain.EventID{want}, store.taken()); diff != "" {
		t.Errorf("reads (-want +got):\n%s", diff)
	}
	waitReady(t, sub)
	rows, gap := sub.TakeActivity()
	if diff := cmp.Diff(want, ids(rows)); diff != "" || gap {
		t.Errorf("TakeActivity = %v, gap %v, want %v and no gap", ids(rows), gap, want)
	}

	a.Send(t.Context())
	if n := len(store.taken()); n != 1 {
		t.Errorf("a send with nothing changed read %d times in all, want 1", n)
	}
}

func TestActivitySendsTheOldest200First(t *testing.T) {
	t.Parallel()
	store, feed := &rowStore{}, core.NewFeed()
	feed.Subscribe(t.Context())
	a := core.NewActivity(store, feed, quiet())

	for i := range 250 {
		a.Changed(eventID(i))
	}
	a.Send(t.Context())
	a.Send(t.Context())

	reads := store.taken()
	if len(reads) != 2 || len(reads[0]) != 200 || len(reads[1]) != 50 {
		t.Fatalf("reads of %v ids, want 200 then 50", lengths(reads))
	}
	if reads[0][0] != eventID(0) || reads[1][0] != eventID(200) {
		t.Errorf("reads start at %s and %s, want the oldest change first", reads[0][0], reads[1][0])
	}
}

func lengths(reads [][]domain.EventID) []int {
	out := make([]int, len(reads))
	for i, r := range reads {
		out[i] = len(r)
	}
	return out
}

func TestActivityGapsPastItsBacklog(t *testing.T) {
	t.Parallel()
	store, feed := &rowStore{}, core.NewFeed()
	sub := feed.Subscribe(t.Context())
	a := core.NewActivity(store, feed, quiet())

	for i := range 10_000 {
		a.Changed(eventID(i))
	}
	notReady(t, sub)
	a.Changed(eventID(10_000))

	waitReady(t, sub)
	if rows, gap := sub.TakeActivity(); !gap || len(rows) != 0 {
		t.Errorf("TakeActivity = %d rows, gap %v, want a gap", len(rows), gap)
	}
	a.Send(t.Context())
	if reads := store.taken(); len(reads) != 0 {
		t.Errorf("Send after the gap read %v ids, want nothing", lengths(reads))
	}
}

func TestActivityReadsNothingWithoutSubscribers(t *testing.T) {
	t.Parallel()
	store, feed := &rowStore{}, core.NewFeed()
	a := core.NewActivity(store, feed, quiet())

	a.Changed(eventID(1))
	a.Send(t.Context())
	if reads := store.taken(); len(reads) != 0 {
		t.Fatalf("Send with no subscriber read %v ids, want nothing", lengths(reads))
	}

	// What changed while nobody watched is dropped, not sent later.
	feed.Subscribe(t.Context())
	a.Send(t.Context())
	if reads := store.taken(); len(reads) != 0 {
		t.Errorf("Send after subscribing read %v ids, want nothing", lengths(reads))
	}
}

func TestActivityGapsWhenItsReadFails(t *testing.T) {
	t.Parallel()
	store, feed := &rowStore{fail: errors.New("disk I/O error")}, core.NewFeed()
	sub := feed.Subscribe(t.Context())
	a := core.NewActivity(store, feed, quiet())

	a.Changed(eventID(1))
	a.Send(t.Context())

	waitReady(t, sub)
	if rows, gap := sub.TakeActivity(); !gap || len(rows) != 0 {
		t.Errorf("TakeActivity = %d rows, gap %v, want a gap", len(rows), gap)
	}
}

func TestFeedKeepsTheNewestRow(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	sub := feed.Subscribe(t.Context())

	feed.PublishActivity([]domain.EventSummary{row(eventID(1), 1), row(eventID(2), 1)})
	feed.PublishActivity([]domain.EventSummary{row(eventID(1), 3)})
	feed.PublishActivity([]domain.EventSummary{row(eventID(1), 2)}) // older: a slower read

	waitReady(t, sub)
	rows, gap := sub.TakeActivity()
	want := []domain.EventSummary{row(eventID(1), 3), row(eventID(2), 1)}
	if diff := cmp.Diff(want, rows); diff != "" || gap {
		t.Errorf("TakeActivity, gap %v (-want +got):\n%s", gap, diff)
	}
	notReady(t, sub)
	if rows, gap := sub.TakeActivity(); len(rows) != 0 || gap {
		t.Errorf("TakeActivity after taking = %d rows, gap %v, want nothing", len(rows), gap)
	}
}

func TestFeedGapsAStuckSubscriber(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	stuck := feed.Subscribe(t.Context()) // never reads until the end
	live := feed.Subscribe(t.Context())

	done := make(chan struct{})
	go func() {
		for i := range 1001 {
			feed.PublishActivity([]domain.EventSummary{row(eventID(i), 1)})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("PublishActivity blocked on a subscriber that never reads")
	}
	waitReady(t, live)

	feed.PublishActivity([]domain.EventSummary{row(eventID(2000), 1)})
	rows, gap := stuck.TakeActivity()
	if !gap || len(rows) != 1 || rows[0].ID != eventID(2000) {
		t.Errorf("the stuck subscriber's TakeActivity = %v, gap %v, want a gap and the row published since", ids(rows), gap)
	}
}
