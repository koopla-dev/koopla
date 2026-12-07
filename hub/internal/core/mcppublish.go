package core

import (
	"context"
	"errors"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// mcpStep is what publishMCP did: the publish step's outcome, and the sync
// it makes for the API.
type mcpStep struct {
	publishStep
	sync domain.MCPSync
}

// publishMCP is §4's steps 3 to 5 of ADR-0025, inside an Update: it
// compares draft with its app's current manifest, without their versions,
// as canonical JSON. The same document only marks the app as seen, as a
// heartbeat does. Another one is published through the shared publish step
// as who, the hub when nil, at the version domain.NextVersion picks from
// the highest version the app has stored and the current version's
// comparison with draft. Picking it here, from what this transaction reads,
// means two syncs can't pick the same version.
func publishMCP(ctx context.Context, tx Tx, holds publishHolds, draft domain.MCPDraft, now time.Time,
	who *domain.Principal, ids *auditIDs,
) (mcpStep, error) {
	id := draft.Manifest.App
	out := mcpStep{sync: domain.MCPSync{
		App: id, Tools: draft.Tools, Skipped: draft.Translation.Skipped, Relaxed: draft.Translation.Relaxed,
	}}
	app, err := tx.App(ctx, id)
	var notFound *domain.NotFoundError
	switch {
	case errors.As(err, &notFound):
		return out.publish(ctx, tx, holds, draft, domain.NextVersion(nil, domain.CompatReport{}), now, who, ids)
	case err != nil:
		return mcpStep{}, err
	}
	current, err := tx.Manifest(ctx, id, app.Current.String())
	if err != nil {
		return mcpStep{}, err
	}
	out.sync.Previous = &current.Version
	same, err := draft.Manifest.WithVersion(current.Version)
	if err != nil {
		return mcpStep{}, err
	}
	if same.Digest == current.Digest {
		return out.seen(ctx, tx, holds, app, current, now)
	}

	before, err := holds.contracts.get(current.Manifest)
	if err != nil {
		return mcpStep{}, err
	}
	after, err := holds.contracts.get(draft.Manifest)
	if err != nil {
		return mcpStep{}, err
	}
	report, err := domain.CompareContracts(before, after, nil)
	if err != nil {
		return mcpStep{}, err
	}
	highest, err := highestVersion(ctx, tx, id)
	if err != nil {
		return mcpStep{}, err
	}
	return out.publish(ctx, tx, holds, draft, domain.NextVersion(&highest, report), now, who, ids)
}

// publish stores draft at version through the shared publish step.
func (s mcpStep) publish(ctx context.Context, tx Tx, holds publishHolds, draft domain.MCPDraft, version domain.Version,
	now time.Time, who *domain.Principal, ids *auditIDs,
) (mcpStep, error) {
	m, err := draft.Manifest.WithVersion(version)
	if err != nil {
		return mcpStep{}, err
	}
	s.publishStep, err = publish(ctx, tx, holds, m, now, who, ids)
	if err != nil {
		return mcpStep{}, err
	}
	s.sync.Outcome, s.sync.Version, s.sync.Rules = domain.MCPPublished, version, s.rules
	return s, nil
}

// seen marks an app whose tools gave its current manifest as seen, which
// ends its offline hold (ADR-0013 §5), and reports the rules that use it.
func (s mcpStep) seen(ctx context.Context, tx Tx, holds publishHolds, app domain.App, current domain.ManifestRecord,
	now time.Time,
) (mcpStep, error) {
	updated := app
	updated.LastSeen = now
	if err := tx.PutApp(ctx, updated); err != nil {
		return mcpStep{}, err
	}
	set, err := activeSet(ctx, tx, holds.ruleSets)
	if err != nil {
		return mcpStep{}, err
	}
	rules := domain.AppRules{Paused: []domain.PausedRule{}}
	if set != nil {
		rules.Using = len(set.using(app.ID))
	}
	s.out = Published{Record: current}
	s.reachable = app.Unreachable() && !updated.Unreachable()
	s.rules = rules
	s.sync.Outcome, s.sync.Version, s.sync.Rules = domain.MCPUnchanged, current.Version, rules
	return s, nil
}

// highestVersion returns the highest version app has stored.
func highestVersion(ctx context.Context, tx ReadTx, app domain.AppID) (domain.Version, error) {
	records, err := tx.Manifests(ctx, app)
	if err != nil {
		return domain.Version{}, err
	}
	var highest domain.Version
	for i, r := range records {
		if i == 0 || r.Version.Compare(highest) > 0 {
			highest = r.Version
		}
	}
	return highest, nil
}
