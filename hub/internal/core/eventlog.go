package core

import (
	"context"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// EventLog reads the Events feed: pages of events with their deliveries,
// one event with everything the detail panel shows, and the stats of the
// header and chart (ADR-0015 §3, §5, §6). Events stays the intake. Only the
// operator reads it: payloads, inputs and responses are personal data.
type EventLog struct {
	store Store
	now   func() time.Time
}

// NewEventLog returns the event log of store. now is the hub's clock, as
// for NewRegistry.
func NewEventLog(store Store, now func() time.Time) *EventLog {
	return &EventLog{store: store, now: now}
}

// List returns one page of events, newest first. Anyone but the operator
// gets a *domain.ForbiddenError.
func (l *EventLog) List(ctx context.Context, who domain.Principal, q domain.EventQuery) (domain.EventPage, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.EventPage{}, err
	}
	var page domain.EventPage
	err := l.store.View(ctx, func(tx ReadTx) error {
		var err error
		page, err = tx.ListEvents(ctx, q)
		return err
	})
	return page, err
}

// Read returns one event with its payload, each delivery's input and every
// recorded attempt, from one View. An event the hub doesn't have, or no
// longer has, is a *domain.EventNotFoundError. Anyone but the operator gets
// a *domain.ForbiddenError.
func (l *EventLog) Read(ctx context.Context, who domain.Principal, id domain.EventID) (domain.EventDetail, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.EventDetail{}, err
	}
	var (
		rec   domain.EventRecord
		ds    []domain.Delivery
		rules []domain.RuleRecord
		calls [][]domain.CallRecord
	)
	err := l.store.View(ctx, func(tx ReadTx) error {
		var err error
		if rec, ds, err = tx.Event(ctx, id); err != nil {
			return err
		}
		rules, calls = make([]domain.RuleRecord, len(ds)), make([][]domain.CallRecord, len(ds))
		for i, d := range ds {
			if rules[i], err = tx.Rule(ctx, d.RuleSet, d.Rule); err != nil {
				return err
			}
			if calls[i], err = tx.CallRecords(ctx, d.Call); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return domain.EventDetail{}, err
	}
	out := domain.EventDetail{Record: rec, Deliveries: make([]domain.DeliveryDetail, len(ds))}
	for i, d := range ds {
		rule, err := domain.DecodeRule(rules[i])
		if err != nil {
			return domain.EventDetail{}, err
		}
		out.Deliveries[i] = domain.NewDeliveryDetail(d, rule, calls[i])
	}
	return out, nil
}

// Stats computes the header and chart of range r now, from one read.
// Anyone but the operator gets a *domain.ForbiddenError.
func (l *EventLog) Stats(ctx context.Context, who domain.Principal, r domain.EventRange) (domain.EventStats, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.EventStats{}, err
	}
	at := l.now()
	var counts []domain.EventBucketCount
	err := l.store.View(ctx, func(tx ReadTx) error {
		var err error
		counts, err = tx.EventCounts(ctx, domain.EventStatsSince(at, r), at, r.Bucket())
		return err
	})
	if err != nil {
		return domain.EventStats{}, err
	}
	return domain.ComputeEventStats(at, r, counts), nil
}
