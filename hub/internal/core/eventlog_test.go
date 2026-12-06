package core_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestEventLogIsTheOperatorsOnly(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	log := core.NewEventLog(h.store, h.clock.Now)
	ctx := t.Context()

	for name, err := range map[string]error{
		"List":  second(log.List(ctx, h.shop, domain.EventQuery{Limit: 50})),
		"Read":  second(log.Read(ctx, h.shop, "evt_01M95W1M3YKGZ538QGFD6HHSN1")),
		"Stats": second(log.Stats(ctx, h.invoicer, domain.EventRange1h)),
	} {
		var forbidden *domain.ForbiddenError
		if !errors.As(err, &forbidden) {
			t.Errorf("%s as an app = %v, want a *domain.ForbiddenError", name, err)
		}
	}
}

func second[T any](_ T, err error) error { return err }

// TestEventLogReads publishes an event through the rule engine and reads it
// back as a page, a detail and stats.
func TestEventLogReads(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)
	log := core.NewEventLog(h.store, h.clock.Now)
	ctx := t.Context()

	id := h.publishOrderPaid(t).ID
	h.final(t, id)

	page, err := log.List(ctx, h.operator, domain.EventQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Events) != 1 || page.Next != "" {
		t.Fatalf("List = %+v, want the one event", page)
	}
	row := page.Events[0]
	if row.ID != id || row.Status() != domain.EventDelivered || row.Changes() != 2 {
		t.Errorf("row = %+v, want %s delivered after a claim and a new state", row, id)
	}

	detail, err := log.Read(ctx, h.operator, id)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Deliveries) != 1 {
		t.Fatalf("Read: %d deliveries, want 1", len(detail.Deliveries))
	}
	d := detail.Deliveries[0]
	if d.Action != "create_invoice" || d.MaxAttempts != domain.DefaultRetry.Attempts || len(d.Calls) != 1 ||
		d.Calls[0].Outcome != domain.CallOK || d.Last == nil || d.Last.Attempt != 1 || string(d.Params) == "" {
		t.Errorf("Read's delivery = %+v, want create_invoice with its input, 5 attempts and the ok call", d)
	}
	if got := detail.Summary(); got.Changes() != row.Changes() || got.Status() != row.Status() {
		t.Errorf("the detail's row = %+v, want the list's %+v", got, row)
	}

	_, err = log.Read(ctx, h.operator, "evt_01M95W1M3YKGZ538QGFD6HHSN9")
	var notFound *domain.EventNotFoundError
	if !errors.As(err, &notFound) {
		t.Errorf("Read of an unknown event = %v, want a *domain.EventNotFoundError", err)
	}

	h.clock.Advance(time.Second)
	stats, err := log.Stats(ctx, h.operator, domain.EventRange15m)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Events != 1 || stats.Failed != 0 || stats.DeliveredFirstTry == nil || *stats.DeliveredFirstTry != 1 {
		t.Errorf("Stats = %+v, want 1 event delivered first try", stats)
	}
}

// TestActivityReachesASubscriber sends 3,000 events through Events.Publish
// and the dispatcher on SQLite, with Activity running, and requires a
// subscriber to see each in its final state, with no gap (ADR-0015 §13).
// Under the race detector, which slows SQLite tenfold, it sends 300.
func TestActivityReachesASubscriber(t *testing.T) {
	t.Parallel()
	events := 3000
	if raceEnabled {
		events = 300
	}
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.run(t)

	ctx, cancel := context.WithCancel(context.WithoutCancel(t.Context()))
	sub := h.feed.Subscribe(ctx)
	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		rows = map[domain.EventID]domain.EventSummary{}
		gaps int
	)
	wg.Go(func() { h.activity.Run(ctx, 5*time.Millisecond) })
	wg.Go(func() {
		for {
			select {
			case <-sub.Done():
				return
			case <-sub.Ready():
				got, gap := sub.TakeActivity()
				mu.Lock()
				if gap {
					gaps++
				}
				for _, r := range got {
					if old, ok := rows[r.ID]; !ok || r.Changes() >= old.Changes() {
						rows[r.ID] = r
					}
				}
				mu.Unlock()
			}
		}
	})
	t.Cleanup(func() {
		cancel()
		wg.Wait()
	})

	published := make([]domain.EventID, events)
	for i := range published {
		published[i] = h.publishOrderPaid(t).ID
	}
	final := func() int {
		mu.Lock()
		defer mu.Unlock()
		n := 0
		for _, id := range published {
			if r, ok := rows[id]; ok && r.Status() == domain.EventDelivered {
				n++
			}
		}
		return n
	}
	deadline := time.Now().Add(60 * time.Second)
	for final() < events && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := final(); n != events {
		t.Errorf("%d of %d events reached the subscriber delivered", n, events)
	}
	mu.Lock()
	defer mu.Unlock()
	if gaps != 0 {
		t.Errorf("the subscriber got %d gaps, want none", gaps)
	}
	for _, id := range published {
		if r := rows[id]; r.Changes() != 2 {
			t.Errorf("%s reached the subscriber with %d changes, want 2: a claim and a new state", id, r.Changes())
			break
		}
	}
}
