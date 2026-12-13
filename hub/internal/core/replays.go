package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// startTries is how many times Start maps calls against current before it
// gives up on rules that keep being applied (ADR-0024 §5).
const startTries = 3

// Replays plans, starts and reads replays of failed calls (ADR-0024 §5).
// Only the operator uses it. It is safe for concurrent use.
type Replays struct {
	store   Store
	now     func() time.Time
	random  randomSource
	feed    *Feed
	wake    func()
	changed func(domain.EventID)
}

// NewReplays returns Replays on store. now and random are as for NewAccess:
// random draws replay and audit ids. After a start commits, it calls wake,
// the dispatcher's Notify, then changed once per event it moved, and
// publishes TopicAudit on feed. Neither func may block.
func NewReplays(store Store, now func() time.Time, random io.Reader, feed *Feed, wake func(), changed func(domain.EventID)) *Replays {
	return &Replays{store: store, now: now, random: randomSource{random: random}, feed: feed, wake: wake, changed: changed}
}

// candidate is a failed delivery a selection takes, with its event.
type candidate struct {
	event    domain.EventRecord
	delivery domain.Delivery
	// action is what the delivery's own rule calls.
	action string
	// last is the delivery's newest recorded attempt, nil when it has none.
	last *domain.AttemptSummary
}

// selection is what a replay read: its candidates, oldest event first, the
// ids that took none, and for current the active revision and its rules.
type selection struct {
	candidates []candidate
	missing    []string
	revision   int
	active     map[domain.RuleID]domain.RuleRecord
}

// Plan answers every failed delivery req selects, with what a replay would
// run or why it would skip it. It writes nothing. A selection that takes
// more than domain.MaxReplayCalls fails with domain.ErrReplayTooLarge.
func (r *Replays) Plan(ctx context.Context, who domain.Principal, req domain.ReplayRequest) (domain.ReplayPlan, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.ReplayPlan{}, err
	}
	at := r.now()
	sel, err := r.read(ctx, req)
	if err != nil {
		return domain.ReplayPlan{}, err
	}
	items, _, err := rerunAll(ctx, sel, req.Against, domain.DeliveryReplay{At: at, Against: req.Against})
	if err != nil {
		return domain.ReplayPlan{}, err
	}
	return domain.ReplayPlan{At: at, Against: req.Against, Calls: items, Missing: sel.missing}, nil
}

// Start replays the failed deliveries req selects: it selects them again,
// and in one Update moves each that is still as it read it back to pending,
// stores the replay, and appends its audit entry. A delivery that moved in
// between is a changed skip.
//
// It fails with domain.ErrNothingToReplay, writing nothing, when no
// delivery is left to move, with domain.ErrReplayTooLarge as Plan does,
// and, against current, with a *domain.RulesChangedError when rules were
// applied each of the startTries times it mapped them.
func (r *Replays) Start(ctx context.Context, who domain.Principal, req domain.ReplayRequest) (domain.ReplayStarted, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.ReplayStarted{}, err
	}
	at := r.now()
	// Update may run its function again, so the ids are drawn first.
	var b [domain.ReplayRandomBytes]byte
	if err := r.random.read(b[:]); err != nil {
		return domain.ReplayStarted{}, err
	}
	auditID, err := r.random.auditID(at)
	if err != nil {
		return domain.ReplayStarted{}, err
	}
	actor, ok := who.AuditActor()
	if !ok {
		return domain.ReplayStarted{}, &domain.ForbiddenError{Role: domain.RoleEditor}
	}
	record := domain.ReplayRecord{
		ID: domain.NewReplayID(at, b), At: at, Actor: actor, Token: who.Token,
		Against: req.Against, Select: req.Select,
	}

	for try := 1; ; try++ {
		started, err := r.start(ctx, who, req, record, auditID)
		var stale *domain.RulesChangedError
		if errors.As(err, &stale) && try < startTries {
			continue
		}
		if err != nil {
			return domain.ReplayStarted{}, err
		}
		r.wake()
		for _, e := range started.events {
			r.changed(e)
		}
		r.feed.Publish(TopicAudit)
		return started.ReplayStarted, nil
	}
}

// started is a start that committed, with the events it moved.
type started struct {
	domain.ReplayStarted
	events []domain.EventID
}

// start is one try of Start: it reads and maps, then moves what is still as
// it read. Against current, a revision applied in between fails it with a
// *domain.RulesChangedError.
func (r *Replays) start(ctx context.Context, who domain.Principal, req domain.ReplayRequest,
	record domain.ReplayRecord, auditID domain.AuditID,
) (started, error) {
	sel, err := r.read(ctx, req)
	if err != nil {
		return started{}, err
	}
	items, nexts, err := rerunAll(ctx, sel, req.Against, record.DeliveryReplay())
	if err != nil {
		return started{}, err
	}

	var out started
	err = r.store.Update(ctx, func(tx Tx) error {
		if req.Against == domain.AgainstCurrent {
			revision, err := tx.RuleSetRevision(ctx)
			if err != nil {
				return err
			}
			if revision != sel.revision {
				return &domain.RulesChangedError{BasedOn: sel.revision, Revision: revision}
			}
		}
		calls, err := stillFailed(ctx, tx, slices.Clone(items), sel)
		if err != nil {
			return err
		}
		var events []domain.EventID
		rec := record
		for _, c := range calls {
			if c.Skip == nil {
				rec.Count++
				events = append(events, c.Event)
			}
		}
		if rec.Count == 0 {
			return domain.ErrNothingToReplay
		}
		if err := tx.AddReplay(ctx, rec); err != nil {
			return err
		}
		for i, c := range calls {
			if c.Skip != nil {
				continue
			}
			moved, err := tx.ReplayDelivery(ctx, c.Call, sel.candidates[i].delivery.Changes, nexts[i])
			if err != nil {
				return err
			}
			if !moved {
				return fmt.Errorf("replay %s: the delivery moved under the write lock", c.Call)
			}
		}
		entry, err := domain.NewReplayAuditEntry(auditID, who, rec, calls)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		out = started{
			ReplayStarted: domain.ReplayStarted{
				Replay: domain.Replay{Record: rec, Progress: domain.ReplayProgress{Pending: rec.Count}, Failures: []domain.ReplayFailure{}},
				Calls:  calls,
			},
			events: slices.Compact(events),
		}
		return nil
	})
	return out, err
}

// stillFailed marks as changed each item that isn't skipped and whose
// delivery is no longer failed at the changes it was read with. The
// Update's write lock holds until commit, so what it reads now can't move.
func stillFailed(ctx context.Context, tx ReadTx, items []domain.ReplayItem, sel selection) ([]domain.ReplayItem, error) {
	var ids []domain.EventID
	for i, c := range items {
		if c.Skip == nil {
			ids = append(ids, sel.candidates[i].event.ID)
		}
	}
	rows, err := tx.EventsByID(ctx, slices.Compact(ids))
	if err != nil {
		return nil, err
	}
	now := map[domain.CallID]domain.Delivery{}
	for _, row := range rows {
		for _, d := range row.Deliveries {
			now[d.Call] = d.Delivery
		}
	}
	for i, c := range items {
		read := sel.candidates[i].delivery
		if d, ok := now[c.Call]; c.Skip == nil && (!ok || d.State != domain.DeliveryFailed || d.Changes != read.Changes) {
			items[i].Skip = &domain.ReplaySkip{Code: domain.SkipChanged}
		}
	}
	return items, nil
}

// rerunAll runs domain.Rerun on every candidate, outside any transaction,
// decoding each active rule it needs once. It returns one item per
// candidate, and the delivery each that isn't skipped moves to.
func rerunAll(ctx context.Context, sel selection, against domain.Against, replay domain.DeliveryReplay,
) ([]domain.ReplayItem, []domain.Delivery, error) {
	decoded := map[domain.RuleID]*domain.Rule{}
	activeRule := func(id domain.RuleID) (domain.ReplayRule, error) {
		out := domain.ReplayRule{Revision: sel.revision}
		if rule, ok := decoded[id]; ok {
			out.Rule = rule
			return out, nil
		}
		if rec, ok := sel.active[id]; ok {
			rule, err := domain.DecodeRule(rec)
			if err != nil {
				return out, err
			}
			out.Rule = &rule
		}
		decoded[id] = out.Rule
		return out, nil
	}

	items := make([]domain.ReplayItem, len(sel.candidates))
	nexts := make([]domain.Delivery, len(sel.candidates))
	for i, c := range sel.candidates {
		d := c.delivery
		var active domain.ReplayRule
		if against == domain.AgainstCurrent {
			var err error
			if active, err = activeRule(d.Rule); err != nil {
				return nil, nil, err
			}
		}
		next, skip, err := domain.Rerun(ctx, d, c.event, against, active, replay)
		if err != nil {
			return nil, nil, err
		}
		item := domain.ReplayItem{
			Call: d.Call, Event: d.Event, ReceivedAt: c.event.ReceivedAt, Rule: d.Rule, App: d.App, Action: c.action,
			From: d.RuleSet, To: d.RuleSet, Reason: d.Reason, Attempts: d.Attempts, Last: c.last, Skip: skip,
		}
		if skip == nil && against == domain.AgainstCurrent {
			item.App, item.Action, item.To = active.Rule.Call.App, active.Rule.Call.Action, next.RuleSet
		}
		items[i], nexts[i] = item, next
	}
	return items, nexts, nil
}

// read selects req's candidates in one View (ADR-0024 §4): the failed
// deliveries the Events feed's filter finds, page after page, or each id's,
// that req.Select takes. Against current it also reads the active
// revision.
func (r *Replays) read(ctx context.Context, req domain.ReplayRequest) (selection, error) {
	var out selection
	err := r.store.View(ctx, func(tx ReadTx) error {
		taken, missing, err := takeFailed(ctx, tx, req.Select)
		if err != nil {
			return err
		}
		out.missing = missing
		for _, t := range taken {
			e, ds, err := tx.Event(ctx, t.row.ID)
			if err != nil {
				return err
			}
			for _, d := range ds {
				if d.Call == t.delivery.Call {
					out.candidates = append(out.candidates, candidate{event: e, delivery: d, action: t.delivery.Action, last: t.delivery.Last})
				}
			}
		}
		if req.Against != domain.AgainstCurrent {
			return nil
		}
		set, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		out.revision, out.active = set.Revision, make(map[domain.RuleID]domain.RuleRecord, len(set.Rules))
		for _, rule := range set.Rules {
			out.active[rule.ID] = rule
		}
		return nil
	})
	return out, err
}

// taken is a delivery a selection takes, with its row.
type taken struct {
	row      domain.EventSummary
	delivery domain.DeliverySummary
}

// takeFailed reads the failed deliveries s takes, oldest event first, then
// by rule, and the ids of s that took none. Each id is one read by id;
// without ids, the feed's failed events are read page after page, newest
// first, until one is older than s.Since. It stops at one past
// domain.MaxReplayCalls and fails with domain.ErrReplayTooLarge.
func takeFailed(ctx context.Context, tx ReadTx, s domain.ReplaySelection) ([]taken, []string, error) {
	var out []taken
	seen := map[domain.CallID]bool{}
	take := func(rows []domain.EventSummary) (old bool) {
		for _, row := range rows {
			if !s.Since.IsZero() && row.ReceivedAt.Before(s.Since) {
				old = true
			}
			for _, d := range row.Deliveries {
				if s.Takes(row, d) && !seen[d.Call] {
					seen[d.Call] = true
					out = append(out, taken{row: row, delivery: d})
				}
			}
		}
		return old
	}

	missing := []string{}
	if len(s.IDs) > 0 {
		for _, id := range s.IDs {
			before := len(out)
			page, err := tx.ListEvents(ctx, domain.EventQuery{
				Filter: domain.EventFilter{Q: id, Statuses: []domain.EventStatus{domain.EventFailed}}, Limit: 1,
			})
			if err != nil {
				return nil, nil, err
			}
			take(page.Events)
			if len(out) == before {
				missing = append(missing, id)
			}
		}
	} else {
		q := domain.EventQuery{Filter: s.Filter(), Limit: domain.MaxEventLimit}
		for {
			page, err := tx.ListEvents(ctx, q)
			if err != nil {
				return nil, nil, err
			}
			old := take(page.Events)
			if len(out) > domain.MaxReplayCalls || old || page.Next == "" {
				break
			}
			q.Before = page.Next
		}
	}
	if len(out) > domain.MaxReplayCalls {
		return nil, nil, domain.ErrReplayTooLarge
	}
	slices.SortFunc(out, func(a, b taken) int {
		return cmp.Or(cmp.Compare(a.row.ID, b.row.ID), cmp.Compare(a.delivery.Rule, b.delivery.Rule))
	})
	return out, missing, nil
}

// Read answers a replay with how its deliveries stand now. It fails with a
// *domain.ReplayNotFoundError for a replay the hub doesn't have.
func (r *Replays) Read(ctx context.Context, who domain.Principal, id domain.ReplayID) (domain.Replay, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.Replay{}, err
	}
	var out domain.Replay
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		if out.Record, err = tx.Replay(ctx, id); err != nil {
			return err
		}
		out.Progress, out.Failures, err = tx.ReplayProgress(ctx, id)
		return err
	})
	return out, err
}
