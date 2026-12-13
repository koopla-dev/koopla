package core

import (
	"context"
	"errors"
	"slices"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Preview runs a rule document, saved or not, against a recorded event or a
// sample of its event's schema (ADR-0026 §4). It checks the rule as Plan
// does, maps the payload with the same function intake applies, and checks
// the input against the action, so the preview is what routing would do.
// It stores nothing and sends nothing. Only the operator previews.
//
// A rule with problems isn't an error: they are the answer's Check.Problems,
// pointing into the rule. A rule that doesn't parse, or whose app or on
// event the hub doesn't have, has no Against and no Run.
//
// It fails with a *domain.EventNotFoundError for an event the hub doesn't
// have, a *domain.EventMismatchError for an event that isn't the rule's on,
// and an error matching domain.ErrSampleTooLarge when the event's schema
// can't be sampled.
func (r *Rules) Preview(ctx context.Context, who domain.Principal, req domain.RulePreviewRequest) (domain.RulePreview, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.RulePreview{}, err
	}
	rule, err := domain.ParseRule("", req.Document)
	var bad *domain.InvalidRuleError
	switch {
	case errors.As(err, &bad):
		return domain.RulePreview{Check: domain.PreviewCheck{Problems: bad.Problems}}, nil
	case err != nil:
		return domain.RulePreview{}, err
	}

	in := planRead{
		current: map[domain.AppID]*domain.ManifestRecord{rule.On.App: nil, rule.Call.App: nil},
		pinned:  map[string]domain.ManifestRecord{},
	}
	var event domain.EventRecord
	err = r.store.View(ctx, func(tx ReadTx) error {
		if err := in.read(ctx, tx); err != nil {
			return err
		}
		if req.Event == "" {
			return nil
		}
		var err error
		event, _, err = tx.Event(ctx, req.Event)
		return err
	})
	if err != nil {
		return domain.RulePreview{}, err
	}
	if req.Event != "" && (event.App != rule.On.App || event.Event != rule.On.Event) {
		return domain.RulePreview{}, &domain.EventMismatchError{
			Rule: rule.ID, Event: event.ID, Got: domain.EventAddress{App: event.App, Event: event.Event}, Want: rule.On,
		}
	}

	out := domain.RulePreview{Check: domain.PreviewCheck{Change: domain.RuleAdded}}
	if i := slices.IndexFunc(in.active.Rules, func(rec domain.RuleRecord) bool { return rec.ID == rule.ID }); i >= 0 {
		out.Check.Change = domain.RuleChanged
		if in.active.Rules[i].Digest == rule.Digest {
			out.Check.Change = domain.RuleUnchanged
		}
	}
	from, to, err := r.previewContracts(in, rule, out.Check.Change)
	if err != nil {
		return domain.RulePreview{}, err
	}
	check, err := domain.CheckRule(ctx, rule, from, to)
	switch {
	case errors.As(err, &bad):
		out.Check.Problems = bad.Problems
	case err != nil:
		return domain.RulePreview{}, err
	default:
		out.Check.Passed = &check
	}
	if from == nil || to == nil {
		return out, nil
	}
	if _, ok := slices.BinarySearch(from.Manifest().Events, rule.On.Event); !ok {
		return out, nil
	}

	against := &domain.PreviewPayload{Sample: req.Sample, Version: from.Manifest().Version}
	if req.Event != "" {
		against = &domain.PreviewPayload{
			Event: event.ID, ReceivedAt: event.ReceivedAt, Valid: len(event.Problems) == 0, Version: event.Version, Payload: event.Payload,
		}
	} else if against.Payload, err = from.Sample(rule.On.Event, req.Sample); err != nil {
		return domain.RulePreview{}, err
	}
	run, err := domain.RunPreview(ctx, rule, against.Payload, to)
	if err != nil {
		return domain.RulePreview{}, err
	}
	out.Against, out.Run = against, &run
	return out, nil
}

// previewContracts returns the contracts a previewed rule is checked
// against, as Plan picks them: an unchanged rule is held to its pins, and
// an added or changed one is checked against the apps' current versions. A
// nil contract is an app the hub doesn't have.
func (r *Rules) previewContracts(in planRead, rule domain.Rule, change domain.RuleChange) (from, to *domain.Contract, err error) {
	current := func(app domain.AppID) (*domain.Contract, error) {
		m := in.current[app]
		if m == nil {
			return nil, nil
		}
		return r.contracts.get(m.Manifest)
	}
	if from, err = current(rule.On.App); err != nil {
		return nil, nil, err
	}
	if to, err = current(rule.Call.App); err != nil {
		return nil, nil, err
	}
	if change != domain.RuleUnchanged {
		return from, to, nil
	}
	var state domain.RuleState
	if states := domain.RuleStates([]domain.RuleID{rule.ID}, in.pauses, in.pins, nil); len(states) == 1 {
		state = states[0]
	}
	if from, err = r.heldTo(in, state, rule.On.App, from); err != nil {
		return nil, nil, err
	}
	if to, err = r.heldTo(in, state, rule.Call.App, to); err != nil {
		return nil, nil, err
	}
	return from, to, nil
}

// Revisions returns, newest first, the revisions of the rule set that
// added, changed or removed the rule q names: none for a rule never
// applied. Only the operator reads them.
func (r *Rules) Revisions(ctx context.Context, who domain.Principal, q domain.RuleRevisionsQuery) ([]domain.RuleRevision, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	var out []domain.RuleRevision
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		out, err = tx.RuleRevisions(ctx, q.Rule, q.Limit)
		return err
	})
	return out, err
}
