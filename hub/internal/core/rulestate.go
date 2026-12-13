package core

import (
	"context"
	"errors"
	"maps"
	"slices"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The operator's use cases for paused and pinned rules (ADR-0022 §9). A
// write publishes TopicRules, TopicAudit and TopicApps after its commit; one
// that changes nothing, such as pausing a paused rule, stores and publishes
// nothing.

// States returns every rule of the active set, by id, running or paused,
// with its pauses, pins and how many of its deliveries are paused. Only the
// operator reads it.
func (r *Rules) States(ctx context.Context, who domain.Principal) ([]domain.RuleState, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	var out []domain.RuleState
	err := r.store.View(ctx, func(tx ReadTx) error {
		active, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		ids := make([]domain.RuleID, len(active.Rules))
		for i, rec := range active.Rules {
			ids[i] = rec.ID
		}
		out, err = ruleStates(ctx, tx, ids)
		return err
	})
	return out, err
}

// ruleStates reads the states of the rules ids names.
func ruleStates(ctx context.Context, tx ReadTx, ids []domain.RuleID) ([]domain.RuleState, error) {
	pauses, err := tx.RulePauses(ctx)
	if err != nil {
		return nil, err
	}
	pins, err := tx.RulePins(ctx)
	if err != nil {
		return nil, err
	}
	activity, err := tx.RuleActivity(ctx)
	if err != nil {
		return nil, err
	}
	held := make(map[domain.RuleID]int, len(activity))
	for id, a := range activity {
		held[id] = a.Held
	}
	return domain.RuleStates(ids, pauses, pins, held), nil
}

// activeRule returns a rule of the active set, decoded, or a
// *domain.RuleNotFoundError naming the active revision.
func activeRule(ctx context.Context, tx ReadTx, id domain.RuleID) (domain.Rule, error) {
	revision, err := tx.RuleSetRevision(ctx)
	if err != nil {
		return domain.Rule{}, err
	}
	if revision == 0 {
		return domain.Rule{}, &domain.RuleNotFoundError{Revision: 0, ID: id}
	}
	rec, err := tx.Rule(ctx, revision, id)
	if err != nil {
		return domain.Rule{}, err
	}
	return domain.DecodeRule(rec)
}

// write is one of the use cases below: it reads and writes in tx through w,
// and returns whether it changed anything.
type holdWrite func(tx Tx, w *holdWriter, ids *auditIDs) (changed bool, err error)

// holdUpdate runs fn in an Update, then reads the rule's state there. It
// publishes what fn changed after the commit.
func (r *Rules) holdUpdate(ctx context.Context, rule domain.RuleID, fn holdWrite) (domain.RuleState, error) {
	now := r.now()
	ids, err := newAuditIDs(now, r.random.read)
	if err != nil {
		return domain.RuleState{}, err
	}
	var (
		state   domain.RuleState
		changed bool
		h       held
	)
	err = r.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		w, err := newHoldWriter(ctx, tx, now)
		if err != nil {
			return err
		}
		if changed, err = fn(tx, w, ids); err != nil {
			return err
		}
		h = w.held
		states, err := ruleStates(ctx, tx, []domain.RuleID{rule})
		if err != nil {
			return err
		}
		state = states[0]
		return nil
	})
	if err != nil {
		return domain.RuleState{}, err
	}
	if changed {
		h.notify(r.feed, r.hooks)
		r.feed.Publish(TopicRules)
		r.feed.Publish(TopicAudit)
		r.feed.Publish(TopicApps)
	}
	return state, nil
}

// Pause pauses a rule of the active set by hand: its pending deliveries
// wait as paused until it resumes (ADR-0022 §2). Pausing a rule paused by
// hand changes nothing. It fails with a *domain.RuleNotFoundError for a
// rule the active set doesn't have. Only the operator pauses rules.
func (r *Rules) Pause(ctx context.Context, who domain.Principal, id domain.RuleID) (domain.RuleState, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.RuleState{}, err
	}
	return r.holdUpdate(ctx, id, func(tx Tx, w *holdWriter, ids *auditIDs) (bool, error) {
		rule, err := activeRule(ctx, tx, id)
		if err != nil {
			return false, err
		}
		if _, ok := w.pauseAt(id, ""); ok {
			return false, nil
		}
		if err := w.pause(ctx, domain.RulePause{Rule: id, Cause: domain.PauseManual, At: w.now, By: who.Token}); err != nil {
			return false, err
		}
		entry, err := domain.NewManualPausedAuditEntry(ids.next(), w.now, who, id, ruleApps([]domain.Rule{rule}))
		if err != nil {
			return false, err
		}
		return true, appendAudit(ctx, tx, entry)
	})
}

// heldContracts reads what checking a rule against the contracts it is
// held to needs: each app's current manifest, or its pinned one, by the
// rule's on and call. pin, when set, replaces the rule's pin at its app.
// A nil manifest is an app the hub doesn't have.
type heldContracts struct {
	rule     domain.Rule
	from, to *domain.ManifestRecord
	// versions are the versions read, by app, which the write checks are
	// still the ones it would read.
	versions map[domain.AppID]string
}

func readHeld(ctx context.Context, tx ReadTx, rule domain.Rule, pins []domain.RulePin, pin *domain.RulePin) (heldContracts, error) {
	out := heldContracts{rule: rule, versions: map[domain.AppID]string{}}
	manifest := func(app domain.AppID) (*domain.ManifestRecord, error) {
		version := ""
		for _, p := range pins {
			if p.Rule == rule.ID && p.App == app {
				version = p.Version.String()
			}
		}
		if pin != nil && pin.App == app {
			version = pin.Version.String()
		}
		if version == "" {
			m, err := currentManifest(ctx, tx, app)
			if m != nil {
				out.versions[app] = m.Version.String()
			}
			return m, err
		}
		m, err := tx.Manifest(ctx, app, version)
		if err != nil {
			return nil, err
		}
		out.versions[app] = version
		return &m, nil
	}
	var err error
	if out.from, err = manifest(rule.On.App); err != nil {
		return heldContracts{}, err
	}
	if out.to, err = manifest(rule.Call.App); err != nil {
		return heldContracts{}, err
	}
	return out, nil
}

// check runs README §9's check of the rule against h's contracts, outside
// any transaction. It returns a *domain.RuleIncompatibleError when it
// fails.
func (r *Rules) check(ctx context.Context, h heldContracts) error {
	contract := func(m *domain.ManifestRecord) (*domain.Contract, error) {
		if m == nil {
			return nil, nil
		}
		return r.contracts.get(m.Manifest)
	}
	from, err := contract(h.from)
	if err != nil {
		return err
	}
	to, err := contract(h.to)
	if err != nil {
		return err
	}
	_, err = domain.CheckRule(ctx, h.rule, from, to)
	var bad *domain.InvalidRuleError
	if errors.As(err, &bad) {
		return &domain.RuleIncompatibleError{Rule: h.rule.ID, Problems: bad.Problems}
	}
	return err
}

// still fails with domain.ErrContractsChanged unless every app h read is
// still at the version it read: current, or pinned.
func (h heldContracts) still(ctx context.Context, tx ReadTx, pins []domain.RulePin, pin *domain.RulePin) error {
	again, err := readHeld(ctx, tx, h.rule, pins, pin)
	if err != nil {
		return err
	}
	if !maps.Equal(again.versions, h.versions) {
		return domain.ErrContractsChanged
	}
	return nil
}

// Resume resumes a paused rule of the active set, ending every pause, by
// hand or by contract, once README §9's check passes against the contracts
// the rule is held to (ADR-0022 §4). Its paused deliveries are released in
// the same transaction, and run with the rule as it is. Resuming a running
// rule changes nothing.
//
// It fails with a *domain.RuleNotFoundError for a rule the active set
// doesn't have, a *domain.RuleIncompatibleError when the check fails, and
// domain.ErrContractsChanged when a contract the check read changed before
// the write. Only the operator resumes rules.
func (r *Rules) Resume(ctx context.Context, who domain.Principal, id domain.RuleID) (domain.RuleState, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.RuleState{}, err
	}
	// The check runs JSONata, so it runs outside the Update.
	var (
		h     heldContracts
		state domain.RuleState
	)
	err := r.store.View(ctx, func(tx ReadTx) error {
		rule, err := activeRule(ctx, tx, id)
		if err != nil {
			return err
		}
		pins, err := tx.RulePins(ctx)
		if err != nil {
			return err
		}
		if h, err = readHeld(ctx, tx, rule, pins, nil); err != nil {
			return err
		}
		states, err := ruleStates(ctx, tx, []domain.RuleID{id})
		if err != nil {
			return err
		}
		state = states[0]
		return nil
	})
	if err != nil {
		return domain.RuleState{}, err
	}
	if !state.Paused() {
		return state, nil
	}
	if err := r.check(ctx, h); err != nil {
		return domain.RuleState{}, err
	}
	return r.holdUpdate(ctx, id, func(tx Tx, w *holdWriter, ids *auditIDs) (bool, error) {
		if _, err := activeRule(ctx, tx, id); err != nil {
			return false, err
		}
		if err := h.still(ctx, tx, w.pins, nil); err != nil {
			return false, err
		}
		if !w.paused(id) {
			return false, nil
		}
		released := 0
		for _, p := range slices.Clone(w.pauses) {
			if p.Rule != id {
				continue
			}
			_, n, err := w.endPause(ctx, id, p.App)
			if err != nil {
				return false, err
			}
			released += n
		}
		entry, err := domain.NewResumedAuditEntry(ids.next(), w.now, &who, []domain.RuleID{id}, domain.ResumeManual, released,
			ruleApps([]domain.Rule{h.rule}))
		if err != nil {
			return false, err
		}
		return true, appendAudit(ctx, tx, entry)
	})
}

// Pin holds a rule of the active set to a stored, earlier version of one
// app it uses (ADR-0022 §5). The rule must pass README §9's check against
// that version, with its other app at the version it is held to. A pin
// replaces the rule's earlier one at the app, and ends the app's pause of
// the rule: when no pause is left, the rule resumes. Pinning a rule to the
// version it is pinned to changes nothing.
//
// It fails with a *domain.RuleNotFoundError for a rule the active set
// doesn't have, a *domain.NotFoundError for an app or a version the hub
// doesn't have, a *domain.PinAppUnusedError for an app the rule doesn't
// use, a *domain.PinCurrentError for the app's current version, a
// *domain.RuleIncompatibleError when the check fails, and
// domain.ErrContractsChanged as Resume does. Only the operator pins rules.
func (r *Rules) Pin(ctx context.Context, who domain.Principal, id domain.RuleID, app domain.AppID, version string,
) (domain.RuleState, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.RuleState{}, err
	}
	var (
		h   heldContracts
		pin domain.RulePin
	)
	err := r.store.View(ctx, func(tx ReadTx) error {
		rule, err := activeRule(ctx, tx, id)
		if err != nil {
			return err
		}
		if pin, err = checkPin(ctx, tx, rule, app, version); err != nil {
			return err
		}
		pins, err := tx.RulePins(ctx)
		if err != nil {
			return err
		}
		h, err = readHeld(ctx, tx, rule, pins, &pin)
		return err
	})
	if err != nil {
		return domain.RuleState{}, err
	}
	if err := r.check(ctx, h); err != nil {
		return domain.RuleState{}, err
	}
	return r.holdUpdate(ctx, id, func(tx Tx, w *holdWriter, ids *auditIDs) (bool, error) {
		rule, err := activeRule(ctx, tx, id)
		if err != nil {
			return false, err
		}
		if _, err := checkPin(ctx, tx, rule, app, version); err != nil {
			return false, err
		}
		if err := h.still(ctx, tx, w.pins, &pin); err != nil {
			return false, err
		}
		var previous *domain.Version
		if p, ok := w.pinAt(id, app); ok {
			if p.Version.String() == pin.Version.String() {
				return false, nil
			}
			previous = &p.Version
		}
		pin.At, pin.By = w.now, who.Token
		if err := w.pin(ctx, pin); err != nil {
			return false, err
		}
		apps := ruleApps([]domain.Rule{rule})
		entries := []domain.AuditEntry{}
		e, err := domain.NewPinnedAuditEntry(ids.next(), w.now, who, pin, previous, apps)
		if err != nil {
			return false, err
		}
		entries = append(entries, e)
		resumed, released, err := w.endPause(ctx, id, app)
		if err != nil {
			return false, err
		}
		if resumed {
			e, err := domain.NewResumedAuditEntry(ids.next(), w.now, &who, []domain.RuleID{id}, domain.ResumePinned, released, apps)
			if err != nil {
				return false, err
			}
			entries = append(entries, e)
		}
		for _, e := range entries {
			if err := appendAudit(ctx, tx, e); err != nil {
				return false, err
			}
		}
		return true, nil
	})
}

// checkPin checks that rule may be pinned to version of app, and returns
// the pin, without its time and author.
func checkPin(ctx context.Context, tx ReadTx, rule domain.Rule, app domain.AppID, version string) (domain.RulePin, error) {
	if !rule.Uses(app) {
		return domain.RulePin{}, &domain.PinAppUnusedError{Rule: rule.ID, App: app}
	}
	current, err := tx.App(ctx, app)
	if err != nil {
		return domain.RulePin{}, err
	}
	m, err := tx.Manifest(ctx, app, version)
	if err != nil {
		return domain.RulePin{}, err
	}
	if current.Current.String() == m.Version.String() {
		return domain.RulePin{}, &domain.PinCurrentError{Rule: rule.ID, App: app, Version: m.Version}
	}
	return domain.RulePin{Rule: rule.ID, App: app, Version: m.Version}, nil
}

// Unpin ends a rule's pin at app (ADR-0022 §5). The hub then compares the
// rule from the pinned version to the app's current one, as a publish
// does: when a breaking change affects it, it pauses. Unpinning a rule that
// isn't pinned there changes nothing. It fails with a
// *domain.RuleNotFoundError for a rule the active set doesn't have. Only
// the operator unpins rules.
func (r *Rules) Unpin(ctx context.Context, who domain.Principal, id domain.RuleID, app domain.AppID) (domain.RuleState, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.RuleState{}, err
	}
	return r.holdUpdate(ctx, id, func(tx Tx, w *holdWriter, ids *auditIDs) (bool, error) {
		rule, err := activeRule(ctx, tx, id)
		if err != nil {
			return false, err
		}
		pin, ok := w.pinAt(id, app)
		if !ok {
			return false, nil
		}
		if err := w.unpin(ctx, id, app); err != nil {
			return false, err
		}
		apps := ruleApps([]domain.Rule{rule})
		entry, err := domain.NewUnpinnedAuditEntry(ids.next(), w.now, &who, pin, domain.UnpinDeleted, apps)
		if err != nil {
			return false, err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return false, err
		}

		// Compare from the pinned version, as §3 does for a publish.
		current, err := currentManifest(ctx, tx, app)
		if err != nil || current == nil {
			return true, err
		}
		after, err := r.contracts.get(current.Manifest)
		if err != nil {
			return true, err
		}
		version := func(v domain.Version) (*domain.Contract, error) {
			m, err := tx.Manifest(ctx, app, v.String())
			if err != nil {
				return nil, err
			}
			return r.contracts.get(m.Manifest)
		}
		outcome, err := domain.HoldChanges(pin.Version, after, []domain.Rule{rule}, w.pauses, nil, version, w.now)
		if err != nil {
			return true, err
		}
		for _, p := range outcome.Pause {
			if err := w.pause(ctx, p); err != nil {
				return true, err
			}
			entry, err := domain.NewContractPausedAuditEntry(ids.next(), w.now, []domain.RuleID{p.Rule}, app, p.Broken, p.Good, apps)
			if err != nil {
				return true, err
			}
			if err := appendAudit(ctx, tx, entry); err != nil {
				return true, err
			}
		}
		return true, nil
	})
}
