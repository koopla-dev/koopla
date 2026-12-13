package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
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
	random    randomSource
	hooks     Hooks
	contracts *contracts
}

// NewRules returns Rules on store that publish TopicRules on feed after an
// apply that changed the set, or a change to a rule's pauses or pins. now
// and random are as for NewAccess: random draws audit entries' ids. hooks
// are as for NewRegistry, for the deliveries a resume releases.
func NewRules(store Store, feed *Feed, now func() time.Time, random io.Reader, hooks Hooks) *Rules {
	return &Rules{
		store: store, feed: feed, now: now, random: randomSource{random: random}, hooks: hooks, contracts: newContracts(),
	}
}

// Active returns the active rule set: revision 0 with no rules when none
// was ever applied. Only the operator reads it.
func (r *Rules) Active(ctx context.Context, who domain.Principal) (domain.RuleSetRecord, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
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
	if err := who.RequireRole(domain.RoleViewer); err != nil {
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

// Plan checks every rule of req against the apps' contracts and compares
// the set with the active one. It stores nothing, and ignores req.BasedOn:
// the plan's BasedOn is the active revision. A req that restores a revision
// plans that revision's rules, and fails with a
// *domain.RevisionNotFoundError when the hub doesn't have it.
//
// Added and changed rules are checked against the apps' current manifests.
// Unchanged rules are checked against the contracts they are held to: the
// pinned version of a pinned app. An unchanged paused rule that fails
// doesn't refuse the set: its row has the problems, and it stays paused
// (ADR-0022 §8).
//
// Only the operator may plan; otherwise Plan fails with a
// *domain.ForbiddenError. A set with any other problem fails with a
// *domain.InvalidRulesError holding every problem, each pointing into req.
func (r *Rules) Plan(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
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
// entry in the same transaction, and Apply publishes TopicRules and
// TopicAudit after the commit. A restored set keeps its revision's commit (ADR-0017 §4).
//
// In the same transaction, every draft whose rule and digest equal a rule
// of the new set is deleted: the apply landed it (ADR-0026 §2). Apply then
// publishes TopicRuleDrafts too.
//
// In the same transaction, a changed rule loses its contract pauses and
// its pins, and resumes when no pause is left, its paused deliveries
// released under the new revision. A removed rule loses its pauses and
// pins, and its paused deliveries fail as rule_removed (ADR-0022 §8).
func (r *Rules) Apply(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.RulePlan{}, err
	}
	p, err := r.plan(ctx, req)
	if err != nil {
		return domain.RulePlan{}, err
	}
	now := r.now()
	changed := p.Changed()
	// Update may run its function again, so the id is drawn first.
	auditID, err := r.random.auditID(now)
	if err != nil {
		return domain.RulePlan{}, err
	}

	ids, err := newAuditIDs(now, r.random.read)
	if err != nil {
		return domain.RulePlan{}, err
	}
	out := p.RulePlan
	var (
		h      held
		landed int
	)
	err = r.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		h, landed = held{}, 0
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
		entry, err := domain.NewRulesAuditEntry(auditID, who, out, p.commit, req.Restore, p.apps)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		if h, err = applyHolds(ctx, tx, who, now, ids, p); err != nil {
			return err
		}
		landed, err = tx.DeleteLandedDrafts(ctx, recordDigests(p.records))
		return err
	})
	if err != nil {
		return domain.RulePlan{}, err
	}
	if changed {
		r.feed.Publish(TopicRules)
		r.feed.Publish(TopicAudit)
		h.notify(r.feed, r.hooks)
	}
	if landed > 0 {
		r.feed.Publish(TopicRuleDrafts)
	}
	return out, nil
}

// recordDigests maps each rule to its digest.
func recordDigests(records []domain.RuleRecord) map[domain.RuleID]string {
	out := make(map[domain.RuleID]string, len(records))
	for _, rec := range records {
		out[rec.ID] = rec.Digest
	}
	return out
}

// applyHolds is Apply's part of ADR-0022 §8, after the new revision is
// stored: a changed rule loses its contract pauses and pins, and resumes
// when no pause is left; a removed rule loses its pauses and pins, and its
// paused deliveries fail. It writes one rule.resumed naming every rule the
// apply resumed, and one rule.unpinned per pin it ended.
func applyHolds(ctx context.Context, tx Tx, who domain.Principal, now time.Time, ids *auditIDs, p plan) (held, error) {
	w, err := newHoldWriter(ctx, tx, now)
	if err != nil {
		return held{}, err
	}
	type unpinned struct {
		pin   domain.RulePin
		cause domain.UnpinCause
	}
	var (
		resumed  []domain.RuleID
		released int
		ended    []unpinned
	)
	for _, pr := range p.Rules {
		switch pr.Change {
		case domain.RuleChanged:
			for _, pin := range w.pinsOf(pr.ID) {
				if err := w.unpin(ctx, pr.ID, pin.App); err != nil {
					return held{}, err
				}
				ended = append(ended, unpinned{pin, domain.UnpinChanged})
			}
			was := w.paused(pr.ID)
			for _, pause := range slices.Clone(w.pauses) {
				if pause.Rule != pr.ID || pause.Cause != domain.PauseContract {
					continue
				}
				_, n, err := w.endPause(ctx, pr.ID, pause.App)
				if err != nil {
					return held{}, err
				}
				released += n
			}
			if was && !w.paused(pr.ID) {
				resumed = append(resumed, pr.ID)
			}
		case domain.RuleRemoved:
			pins, err := w.drop(ctx, pr.ID)
			if err != nil {
				return held{}, err
			}
			for _, pin := range pins {
				ended = append(ended, unpinned{pin, domain.UnpinRemoved})
			}
		case domain.RuleAdded, domain.RuleUnchanged:
		}
	}
	if len(resumed) > 0 {
		entry, err := domain.NewResumedAuditEntry(ids.next(), now, &who, resumed, domain.ResumeChanged, released, p.ruleApps)
		if err != nil {
			return held{}, err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return held{}, err
		}
	}
	for _, u := range ended {
		entry, err := domain.NewUnpinnedAuditEntry(ids.next(), now, &who, u.pin, u.cause, p.ruleApps)
		if err != nil {
			return held{}, err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return held{}, err
		}
	}
	return w.held, nil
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
	// apps are the apps of the rules the plan adds, changes or removes,
	// for its audit entry, and ruleApps each rule's apps, active and new,
	// for the entries about pauses and pins.
	apps     []domain.AppID
	ruleApps domain.RuleApps
}

// planRead is what plan reads in one View.
type planRead struct {
	active   domain.RuleSetRecord
	activity map[domain.RuleID]domain.RuleActivity
	// current is each app's current manifest, nil for an app the hub
	// doesn't have.
	current map[domain.AppID]*domain.ManifestRecord
	pauses  []domain.RulePause
	pins    []domain.RulePin
	// pinned are the manifests pins name, by AppVersion.String.
	pinned map[string]domain.ManifestRecord
}

// read fills in what checking rules needs, in tx: the active set, the
// current manifest of every app in current, every pause and pin, and the
// manifests pins name.
func (in *planRead) read(ctx context.Context, tx ReadTx) error {
	var err error
	if in.active, err = tx.ActiveRuleSet(ctx); err != nil {
		return err
	}
	for id := range in.current {
		if in.current[id], err = currentManifest(ctx, tx, id); err != nil {
			return err
		}
	}
	if in.pauses, err = tx.RulePauses(ctx); err != nil {
		return err
	}
	if in.pins, err = tx.RulePins(ctx); err != nil {
		return err
	}
	for _, p := range in.pins {
		m, err := tx.Manifest(ctx, p.App, p.Version.String())
		if err != nil {
			return err
		}
		in.pinned[domain.AppVersion{App: p.App, Version: p.Version}.String()] = m
	}
	return nil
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
	in := planRead{current: map[domain.AppID]*domain.ManifestRecord{}, pinned: map[string]domain.ManifestRecord{}}
	for _, rule := range rules {
		in.current[rule.On.App], in.current[rule.Call.App] = nil, nil
	}
	err = r.store.View(ctx, func(tx ReadTx) error {
		var err error
		if in.activity, err = tx.RuleActivity(ctx); err != nil {
			return err
		}
		return in.read(ctx, tx)
	})
	if err != nil {
		return plan{}, err
	}

	out := plan{commit: req.Commit, checked: map[domain.AppID]domain.Version{}, ruleApps: domain.RuleApps{}}
	contracts := map[domain.AppID]*domain.Contract{}
	for id, m := range in.current {
		if m == nil {
			continue // CheckRule reports app_not_found
		}
		out.checked[id] = m.Version
		if contracts[id], err = r.contracts.get(m.Manifest); err != nil {
			return plan{}, err
		}
	}
	for _, rec := range in.active.Rules {
		on, call, err := rec.Apps()
		if err != nil {
			return plan{}, err
		}
		out.ruleApps[rec.ID] = []domain.AppID{on, call}
	}

	out.BasedOn = in.active.Revision
	out.Rules = domain.ClassifyRules(in.active.Rules, rules)
	changes := map[domain.RuleID]domain.RuleChange{}
	for _, p := range out.Rules {
		changes[p.ID] = p.Change
	}
	states := map[domain.RuleID]domain.RuleState{}
	for _, s := range domain.RuleStates(slices.Collect(maps.Keys(changes)), in.pauses, in.pins, nil) {
		states[s.Rule] = s
	}

	type checked struct {
		check domain.RuleCheck
		// failed holds an unchanged paused rule's problems.
		failed *domain.InvalidRuleError
	}
	checks := map[domain.RuleID]checked{}
	var invalid domain.InvalidRulesError
	for i, rule := range rules {
		out.ruleApps[rule.ID] = []domain.AppID{rule.On.App, rule.Call.App}
		state := states[rule.ID]
		from, to := contracts[rule.On.App], contracts[rule.Call.App]
		// An unchanged rule is checked against the contracts it is held
		// to; an added or changed one against the current ones.
		if changes[rule.ID] == domain.RuleUnchanged {
			if from, err = r.heldTo(in, state, rule.On.App, from); err != nil {
				return plan{}, err
			}
			if to, err = r.heldTo(in, state, rule.Call.App, to); err != nil {
				return plan{}, err
			}
		}
		check, err := domain.CheckRule(ctx, rule, from, to)
		var bad *domain.InvalidRuleError
		switch {
		case errors.As(err, &bad) && changes[rule.ID] == domain.RuleUnchanged && state.Paused():
			checks[rule.ID] = checked{failed: bad}
		case errors.As(err, &bad):
			invalid.Problems = append(invalid.Problems, bad.At(fmt.Sprintf("/rules/%d/rule", i))...)
		case err != nil:
			return plan{}, err
		default:
			checks[rule.ID] = checked{check: check}
		}
		out.records = append(out.records, rule.RuleRecord)
	}
	if len(invalid.Problems) > 0 {
		return plan{}, &invalid
	}

	for i, p := range out.Rules {
		c, state := checks[p.ID], states[p.ID]
		out.Rules[i].Check = c.check
		if c.failed != nil {
			out.Rules[i].Problems = c.failed.Problems
		}
		if p.Change != domain.RuleAdded {
			a := in.activity[p.ID]
			out.Rules[i].Activity = &a
		}
		manual := slices.ContainsFunc(state.Pauses, func(q domain.RulePause) bool { return q.Cause == domain.PauseManual })
		switch p.Change {
		case domain.RuleUnchanged:
			out.Rules[i].Paused = state.Paused()
			out.Rules[i].PausedBy = state.Pauses
			for _, pin := range state.Pins {
				out.Rules[i].Pinned = append(out.Rules[i].Pinned, pin.App)
			}
		case domain.RuleChanged:
			out.Rules[i].Paused = manual
			out.Rules[i].Resumes = state.Paused() && !manual
			if manual {
				out.Rules[i].PausedBy = slices.DeleteFunc(slices.Clone(state.Pauses), func(q domain.RulePause) bool { return q.Cause != domain.PauseManual })
			}
		case domain.RuleAdded, domain.RuleRemoved:
		}
	}
	slices.SortFunc(out.records, func(a, b domain.RuleRecord) int { return cmp.Compare(a.ID, b.ID) })
	if out.apps, err = domain.RuleSetApps(out.RulePlan, in.active.Rules, out.records); err != nil {
		return plan{}, err
	}
	return out, nil
}

// heldTo returns the contract a rule is held to at app: the pinned
// version's when it is pinned there, and current otherwise.
func (r *Rules) heldTo(in planRead, state domain.RuleState, app domain.AppID, current *domain.Contract) (*domain.Contract, error) {
	pin, ok := state.Pin(app)
	if !ok {
		return current, nil
	}
	return r.contracts.get(in.pinned[domain.AppVersion{App: pin.App, Version: pin.Version}.String()].Manifest)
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
