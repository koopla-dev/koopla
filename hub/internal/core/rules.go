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

// Rules reads, plans, applies and restores the hub's rule set (ADR-0010
// §6, ADR-0017 §4), and logs each change in the audit log. It is safe for
// concurrent use.
type Rules struct {
	store     Store
	feed      *Feed
	now       func() time.Time
	random    io.Reader
	randomMu  sync.Mutex
	contracts *contracts
}

// NewRules returns Rules on store that publish TopicRules on feed after an
// apply that changed the set. now and random are as for NewAccess: random
// draws audit entries' ids.
func NewRules(store Store, feed *Feed, now func() time.Time, random io.Reader) *Rules {
	return &Rules{store: store, feed: feed, now: now, random: random, contracts: newContracts()}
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

// Revision returns one revision of the rule set, which need not be the
// active one: revision 0 is the empty set. It fails with a
// *domain.RevisionNotFoundError for a revision the hub doesn't have. Only
// the operator reads it.
func (r *Rules) Revision(ctx context.Context, who domain.Principal, revision int) (domain.RuleSetRecord, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.RuleSetRecord{}, err
	}
	var out domain.RuleSetRecord
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		out, err = tx.RuleSet(ctx, revision)
		return err
	})
	return out, err
}

// Plan checks every rule of req against the apps' current manifests and
// compares the set with the active one. It stores nothing, and ignores
// req.BasedOn: the plan's BasedOn is the active revision. A req that
// restores a revision plans that revision's rules, and fails with a
// *domain.RevisionNotFoundError when the hub doesn't have it.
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
// set that changes something is stored as the next revision, with one audit
// entry in the same transaction, and Apply publishes TopicRules after the
// commit. A restored set keeps its revision's commit (ADR-0017 §4).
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
	// Update may run its function again, so the id is drawn first.
	auditID, err := r.auditID(now)
	if err != nil {
		return domain.RulePlan{}, err
	}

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
		err = tx.AddRuleSet(ctx, domain.RuleSetRecord{
			Revision: out.Revision, AppliedAt: now, AppliedBy: who.Token, Commit: p.commit, Rules: p.records,
		})
		if err != nil {
			return err
		}
		entry, err := domain.NewRulesAuditEntry(auditID, who, out, p.commit, req.Restore)
		if err != nil {
			return err
		}
		return tx.AddAuditEntry(ctx, entry)
	})
	if err != nil {
		return domain.RulePlan{}, err
	}
	if changed {
		r.feed.Publish(TopicRules)
	}
	return out, nil
}

// auditID draws the id of an audit entry made at now.
func (r *Rules) auditID(now time.Time) (domain.AuditID, error) {
	r.randomMu.Lock()
	defer r.randomMu.Unlock()
	var b [domain.AuditRandomBytes]byte
	if _, err := io.ReadFull(r.random, b[:]); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return domain.NewAuditID(now, b), nil
}

// plan is a plan with what Apply needs to store it.
type plan struct {
	domain.RulePlan
	// commit is what the new revision records: the request's, or the
	// restored revision's.
	commit string
	// checked holds the current manifest version of every app the rules
	// name. A plan without problems has every app.
	checked map[domain.AppID]domain.Version
	records []domain.RuleRecord // sorted by id
}

func (r *Rules) plan(ctx context.Context, req domain.RuleSetRequest) (plan, error) {
	req, err := r.resolve(ctx, req)
	if err != nil {
		return plan{}, err
	}
	rules, err := domain.ParseRuleSet(req)
	if err != nil {
		return plan{}, err
	}
	var (
		active    domain.RuleSetRecord
		activity  map[domain.RuleID]domain.RuleActivity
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
		if activity, err = tx.RuleActivity(ctx); err != nil {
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

	out := plan{commit: req.Commit, checked: map[domain.AppID]domain.Version{}}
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
		if p.Change != domain.RuleAdded {
			a := activity[p.ID]
			out.Rules[i].Activity = &a
		}
	}
	slices.SortFunc(out.records, func(a, b domain.RuleRecord) int { return cmp.Compare(a.ID, b.ID) })
	return out, nil
}

// resolve turns a request that restores a revision into that revision's
// rules and commit, read in their own View: a stored revision never
// changes. Any other request comes back as it is.
func (r *Rules) resolve(ctx context.Context, req domain.RuleSetRequest) (domain.RuleSetRequest, error) {
	if req.Restore == nil {
		return req, nil
	}
	var set domain.RuleSetRecord
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		set, err = tx.RuleSet(ctx, *req.Restore)
		return err
	})
	if err != nil {
		return domain.RuleSetRequest{}, err
	}
	req.Commit, req.Rules = set.Commit, make([]domain.RuleSource, len(set.Rules))
	for i, rec := range set.Rules {
		req.Rules[i] = domain.RuleSource{Source: rec.Source, Document: rec.Document}
	}
	return req, nil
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
