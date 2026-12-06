package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Rules reads, plans and applies the hub's rule set (ADR-0010 §6). It is
// safe for concurrent use.
type Rules struct {
	store     Store
	feed      *Feed
	now       func() time.Time
	contracts *contracts
}

// NewRules returns Rules on store that publish TopicRules on feed after an
// apply that changed the set. now is the hub's clock.
func NewRules(store Store, feed *Feed, now func() time.Time) *Rules {
	return &Rules{store: store, feed: feed, now: now, contracts: newContracts()}
}

// Active returns the active rule set: revision 0 with no rules when none
// was ever applied. Only the operator reads it.
func (r *Rules) Active(ctx context.Context, who domain.Principal) (domain.RuleSetRecord, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.RuleSetRecord{}, err
	}
	var out domain.RuleSetRecord
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		out, err = tx.ActiveRuleSet(ctx)
		return err
	})
	return out, err
}

// Plan checks every rule of req against the apps' current manifests and
// compares the set with the active one. It stores nothing, and ignores
// req.BasedOn: the plan's BasedOn is the active revision.
//
// Only the operator may plan; otherwise Plan fails with a
// *domain.ForbiddenError. A set with any problem fails with a
// *domain.InvalidRulesError holding every problem, each pointing into req.
func (r *Rules) Plan(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.RulePlan{}, err
	}
	p, err := r.plan(ctx, req)
	return p.RulePlan, err
}

// Apply plans req as Plan does, then makes it the active set.
//
// The active revision must still be req.BasedOn; otherwise Apply fails with
// a *domain.RulesChangedError. Each app's current manifest must still be the
// one checked; otherwise it fails with domain.ErrContractsChanged. A set
// that changes nothing stores nothing and returns the active revision. A
// set that changes something is stored as the next revision, and Apply
// publishes TopicRules after the commit.
func (r *Rules) Apply(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.RulePlan{}, err
	}
	p, err := r.plan(ctx, req)
	if err != nil {
		return domain.RulePlan{}, err
	}
	now := r.now()
	changed := p.Changed()

	out := p.RulePlan
	err = r.store.Update(ctx, func(tx Tx) error {
		active, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		// The plan was made against active too, or its changes are stale.
		if active.Revision != req.BasedOn || active.Revision != p.BasedOn {
			return &domain.RulesChangedError{BasedOn: req.BasedOn, Revision: active.Revision}
		}
		if err := unchanged(ctx, tx, p.checked); err != nil {
			return err
		}
		out.BasedOn, out.Revision, out.AppliedAt = active.Revision, active.Revision, active.AppliedAt
		if !changed {
			return nil
		}
		out.Revision, out.AppliedAt = active.Revision+1, now
		return tx.AddRuleSet(ctx, domain.RuleSetRecord{
			Revision: out.Revision, AppliedAt: now, AppliedBy: who.Token, Commit: req.Commit, Rules: p.records,
		})
	})
	if err != nil {
		return domain.RulePlan{}, err
	}
	if changed {
		r.feed.Publish(TopicRules)
	}
	return out, nil
}

// plan is a plan with what Apply needs to store it.
type plan struct {
	domain.RulePlan
	// checked holds the current manifest version of every app the rules
	// name. A plan without problems has every app.
	checked map[domain.AppID]domain.Version
	records []domain.RuleRecord // sorted by id
}

func (r *Rules) plan(ctx context.Context, req domain.RuleSetRequest) (plan, error) {
	rules, err := domain.ParseRuleSet(req)
	if err != nil {
		return plan{}, err
	}
	var (
		active    domain.RuleSetRecord
		manifests = map[domain.AppID]*domain.ManifestRecord{}
	)
	for _, rule := range rules {
		manifests[rule.On.App], manifests[rule.Call.App] = nil, nil
	}
	err = r.store.View(ctx, func(tx ReadTx) error {
		var err error
		if active, err = tx.ActiveRuleSet(ctx); err != nil {
			return err
		}
		for id := range manifests {
			if manifests[id], err = currentManifest(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return plan{}, err
	}

	out := plan{checked: map[domain.AppID]domain.Version{}}
	contracts := map[domain.AppID]*domain.Contract{}
	for id, m := range manifests {
		if m == nil {
			continue // CheckRule reports app_not_found
		}
		out.checked[id] = m.Version
		if contracts[id], err = r.contracts.get(m.Manifest); err != nil {
			return plan{}, err
		}
	}

	checks := map[domain.RuleID]domain.RuleCheck{}
	var invalid domain.InvalidRulesError
	for i, rule := range rules {
		check, err := domain.CheckRule(ctx, rule, contracts[rule.On.App], contracts[rule.Call.App])
		var bad *domain.InvalidRuleError
		switch {
		case errors.As(err, &bad):
			invalid.Problems = append(invalid.Problems, bad.At(fmt.Sprintf("/rules/%d/rule", i))...)
		case err != nil:
			return plan{}, err
		}
		checks[rule.ID] = check
		out.records = append(out.records, rule.RuleRecord)
	}
	if len(invalid.Problems) > 0 {
		return plan{}, &invalid
	}

	out.BasedOn = active.Revision
	out.Rules = domain.ClassifyRules(active.Rules, rules)
	for i, p := range out.Rules {
		out.Rules[i].Check = checks[p.ID]
	}
	slices.SortFunc(out.records, func(a, b domain.RuleRecord) int { return cmp.Compare(a.ID, b.ID) })
	return out, nil
}

// currentManifest returns an app's current manifest record, or nil for an
// app the hub doesn't have.
func currentManifest(ctx context.Context, tx ReadTx, id domain.AppID) (*domain.ManifestRecord, error) {
	app, err := tx.App(ctx, id)
	var notFound *domain.NotFoundError
	switch {
	case errors.As(err, &notFound):
		return nil, nil
	case err != nil:
		return nil, err
	}
	m, err := tx.Manifest(ctx, id, app.Current.String())
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// unchanged fails with domain.ErrContractsChanged unless every app is still
// at the version checked. A stored version never changes, so the version
// names the contract.
func unchanged(ctx context.Context, tx ReadTx, checked map[domain.AppID]domain.Version) error {
	for id, want := range checked {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		if app.Current.String() != want.String() {
			return domain.ErrContractsChanged
		}
	}
	return nil
}
