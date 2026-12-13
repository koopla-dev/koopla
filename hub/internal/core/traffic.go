package core

import (
	"context"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Traffic reads the calls of every app and of the whole hub from the call
// log (ADR-0012 §1).
type Traffic struct {
	store Store
	now   func() time.Time
}

// NewTraffic returns the traffic of store's call log. now is the hub's
// clock, as for NewRegistry.
func NewTraffic(store Store, now func() time.Time) *Traffic {
	return &Traffic{store: store, now: now}
}

// Read computes the traffic now. Only the operator reads it; anyone else
// gets a *domain.ForbiddenError. It makes five reads in one View, so the
// apps, the rules and their calls are one snapshot, and builds the result
// with domain.ComputeTraffic.
func (t *Traffic) Read(ctx context.Context, who domain.Principal) (domain.Traffic, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.Traffic{}, err
	}
	at := t.now()
	var (
		apps      []domain.App
		activity  []domain.CallMinute
		failing   []domain.CallSummary
		lastCalls map[domain.AppID]time.Time
		rules     []domain.RuleCall
	)
	err := t.store.View(ctx, func(tx ReadTx) error {
		var err error
		if apps, err = tx.Apps(ctx); err != nil {
			return err
		}
		if activity, err = tx.CallActivity(ctx, domain.TrafficSince(at)); err != nil {
			return err
		}
		if failing, err = tx.FailingCalls(ctx, domain.FailingSince(at)); err != nil {
			return err
		}
		if lastCalls, err = tx.LastCallTimes(ctx); err != nil {
			return err
		}
		rules, err = tx.ActiveRuleCalls(ctx)
		return err
	})
	if err != nil {
		return domain.Traffic{}, err
	}
	return domain.ComputeTraffic(at, apps, activity, failing, lastCalls, rules), nil
}
