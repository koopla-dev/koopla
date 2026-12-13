package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Events takes in the events apps publish, matches them against the active
// rule set, and records each match as a delivery for the Dispatcher
// (ADR-0010 §2). It is safe for concurrent use.
type Events struct {
	store     Store
	now       func() time.Time
	random    io.Reader
	randomMu  sync.Mutex
	wake      func()
	changed   func(domain.EventID)
	forward   func()
	contracts *contracts
	ruleSets  *ruleSets
	// retention is how long events are kept.
	retention func() time.Duration
}

// NewEvents returns Events on store. now and random are as for NewAccess.
// wake is called after an event with a pending delivery is stored, or one
// that makes its unreachable app reachable again (ADR-0013 §5); cmd passes
// Dispatcher.Notify. It must not block. changed is called with each event
// Publish records, valid or not, after its commit; cmd passes
// Activity.Changed (ADR-0015 §7). It must not block either. forward is
// called after an event of an app this hub shares with a team hub is stored
// with its outbox row (ADR-0035 §5); cmd passes Upstream.Notify on a hub
// with --home, and nil elsewhere.
func NewEvents(store Store, now func() time.Time, random io.Reader, wake func(), changed func(domain.EventID), forward func()) *Events {
	if forward == nil {
		forward = func() {}
	}
	return &Events{
		store:     store,
		now:       now,
		random:    random,
		wake:      wake,
		changed:   changed,
		forward:   forward,
		contracts: newContracts(),
		ruleSets:  &ruleSets{},
		retention: func() time.Duration { return domain.EventRetention },
	}
}

// SetRetention makes Events keep events for as long as keep says, asked on
// every write, in place of domain.EventRetention. cmd passes
// Settings.Retention before the hub serves (ADR-0038 §5).
func (e *Events) SetRetention(keep func() time.Duration) { e.retention = keep }

// EventReceipt is what the hub answers a stored event with.
type EventReceipt struct {
	ID         domain.EventID
	ReceivedAt time.Time
}

// intake is what Publish reads before it checks the event.
type intake struct {
	manifest domain.ManifestRecord // the app's current version
	revision int
	// compiled is the active set from the cache. When the cache doesn't
	// hold the active revision, set is read instead.
	compiled *compiledSet
	set      domain.RuleSetRecord
	// paused are the rules with a pause, whose matches wait unmapped
	// (ADR-0022 §6).
	paused map[domain.RuleID]bool
}

// Publish takes in one event from app.
//
// who needs events:publish and must act for app; otherwise Publish fails
// with a *domain.ForbiddenError. A message that isn't JSON fails with an
// error matching domain.ErrEventNotJSON, and one that breaks
// event.schema.json with a *domain.InvalidEventError without an ID. Neither
// is recorded. An app the hub doesn't have is a *domain.NotFoundError.
//
// An event that breaks the app's contract is recorded with its problems and
// matches no rule. Publish then fails with a *domain.InvalidEventError that
// carries the event's ID.
//
// A match of a paused rule is recorded as a paused delivery, without
// running its map: it is mapped when the rule resumes (ADR-0022 §6). The
// store keeps it paused even when the pause came after this read.
//
// A valid event of an app this hub shares with a team hub gets an outbox
// row in the same Update, and forward is called after the commit
// (ADR-0035 §5).
func (e *Events) Publish(ctx context.Context, who domain.Principal, app domain.AppID, doc []byte) (EventReceipt, error) {
	return e.PublishOnce(ctx, who, app, doc, "")
}

// PublishOnce is Publish with the publisher's Idempotency-Key, which names
// one event of app for the event's retention, "" for none (ADR-0035 §6). A
// message the key already names is not recorded again: PublishOnce answers
// the first event's receipt, or its *domain.InvalidEventError. Another
// message with the key fails with a *domain.IdempotencyKeyReusedError.
func (e *Events) PublishOnce(ctx context.Context, who domain.Principal, app domain.AppID, doc []byte, key string) (EventReceipt, error) {
	if err := who.Require(domain.ScopeEventsPublish); err != nil {
		return EventReceipt{}, err
	}
	if err := who.RequireApp(app); err != nil {
		return EventReceipt{}, err
	}
	msg, err := domain.ParseEventMessage(doc)
	if err != nil {
		return EventReceipt{}, err
	}
	in, err := e.read(ctx, app)
	if err != nil {
		return EventReceipt{}, err
	}

	rec := domain.EventRecord{
		App: app, Event: msg.Event, Version: in.manifest.Version, ReceivedAt: e.now(), Payload: msg.Payload,
		IdempotencyKey: key,
	}
	contract, err := e.contracts.get(in.manifest.Manifest)
	if err != nil {
		return EventReceipt{}, err
	}
	var invalid *domain.InvalidEventError
	switch err := contract.CheckMessage(msg); {
	case errors.As(err, &invalid):
		rec.Problems = invalid.Problems
	case err != nil:
		return EventReceipt{}, err
	}
	var matched []domain.Rule
	if rec.Problems == nil && in.revision > 0 {
		if in.compiled == nil {
			if in.compiled, err = e.ruleSets.compile(in.set); err != nil {
				return EventReceipt{}, err
			}
		}
		rec.RuleSet, matched = in.revision, in.compiled.byOn[domain.EventAddress{App: app, Event: msg.Event}]
	}
	calls, err := e.drawIDs(&rec, len(matched))
	if err != nil {
		return EventReceipt{}, err
	}
	deliveries := make([]domain.Delivery, len(matched))
	for i, r := range matched {
		if in.paused[r.ID] {
			deliveries[i] = domain.MatchPaused(r, rec, calls[i])
			continue
		}
		if deliveries[i], err = domain.Match(ctx, r, rec, calls[i]); err != nil {
			return EventReceipt{}, err
		}
	}

	out, err := e.record(ctx, rec, msg, deliveries)
	if err != nil {
		return EventReceipt{}, err
	}
	if out.repeated != nil {
		rec = *out.repeated
	} else {
		e.changed(rec.ID)
		if out.released || slices.ContainsFunc(deliveries, func(d domain.Delivery) bool { return d.State == domain.DeliveryPending }) {
			e.wake()
		}
		if out.forwarded {
			e.forward()
		}
	}
	if rec.Problems != nil {
		return EventReceipt{}, &domain.InvalidEventError{ID: rec.ID, Problems: rec.Problems}
	}
	return EventReceipt{ID: rec.ID, ReceivedAt: rec.ReceivedAt}, nil
}

// read reads the app's current manifest and the active revision in one
// View, and the active set too when the cache doesn't hold that revision.
func (e *Events) read(ctx context.Context, app domain.AppID) (intake, error) {
	var in intake
	err := e.store.View(ctx, func(tx ReadTx) error {
		a, err := tx.App(ctx, app)
		if err != nil {
			return err
		}
		if in.manifest, err = tx.Manifest(ctx, app, a.Current.String()); err != nil {
			return err
		}
		if in.revision, err = tx.RuleSetRevision(ctx); err != nil {
			return err
		}
		if in.revision == 0 {
			return nil
		}
		pauses, err := tx.RulePauses(ctx)
		if err != nil {
			return err
		}
		in.paused = map[domain.RuleID]bool{}
		for _, p := range pauses {
			in.paused[p.Rule] = true
		}
		if in.compiled = e.ruleSets.lookup(in.revision); in.compiled != nil {
			return nil
		}
		in.set, err = tx.ActiveRuleSet(ctx)
		return err
	})
	return in, err
}

// drawIDs draws the event's id and n call ids, before the transaction,
// since Update may run its function again.
func (e *Events) drawIDs(rec *domain.EventRecord, n int) ([]domain.CallID, error) {
	e.randomMu.Lock()
	defer e.randomMu.Unlock()
	var b [domain.EventRandomBytes]byte
	if _, err := io.ReadFull(e.random, b[:]); err != nil {
		return nil, fmt.Errorf("read random bytes: %w", err)
	}
	rec.ID = domain.NewEventID(rec.ReceivedAt, b)
	calls := make([]domain.CallID, n)
	for i := range calls {
		var c [domain.CallIDBytes]byte
		if _, err := io.ReadFull(e.random, c[:]); err != nil {
			return nil, fmt.Errorf("read random bytes: %w", err)
		}
		calls[i] = domain.NewCallID(c)
	}
	return calls, nil
}

// recorded is what record did.
type recorded struct {
	// released reports whether the event made its app reachable again.
	released bool
	// forwarded reports whether it added an outbox row.
	forwarded bool
	// repeated is the event the Idempotency-Key named, when the message
	// repeats it: then nothing was stored.
	repeated *domain.EventRecord
}

// record stores the event and its deliveries, deletes up to pruneLimit
// events past retention, and marks the app as seen. It reads the app again,
// so it never undoes a publish made meanwhile. A valid event of a shared
// app gets its outbox row (ADR-0035 §5). With an Idempotency-Key, it first
// looks for the event the key names, in the same Update, so two publishes
// with one key store one event (ADR-0035 §6).
func (e *Events) record(ctx context.Context, rec domain.EventRecord, msg domain.EventMessage, deliveries []domain.Delivery) (recorded, error) {
	var out recorded
	err := e.store.Update(ctx, func(tx Tx) error {
		out = recorded{}
		if rec.IdempotencyKey != "" {
			first, err := tx.EventByIdempotencyKey(ctx, rec.App, rec.IdempotencyKey)
			var notFound *domain.EventNotFoundError
			switch {
			case err == nil && first.Repeats(msg):
				out.repeated = &first
				return nil
			case err == nil:
				return &domain.IdempotencyKeyReusedError{App: rec.App, Event: first.ID}
			case !errors.As(err, &notFound):
				return err
			}
		}
		if err := tx.AddEvent(ctx, rec, deliveries); err != nil {
			return err
		}
		if err := tx.DeleteEvents(ctx, rec.ReceivedAt.Add(-e.retention()), pruneLimit); err != nil {
			return err
		}
		if rec.Problems == nil {
			shared, err := tx.Shared(ctx, rec.App)
			if err != nil {
				return err
			}
			if shared {
				if err := tx.AddOutboxItem(ctx, rec.ID); err != nil {
					return err
				}
				out.forwarded = true
			}
		}
		app, err := tx.App(ctx, rec.App)
		if err != nil || !rec.ReceivedAt.After(app.LastSeen) {
			return err
		}
		updated := app
		updated.LastSeen = rec.ReceivedAt
		out.released = app.Unreachable() && !updated.Unreachable()
		return tx.PutApp(ctx, updated)
	})
	return out, err
}

// ruleSets caches one compiled rule set, the newest revision it has seen,
// with each rule indexed by its on. A revision never changes, so the entry
// is never stale (ADR-0010 §6).
type ruleSets struct {
	mu      sync.Mutex
	current *compiledSet
}

type compiledSet struct {
	revision int
	byOn     map[domain.EventAddress][]domain.Rule // each sorted by id
}

// using returns the set's rules whose on or call names app, by id.
func (s *compiledSet) using(app domain.AppID) []domain.Rule {
	var out []domain.Rule
	for _, rules := range s.byOn {
		for _, r := range rules {
			if r.Uses(app) {
				out = append(out, r)
			}
		}
	}
	slices.SortFunc(out, func(x, y domain.Rule) int { return cmp.Compare(x.ID, y.ID) })
	return out
}

// lookup returns the compiled set of revision, or nil when the cache holds
// another revision.
func (c *ruleSets) lookup(revision int) *compiledSet {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.current != nil && c.current.revision == revision {
		return c.current
	}
	return nil
}

// compile compiles a rule set outside the lock, and caches it unless the
// cache already holds a newer revision.
func (c *ruleSets) compile(rec domain.RuleSetRecord) (*compiledSet, error) {
	set := &compiledSet{revision: rec.Revision, byOn: map[domain.EventAddress][]domain.Rule{}}
	for _, r := range rec.Rules {
		rule, err := domain.DecodeRule(r)
		if err != nil {
			return nil, err
		}
		set.byOn[rule.On] = append(set.byOn[rule.On], rule)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.current == nil || c.current.revision < rec.Revision {
		c.current = set
	}
	return set, nil
}
