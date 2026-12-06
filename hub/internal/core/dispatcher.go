package core

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// DefaultWorkers is how many deliveries the hub sends at once
// (ADR-0010 §7).
const DefaultWorkers = 8

// dispatchInterval is how often Run looks for pending deliveries when
// nothing wakes it.
const dispatchInterval = 5 * time.Second

// Dispatcher sends pending deliveries through Calls, as the operator
// (ADR-0010 §7). The queue is the deliveries table, so a hub that restarts
// sends what was pending when it stopped.
type Dispatcher struct {
	store   Store
	calls   *Calls
	log     *slog.Logger
	workers int
	wake    chan struct{}

	mu      sync.Mutex
	sending map[domain.CallID]struct{}
}

// NewDispatcher returns a dispatcher that sends up to workers deliveries at
// once. log gets a line for each delivery the hub failed to send, as when
// its store fails.
func NewDispatcher(store Store, calls *Calls, log *slog.Logger, workers int) *Dispatcher {
	return &Dispatcher{
		store:   store,
		calls:   calls,
		log:     log,
		workers: max(workers, 1),
		wake:    make(chan struct{}, 1),
		sending: map[domain.CallID]struct{}{},
	}
}

// Notify wakes Run. It never blocks.
func (d *Dispatcher) Notify() {
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

// Run sends pending deliveries until ctx ends, then waits for the sends in
// progress. It looks for them when it starts, on Notify, when a send ends,
// and every 5 seconds.
func (d *Dispatcher) Run(ctx context.Context) {
	var wg sync.WaitGroup
	defer wg.Wait()
	ticker := time.NewTicker(dispatchInterval)
	defer ticker.Stop()
	for {
		d.fill(ctx, &wg)
		select {
		case <-ctx.Done():
			return
		case <-d.wake:
		case <-ticker.C:
		}
	}
}

// fill starts a send for each free worker, oldest event first, skipping
// deliveries already being sent.
func (d *Dispatcher) fill(ctx context.Context, wg *sync.WaitGroup) {
	d.mu.Lock()
	free := d.workers - len(d.sending)
	d.mu.Unlock()
	if free == 0 || ctx.Err() != nil {
		return
	}
	// Reading workers rows finds free ones not in flight, if there are.
	var pending []domain.Delivery
	err := d.store.View(ctx, func(tx ReadTx) error {
		var err error
		pending, err = tx.PendingDeliveries(ctx, d.workers)
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			d.log.Error("read pending deliveries", "error", err)
		}
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range pending {
		if free == 0 {
			return
		}
		if _, ok := d.sending[p.Call]; ok {
			continue
		}
		d.sending[p.Call] = struct{}{}
		free--
		wg.Go(func() {
			defer d.Notify()
			defer d.done(p.Call)
			if err := d.send(ctx, p); err != nil && ctx.Err() == nil {
				d.log.Error("a delivery was not sent", "event", p.Event, "rule", p.Rule, "call", p.Call, "error", err)
			}
		})
	}
}

func (d *Dispatcher) done(call domain.CallID) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.sending, call)
}

// send makes the delivery's call and sets its next state. A call already
// recorded, by a hub that stopped before it set the state, isn't sent
// again. On an error the delivery stays pending, and Run tries it again.
func (d *Dispatcher) send(ctx context.Context, p domain.Delivery) error {
	var (
		sent bool
		rec  domain.RuleRecord
	)
	err := d.store.View(ctx, func(tx ReadTx) error {
		records, err := tx.CallRecords(ctx, p.Call)
		if err != nil {
			return err
		}
		if sent = len(records) > 0; sent {
			return nil
		}
		rec, err = tx.Rule(ctx, p.RuleSet, p.Rule)
		return err
	})
	if err != nil {
		return err
	}
	if sent {
		return d.setState(ctx, p.Call, domain.DeliveryDone)
	}
	rule, err := domain.DecodeRule(rec)
	if err != nil {
		return err
	}
	operator := domain.Principal{Kind: domain.PrincipalOperator}
	call, err := d.calls.Call(ctx, operator, domain.CallRequest{
		ID:     p.Call,
		App:    rule.Call.App,
		Action: rule.Call.Action,
		Params: p.Params,
		Meta:   domain.CallMeta{Rule: string(p.Rule), Event: string(p.Event), Attempt: 1},
	})
	if err != nil {
		return err
	}
	return d.setState(ctx, p.Call, domain.NextState(p, call))
}

// setState runs even when ctx has ended, so an interrupted call's delivery
// still leaves pending.
func (d *Dispatcher) setState(ctx context.Context, call domain.CallID, s domain.DeliveryState) error {
	ctx = context.WithoutCancel(ctx)
	return d.store.Update(ctx, func(tx Tx) error { return tx.SetDeliveryState(ctx, call, s) })
}
