// Package core holds the hub's use cases. It declares the ports its adapters
// implement and depends only on domain (ADR-0005 §3, §4).
//
// Every use case takes the principal it acts for as the argument after ctx
// and authorises it before doing anything else (ADR-0007 §6).
package core

import (
	"cmp"
	"context"
	"errors"
	"io"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Registry registers apps and keeps every manifest version they publish.
type Registry struct {
	store  Store
	feed   *Feed
	now    func() time.Time
	random randomSource
	hooks  Hooks
	holds  publishHolds
}

// NewRegistry returns a registry on store that publishes changes to the app
// list on feed. now is the hub's clock; it returns UTC truncated to
// milliseconds. random draws audit entries' ids, as for NewAccess. hooks'
// Wake is called after a publish or a heartbeat makes an unreachable app
// reachable again, so its held deliveries go out (ADR-0013 §5), or a
// publish resumes a rule (ADR-0022 §4); Changed reports each event whose
// delivery a publish held or released.
func NewRegistry(store Store, feed *Feed, now func() time.Time, random io.Reader, hooks Hooks) *Registry {
	return &Registry{
		store: store, feed: feed, now: now, random: randomSource{random: random}, hooks: hooks,
		holds: publishHolds{contracts: newContracts(), ruleSets: &ruleSets{}},
	}
}

// Published is the outcome of a publish.
type Published struct {
	Record domain.ManifestRecord
	// Created is false when the same version and digest were already stored.
	Created bool
}

// AppStatus is an app with its current manifest and presence.
type AppStatus struct {
	App     domain.App
	Current domain.ManifestRecord
	Online  bool
	// Contract is set once the app has changed version: the check of its
	// current version (ADR-0022 §10).
	Contract *AppContract
}

// AppContract sums up an app's check: the version its current one was
// compared with, how many findings are breaking, and the rules its
// contract pauses now, sorted.
type AppContract struct {
	Against  domain.Version
	Breaking int
	Paused   []domain.RuleID
}

// Publish checks a manifest and stores it as a new version of its app. The
// app becomes current at that version and is marked as seen. When that
// created a record or changed the app's current version, it publishes
// TopicApps after the commit, and when the app was unreachable, it wakes
// the dispatcher (ADR-0013 §5). A new version is recorded in the audit log
// as contract.published, and TopicAudit follows (ADR-0019 §2).
//
// A publish that changes the app's current version compares it with the
// previous one, in the same transaction, and pauses the active rules a
// breaking change affects, resumes those it fixes and ends the pins it
// makes needless (ADR-0022 §3). TopicRules follows when a pause or a pin
// changed.
//
// who needs contracts:publish, checked before the manifest is parsed. Then
// it must act for the manifest's app, with actions:serve if it declares
// actions and events:publish if it declares events. Otherwise Publish fails
// with a *domain.ForbiddenError.
//
// A link may publish only its own apps' websocket manifests, and create up
// to domain.MaxLinkedApps: a *domain.LinkTransportError or a
// *domain.TooManyLinkedAppsError otherwise (ADR-0035 §3).
//
// Republishing a stored version with the same digest changes no record. With
// a different digest it fails with a *domain.VersionConflictError. An invalid
// manifest fails with a *domain.InvalidManifestError or domain.ErrNotJSON.
func (r *Registry) Publish(ctx context.Context, who domain.Principal, doc []byte) (Published, error) {
	if err := who.Require(domain.ScopeContractsPublish); err != nil {
		return Published{}, err
	}
	// Parse before the transaction, so checking schemas never holds the
	// write lock.
	m, err := domain.ParseManifest(doc)
	if err != nil {
		return Published{}, err
	}
	if err := who.AuthorizePublish(m); err != nil {
		return Published{}, err
	}
	now := r.now()
	// Update may run its function again, so the ids' seed is drawn first.
	ids, err := newAuditIDs(now, r.random.read)
	if err != nil {
		return Published{}, err
	}

	var step publishStep
	// A link publishing one of its apps is that app (ADR-0035 §12).
	acting := who.ActingAs(m.App)
	err = r.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		if err := checkLinkRoom(ctx, tx, who, m.App); err != nil {
			return err
		}
		var err error
		step, err = publish(ctx, tx, r.holds, m, now, &acting, ids)
		return err
	})
	if err != nil {
		return Published{}, err
	}
	step.notify(r.feed, r.hooks)
	if step.reachable {
		r.hooks.wake()
	}
	return step.out, nil
}

// publishStep is what publish did, for its caller to publish after the
// commit.
type publishStep struct {
	out Published
	// changed reports whether the app list changed: a new app, a new
	// record or another current version.
	changed bool
	// reachable reports whether the publish made an unreachable app
	// reachable again.
	reachable bool
	// audited reports whether it appended to the audit log.
	audited bool
	publishResult
}

// notify publishes TopicApps, TopicAudit and what the holds changed.
func (s publishStep) notify(feed *Feed, hooks Hooks) {
	if s.changed {
		feed.Publish(TopicApps)
	}
	if s.audited {
		feed.Publish(TopicAudit)
	}
	s.held.notify(feed, hooks)
}

// publish is the step Publish, Access.Pair and MCP's syncs and pairings
// share: it stores a parsed manifest as a new version of its app, makes it
// current and marks the app as seen. Then holds compare it with the
// previous version and pause, resume and unpin the rules that use the app
// (ADR-0022 §3). A new record is appended to the audit log as who's
// contract.published, the hub's when who is nil (ADR-0025 §5), then the
// holds' entries, with ids from ids. The caller publishes what the step
// reports after the commit.
func publish(ctx context.Context, tx Tx, holds publishHolds, m domain.Manifest, now time.Time, who *domain.Principal,
	ids *auditIDs,
) (publishStep, error) {
	var (
		notFound *domain.NotFoundError
		step     publishStep
		prev     *domain.ManifestRecord
	)
	app, err := tx.App(ctx, m.App)
	switch {
	case err == nil:
		step.changed = app.Current.String() != m.Version.String()
		rec, err := tx.Manifest(ctx, m.App, app.Current.String())
		if err != nil {
			return publishStep{}, err
		}
		prev = &rec
	case errors.As(err, &notFound):
		step.changed = true
	default:
		return publishStep{}, err
	}

	stored, err := tx.Manifest(ctx, m.App, m.Version.String())
	switch {
	case err == nil:
		if stored.Digest != m.Digest {
			return publishStep{}, &domain.VersionConflictError{App: m.App, Version: m.Version.String()}
		}
		step.out = Published{Record: stored}
	case errors.As(err, &notFound):
		step.out = Published{Record: domain.ManifestRecord{Manifest: m, PublishedAt: now}, Created: true}
		if err := tx.AddManifest(ctx, step.out.Record); err != nil {
			return publishStep{}, err
		}
	default:
		return publishStep{}, err
	}
	// UnreachedAt stays: the new LastSeen makes the app reachable. Kind
	// follows the version made current, and ConnectedAt stays: only a
	// session's open and close move it, and a session the new transport no
	// longer allows closes at its next check (ADR-0031 §3, §4).
	updated := domain.App{
		ID: m.App, Current: m.Version, LastSeen: now, UnreachedAt: app.UnreachedAt,
		Kind: m.Transport.Kind, ConnectedAt: app.ConnectedAt,
	}
	if err := tx.PutApp(ctx, updated); err != nil {
		return publishStep{}, err
	}
	head, err := tx.AuditHead(ctx)
	if err != nil {
		return publishStep{}, err
	}
	step.publishResult, err = holds.run(ctx, tx, published{
		prev: prev, next: step.out.Record, created: step.out.Created, who: who, now: now,
	}, ids)
	if err != nil {
		return publishStep{}, err
	}
	after, err := tx.AuditHead(ctx)
	if err != nil {
		return publishStep{}, err
	}
	step.audited = after.Seq != head.Seq
	step.changed = step.changed || step.out.Created || step.held.changed
	step.reachable = app.Unreachable() && !updated.Unreachable()
	return step, nil
}

// Heartbeat marks an app as seen. who must act for the app; no scope is
// needed, since every app has presence. It publishes nothing: the Monitor
// notices when that brings an app back online (ADR-0008 §3). When the app
// was unreachable, it wakes the dispatcher after the commit (ADR-0013 §5).
// It fails with a *domain.NotFoundError for an app that never published.
func (r *Registry) Heartbeat(ctx context.Context, who domain.Principal, id domain.AppID) error {
	if err := who.RequireApp(id); err != nil {
		return err
	}
	now := r.now()
	var released bool
	err := r.store.Update(ctx, func(tx Tx) error {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		updated := app
		updated.LastSeen = now
		released = app.Unreachable() && !updated.Unreachable()
		return tx.PutApp(ctx, updated)
	})
	if err != nil {
		return err
	}
	if released {
		r.hooks.wake()
	}
	return nil
}

// Apps returns every app, ordered by id. Only the operator reads the
// registry.
func (r *Registry) Apps(ctx context.Context, who domain.Principal) ([]AppStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	now := r.now()
	var out []AppStatus
	err := r.store.View(ctx, func(tx ReadTx) error {
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		pauses, err := tx.RulePauses(ctx)
		if err != nil {
			return err
		}
		out = make([]AppStatus, 0, len(apps))
		for _, app := range apps {
			status, err := appStatus(ctx, tx, app, pauses, now)
			if err != nil {
				return err
			}
			out = append(out, status)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// App returns one app. It fails with a *domain.NotFoundError for an app that
// never published. Only the operator reads the registry.
func (r *Registry) App(ctx context.Context, who domain.Principal, id domain.AppID) (AppStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return AppStatus{}, err
	}
	now := r.now()
	var out AppStatus
	err := r.store.View(ctx, func(tx ReadTx) error {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		pauses, err := tx.RulePauses(ctx)
		if err != nil {
			return err
		}
		out, err = appStatus(ctx, tx, app, pauses, now)
		return err
	})
	if err != nil {
		return AppStatus{}, err
	}
	return out, nil
}

// Manifests returns every version of an app: highest precedence first, then
// newest first. It fails with a *domain.NotFoundError for an unknown app.
// Only the operator reads the registry.
func (r *Registry) Manifests(ctx context.Context, who domain.Principal, id domain.AppID) ([]domain.ManifestRecord, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	var out []domain.ManifestRecord
	err := r.store.View(ctx, func(tx ReadTx) error {
		if _, err := tx.App(ctx, id); err != nil {
			return err
		}
		var err error
		out, err = tx.Manifests(ctx, id)
		return err
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, func(a, b domain.ManifestRecord) int {
		return cmp.Or(
			b.Version.Compare(a.Version),
			b.PublishedAt.Compare(a.PublishedAt),
			cmp.Compare(a.Version.String(), b.Version.String()),
		)
	})
	return out, nil
}

// Manifest returns one version of an app, looked up by its exact text. It
// fails with a *domain.NotFoundError whose Version is empty for an unknown
// app, and set for an unknown version of a known app. Only the operator
// reads the registry.
func (r *Registry) Manifest(ctx context.Context, who domain.Principal, id domain.AppID, version string) (domain.ManifestRecord, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.ManifestRecord{}, err
	}
	var out domain.ManifestRecord
	err := r.store.View(ctx, func(tx ReadTx) error {
		if _, err := tx.App(ctx, id); err != nil {
			return err
		}
		var err error
		out, err = tx.Manifest(ctx, id, version)
		return err
	})
	if err != nil {
		return domain.ManifestRecord{}, err
	}
	return out, nil
}

func appStatus(ctx context.Context, tx ReadTx, app domain.App, pauses []domain.RulePause, now time.Time) (AppStatus, error) {
	current, err := tx.Manifest(ctx, app.ID, app.Current.String())
	if err != nil {
		return AppStatus{}, err
	}
	out := AppStatus{App: app, Current: current, Online: app.Online(now)}
	check, err := tx.AppCheck(ctx, app.ID)
	if err != nil || !check.Checked() {
		return out, err
	}
	out.Contract = &AppContract{Against: check.Against, Breaking: domain.BreakingCount(check.Report), Paused: []domain.RuleID{}}
	for _, p := range pauses {
		if p.Cause == domain.PauseContract && p.App == app.ID {
			out.Contract.Paused = append(out.Contract.Paused, p.Rule)
		}
	}
	slices.Sort(out.Contract.Paused)
	return out, nil
}

// Check returns the check of an app's current version: the version it was
// compared with and the report, with the rules that used each change when
// it was published (ADR-0022 §3). An app that never changed version has no
// Against and an empty report. It fails with a *domain.NotFoundError for
// an app that never published. Only the operator reads it.
func (r *Registry) Check(ctx context.Context, who domain.Principal, id domain.AppID) (domain.AppCheck, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.AppCheck{}, err
	}
	var out domain.AppCheck
	err := r.store.View(ctx, func(tx ReadTx) error {
		var err error
		out, err = tx.AppCheck(ctx, id)
		return err
	})
	return out, err
}

// Compare compares two stored versions of an app with the active rules that
// use it (ADR-0020 §2, ADR-0023 §2): from is the report's before and to its
// after, in either order, and from equal to to gives an empty report. Pins
// and pauses don't change it. It fails with a *domain.NotFoundError for an
// unknown app or version. Only the operator reads it.
//
// One View reads both versions and the active set; the compare runs after
// it, so no read transaction is held while it computes.
func (r *Registry) Compare(ctx context.Context, who domain.Principal, id domain.AppID, from, to string) (domain.ContractComparison, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.ContractComparison{}, err
	}
	var (
		before, after domain.ManifestRecord
		set           *compiledSet
	)
	err := r.store.View(ctx, func(tx ReadTx) error {
		if _, err := tx.App(ctx, id); err != nil {
			return err
		}
		var err error
		if before, err = tx.Manifest(ctx, id, from); err != nil {
			return err
		}
		if after, err = tx.Manifest(ctx, id, to); err != nil {
			return err
		}
		set, err = activeSet(ctx, tx, r.holds.ruleSets)
		return err
	})
	if err != nil {
		return domain.ContractComparison{}, err
	}

	out := domain.ContractComparison{App: id, From: before.Version, To: after.Version}
	var using []domain.Rule
	if set != nil {
		out.Revision, using = set.revision, set.using(id)
	}
	b, err := r.holds.contracts.get(before.Manifest)
	if err != nil {
		return domain.ContractComparison{}, err
	}
	a, err := r.holds.contracts.get(after.Manifest)
	if err != nil {
		return domain.ContractComparison{}, err
	}
	if out.Report, err = domain.CompareContracts(b, a, using); err != nil {
		return domain.ContractComparison{}, err
	}
	return out, nil
}
