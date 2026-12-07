package core

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// DefaultWorkers is how many deliveries the hub sends at once
// (ADR-0010 §7).
const DefaultWorkers = 8

const (
	// dispatchInterval is how often Run looks for due deliveries when
	// nothing wakes it, and how often it expires old ones.
	dispatchInterval = 5 * time.Second
	// expireLimit is how many deliveries one look expires at most.
	expireLimit = 100
	// The hub backoff: a delivery the hub failed to send waits 1 s, then
	// twice as long each time, up to 5 minutes (ADR-0013 §7).
	hubBackoffBase = time.Second
	hubBackoffCap  = 5 * time.Minute
)

// Dispatcher sends due deliveries through Calls, as the operator, and moves
// each to its next state (ADR-0010 §7, ADR-0013 §7). The queue is the
// deliveries table, so a hub that restarts sends what was pending when it
// stopped, and resolves the attempts it had in flight.
//
// Each attempt is claimed before it is sent, so no (call, attempt) is sent
// twice. An unreachable app's retries are held, and it gets one first
// attempt at a time (ADR-0013 §5). A delivery the hub fails to send, as when
// its store fails or its rule won't decode, backs off in memory and spends
// no attempt.
type Dispatcher struct {
	store    Store
	calls    *Calls
	now      func() time.Time
	random   io.Reader
	randomMu sync.Mutex
	log      *slog.Logger
	workers  int
	wake     chan struct{}
	// changed reports each event whose delivery moved, after the move
	// commits (ADR-0015 §7).
	changed func(domain.EventID)

	mu sync.Mutex
	// busy holds the deliveries a worker of this process is sending or
	// resolving. A sending delivery not in it is an orphan.
	busy map[domain.CallID]struct{}
	// failures is the hub backoff of each delivery the hub failed to send.
	failures map[domain.CallID]hubFailure

	// expiredAt is when Run last expired deliveries. Only Run reads it.
	expiredAt time.Time
}

// hubFailure is a delivery's hub backoff: how many hub failures in a row it
// had, and when it may be tried again.
type hubFailure struct {
	count int
	until time.Time
}

// NewDispatcher returns a dispatcher that sends up to workers deliveries at
// once. now and random are as for NewAccess: random draws the backoff's
// jitter. log gets one line for each delivery the hub failed to send, never
// with a body. changed is called with a delivery's event after each commit
// that moves it: a claim, an unclaim, a new state or an expiry; cmd passes
// Activity.Changed. It must not block.
func NewDispatcher(store Store, calls *Calls, now func() time.Time, random io.Reader, log *slog.Logger, workers int,
	changed func(domain.EventID),
) *Dispatcher {
	return &Dispatcher{
		store:    store,
		calls:    calls,
		now:      now,
		random:   random,
		log:      log,
		workers:  max(workers, 1),
		wake:     make(chan struct{}, 1),
		changed:  changed,
		busy:     map[domain.CallID]struct{}{},
		failures: map[domain.CallID]hubFailure{},
	}
}

// Notify wakes Run. It never blocks.
func (d *Dispatcher) Notify() {
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

// Run sends due deliveries until ctx ends. Then it stops claiming, waits up
// to drain for the attempts in flight, and cancels the rest, which end as
// interrupted. It looks for deliveries when it starts, on Notify, when a
// worker ends, and every 5 seconds.
func (d *Dispatcher) Run(ctx context.Context, drain time.Duration) {
	// Attempts in flight outlive ctx, by up to drain.
	work, cancel := context.WithCancel(context.WithoutCancel(ctx))
	defer cancel()
	var wg sync.WaitGroup
	ticker := time.NewTicker(dispatchInterval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		d.fill(ctx, work, &wg)
		select {
		case <-ctx.Done():
		case <-d.wake:
		case <-ticker.C:
		}
	}

	drained := make(chan struct{})
	go func() {
		wg.Wait()
		close(drained)
	}()
	timer := time.NewTimer(drain)
	defer timer.Stop()
	select {
	case <-drained:
	case <-timer.C:
		cancel()
		<-drained
	}
}

// fill expires old deliveries, then starts a worker for each orphan and each
// due delivery it can, up to the free workers. It skips deliveries a worker
// already has and those in hub backoff, and reads that many more rows than
// it has workers free, so a skipped delivery never hides a sendable one.
// ctx is Run's: once it ends, no worker starts. work is the workers'.
func (d *Dispatcher) fill(ctx, work context.Context, wg *sync.WaitGroup) {
	now := d.now()
	d.expire(ctx, now)

	d.mu.Lock()
	free := d.workers - len(d.busy)
	limit := d.workers + len(d.failures)
	d.mu.Unlock()
	if free <= 0 || ctx.Err() != nil {
		return
	}
	var orphans, due []domain.Delivery
	err := d.store.View(ctx, func(tx ReadTx) error {
		var err error
		if orphans, err = tx.SendingDeliveries(ctx, limit); err != nil {
			return err
		}
		due, err = tx.DueDeliveries(ctx, now, limit)
		return err
	})
	if err != nil {
		// Nothing starts, so a failing store can't spin: the next look is
		// on the tick or a Notify.
		if ctx.Err() == nil {
			d.log.Error("the dispatcher could not read deliveries", "error", err)
		}
		return
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	for _, o := range orphans {
		if free > 0 && d.ready(o.Call, now) {
			free--
			d.start(wg, o, func() error { return d.resolve(work, o) })
		}
	}
	for _, p := range due {
		if free > 0 && d.ready(p.Call, now) {
			free--
			d.start(wg, p, func() error { return d.send(ctx, work, p) })
		}
	}
}

// ready reports whether no worker has the delivery and its hub backoff, if
// any, has ended. d.mu is held.
func (d *Dispatcher) ready(call domain.CallID, now time.Time) bool {
	if _, ok := d.busy[call]; ok {
		return false
	}
	f, ok := d.failures[call]
	return !ok || !now.Before(f.until)
}

// start runs job in a worker. d.mu is held.
func (d *Dispatcher) start(wg *sync.WaitGroup, del domain.Delivery, job func() error) {
	d.busy[del.Call] = struct{}{}
	wg.Go(func() {
		defer d.Notify()
		err := job()
		d.mu.Lock()
		defer d.mu.Unlock()
		delete(d.busy, del.Call)
		if err == nil {
			delete(d.failures, del.Call)
			return
		}
		f := d.failures[del.Call]
		f.count++
		backoff := hubBackoff(f.count)
		f.until = d.now().Add(backoff)
		d.failures[del.Call] = f
		d.log.Error("the hub failed to send a delivery, and will try it again", "event", del.Event, "rule", del.Rule,
			"call", del.Call, "backoff", backoff, "error", err)
	})
}

// hubBackoff is min(1 s × 2^(k−1), 5 min) after k hub failures in a row.
func hubBackoff(k int) time.Duration {
	// 1 s × 2^9 is past the cap, and a larger shift could overflow.
	if k > 9 {
		return hubBackoffCap
	}
	return min(hubBackoffBase<<(max(k, 1)-1), hubBackoffCap)
}

// expire fails, as expired, up to expireLimit deliveries still pending
// DeliveryExpiry after their event, at most once each dispatchInterval.
func (d *Dispatcher) expire(ctx context.Context, now time.Time) {
	if !d.expiredAt.IsZero() && now.Sub(d.expiredAt) < dispatchInterval {
		return
	}
	d.expiredAt = now
	var expired []domain.Delivery
	err := d.store.Update(ctx, func(tx Tx) error {
		var err error
		expired, err = tx.ExpireDeliveries(ctx, now.Add(-domain.DeliveryExpiry), expireLimit)
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			d.log.Error("the dispatcher could not expire deliveries", "error", err)
		}
		return
	}
	for _, del := range expired {
		d.changed(del.Event)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, del := range expired {
		delete(d.failures, del.Call)
	}
}

// operator is who the dispatcher calls as.
var operator = domain.Principal{Kind: domain.PrincipalOperator}

// send makes the delivery's next attempt: it claims it, sends it through
// Calls and sets the delivery's next state. An error means the hub failed;
// the delivery is then pending as before, or an orphan that a later look
// resolves.
func (d *Dispatcher) send(ctx, work context.Context, p domain.Delivery) error {
	in, err := d.read(work, p)
	if err != nil {
		return err
	}
	rule, policy := in.rule, in.policy
	n := p.Attempts + 1
	select {
	case <-ctx.Done():
		return nil // stopping: claim nothing more
	default:
	}
	// A delivery released from a pause has no input: it is mapped again
	// with its revision's rule, outside any transaction, and the claim
	// stores the input (ADR-0022 §6).
	var params []byte
	if !p.Mapped() {
		mapped, err := domain.MapReleased(work, rule, p, in.payload)
		if err != nil {
			return err
		}
		if mapped.State == domain.DeliveryFailed {
			return d.failUnmapped(work, mapped)
		}
		params, p.Params = mapped.Params, mapped.Params
	}
	var claimed bool
	err = d.store.Update(work, func(tx Tx) error {
		var err error
		claimed, err = tx.ClaimDelivery(work, p.Call, n, params)
		return err
	})
	if err != nil || !claimed {
		// Not claimed: something else moved it, such as the expiry, or
		// its app became unreachable or has its probe in flight since the
		// read. The next look reads it again.
		return err
	}
	d.changed(p.Event)

	rec, err := d.calls.Call(work, operator, domain.CallRequest{
		ID:     p.Call,
		App:    rule.Call.App,
		Action: rule.Call.Action,
		Params: p.Params,
		Meta:   domain.CallMeta{Rule: string(p.Rule), Event: string(p.Event), Attempt: n},
		Pinned: in.pinned,
	})
	if errors.Is(err, domain.ErrNotSent) {
		// The app saw nothing, so the attempt isn't spent.
		var unclaimed bool
		undo := d.store.Update(context.WithoutCancel(work), func(tx Tx) error {
			var err error
			unclaimed, err = tx.UnclaimDelivery(work, p.Call, n, p.DueAt)
			return err
		})
		if unclaimed {
			d.changed(p.Event)
		}
		return errors.Join(err, undo)
	}
	if err != nil {
		return err
	}
	p.State, p.Attempts = domain.DeliverySending, n
	return d.next(work, p, &rec, policy, d.now())
}

// resolve moves an orphan, a sending delivery no worker has, to its next
// state (ADR-0013 §7). When the log has a record of its attempt, the hub
// stopped after sending, and the record decides. When it has none, the
// outcome is unknown.
func (d *Dispatcher) resolve(work context.Context, o domain.Delivery) error {
	in, err := d.read(work, o)
	if err != nil {
		return err
	}
	policy := in.policy
	var records []domain.CallRecord
	err = d.store.View(work, func(tx ReadTx) error {
		var err error
		records, err = tx.CallRecords(work, o.Call)
		return err
	})
	if err != nil {
		return err
	}
	for _, rec := range records {
		if rec.Attempt == o.Attempts {
			return d.next(work, o, &rec, policy, rec.StartedAt.Add(rec.Duration))
		}
	}
	return d.next(work, o, nil, policy, d.now())
}

// sendable is what the dispatcher reads to send a delivery.
type sendable struct {
	// rule is the delivery's rule, from the revision it names.
	rule domain.Rule
	// policy is the rule's retry with whether the action is idempotent in
	// the app's current manifest.
	policy domain.RetryPolicy
	// pinned is the version of the called app the rule is pinned to, or
	// zero (ADR-0022 §5).
	pinned domain.Version
	// payload is the event's, read only for a delivery with no input.
	payload []byte
}

// read reads what sending the delivery needs, in one View. An app or
// action the hub doesn't have isn't idempotent; Calls refuses the call.
func (d *Dispatcher) read(ctx context.Context, del domain.Delivery) (sendable, error) {
	var (
		rec      domain.RuleRecord
		manifest domain.ManifestRecord
		out      sendable
	)
	err := d.store.View(ctx, func(tx ReadTx) error {
		var err error
		if rec, err = tx.Rule(ctx, del.RuleSet, del.Rule); err != nil {
			return err
		}
		if !del.Mapped() {
			e, _, err := tx.Event(ctx, del.Event)
			if err != nil {
				return err
			}
			out.payload = e.Payload
		}
		pins, err := tx.RulePins(ctx)
		if err != nil {
			return err
		}
		for _, p := range pins {
			if p.Rule == del.Rule && p.App == del.App {
				out.pinned = p.Version
			}
		}
		app, err := tx.App(ctx, del.App)
		var notFound *domain.NotFoundError
		switch {
		case errors.As(err, &notFound):
			return nil
		case err != nil:
			return err
		}
		manifest, err = tx.Manifest(ctx, del.App, app.Current.String())
		return err
	})
	if err != nil {
		return sendable{}, err
	}
	if out.rule, err = domain.DecodeRule(rec); err != nil {
		return sendable{}, err
	}
	action, _ := manifest.Action(out.rule.Call.Action)
	out.policy = domain.RetryPolicy{Attempts: out.rule.Retry.Attempts, Idempotent: action.Idempotent}
	return out, nil
}

// failUnmapped moves a released delivery whose map failed to failed, as
// mapping_error (ADR-0022 §6).
func (d *Dispatcher) failUnmapped(ctx context.Context, failed domain.Delivery) error {
	var moved bool
	err := d.store.Update(ctx, func(tx Tx) error {
		var err error
		moved, err = tx.FailUnmapped(ctx, failed)
		return err
	})
	if moved {
		d.changed(failed.Event)
	}
	return err
}

// next sets a sending delivery's next state from its attempt's record, or
// nil when there is none. It runs even once work has ended, so an
// interrupted attempt's delivery still moves on.
func (d *Dispatcher) next(work context.Context, sending domain.Delivery, rec *domain.CallRecord, p domain.RetryPolicy, ended time.Time) error {
	r, err := d.jitter()
	if err != nil {
		return err
	}
	next := domain.NextState(sending, rec, p, ended, r)
	ctx := context.WithoutCancel(work)
	var moved bool
	err = d.store.Update(ctx, func(tx Tx) error {
		var err error
		moved, err = tx.SetDelivery(ctx, sending.Call, sending.Attempts, next)
		return err
	})
	if moved {
		d.changed(sending.Event)
	}
	return err
}

// jitter draws a number uniform in [0, 1) for Backoff.
func (d *Dispatcher) jitter() (float64, error) {
	d.randomMu.Lock()
	defer d.randomMu.Unlock()
	var b [8]byte
	if _, err := io.ReadFull(d.random, b[:]); err != nil {
		return 0, fmt.Errorf("read random bytes: %w", err)
	}
	// The top 53 bits fill a float64's mantissa.
	return float64(binary.BigEndian.Uint64(b[:])>>11) / (1 << 53), nil
}
