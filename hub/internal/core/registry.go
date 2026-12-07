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
	wake   func()
}

// NewRegistry returns a registry on store that publishes changes to the app
// list on feed. now is the hub's clock; it returns UTC truncated to
// milliseconds. random draws audit entries' ids, as for NewAccess. wake is
// called after a publish or a heartbeat makes an unreachable app reachable
// again, so its held deliveries go out (ADR-0013 §5); cmd passes
// Dispatcher.Notify. It must not block.
func NewRegistry(store Store, feed *Feed, now func() time.Time, random io.Reader, wake func()) *Registry {
	return &Registry{store: store, feed: feed, now: now, random: randomSource{random: random}, wake: wake}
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
}

// Publish checks a manifest and stores it as a new version of its app. The
// app becomes current at that version and is marked as seen. When that
// created a record or changed the app's current version, it publishes
// TopicApps after the commit, and when the app was unreachable, it wakes
// the dispatcher (ADR-0013 §5). A new version is recorded in the audit log
// as contract.published, and TopicAudit follows (ADR-0019 §2).
//
// who needs contracts:publish, checked before the manifest is parsed. Then
// it must act for the manifest's app, with actions:serve if it declares
// actions and events:publish if it declares events. Otherwise Publish fails
// with a *domain.ForbiddenError.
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
	// Update may run its function again, so the id is drawn first.
	auditID, err := r.random.auditID(now)
	if err != nil {
		return Published{}, err
	}

	var (
		out               Published
		changed, released bool
	)
	err = r.store.Update(ctx, func(tx Tx) error {
		var err error
		out, changed, released, err = publish(ctx, tx, m, now, who, auditID)
		return err
	})
	if err != nil {
		return Published{}, err
	}
	if changed {
		r.feed.Publish(TopicApps)
	}
	if out.Created {
		r.feed.Publish(TopicAudit)
	}
	if released {
		r.wake()
	}
	return out, nil
}

// publish is the step Publish and Access.Pair share: it stores a parsed
// manifest as a new version of its app, makes it current and marks the app
// as seen. changed reports whether the app list changed: a new app, a new
// record or another current version. The caller publishes TopicApps for it
// after the commit. released reports whether the app was unreachable, so
// the caller can wake the dispatcher. A new record is appended to the audit
// log as who's contract.published, with the id auditID; the caller
// publishes TopicAudit for it.
func publish(ctx context.Context, tx Tx, m domain.Manifest, now time.Time, who domain.Principal, auditID domain.AuditID,
) (out Published, changed, released bool, err error) {
	var notFound *domain.NotFoundError
	app, err := tx.App(ctx, m.App)
	switch {
	case err == nil:
		changed = app.Current.String() != m.Version.String()
	case errors.As(err, &notFound):
		changed = true
	default:
		return Published{}, false, false, err
	}

	stored, err := tx.Manifest(ctx, m.App, m.Version.String())
	switch {
	case err == nil:
		if stored.Digest != m.Digest {
			return Published{}, false, false, &domain.VersionConflictError{App: m.App, Version: m.Version.String()}
		}
		out = Published{Record: stored}
	case errors.As(err, &notFound):
		out = Published{Record: domain.ManifestRecord{Manifest: m, PublishedAt: now}, Created: true}
		if err := tx.AddManifest(ctx, out.Record); err != nil {
			return Published{}, false, false, err
		}
		var previous *domain.Version
		if app.ID != "" {
			previous = &app.Current
		}
		entry, err := domain.NewContractPublishedAuditEntry(auditID, now, who, m.App, m.Version, previous)
		if err != nil {
			return Published{}, false, false, err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return Published{}, false, false, err
		}
	default:
		return Published{}, false, false, err
	}
	// UnreachedAt stays: the new LastSeen makes the app reachable.
	updated := domain.App{ID: m.App, Current: m.Version, LastSeen: now, UnreachedAt: app.UnreachedAt}
	if err := tx.PutApp(ctx, updated); err != nil {
		return Published{}, false, false, err
	}
	return out, changed || out.Created, app.Unreachable() && !updated.Unreachable(), nil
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
		r.wake()
	}
	return nil
}

// Apps returns every app, ordered by id. Only the operator reads the
// registry.
func (r *Registry) Apps(ctx context.Context, who domain.Principal) ([]AppStatus, error) {
	if err := who.RequireOperator(); err != nil {
		return nil, err
	}
	now := r.now()
	var out []AppStatus
	err := r.store.View(ctx, func(tx ReadTx) error {
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		out = make([]AppStatus, 0, len(apps))
		for _, app := range apps {
			status, err := appStatus(ctx, tx, app, now)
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
	if err := who.RequireOperator(); err != nil {
		return AppStatus{}, err
	}
	now := r.now()
	var out AppStatus
	err := r.store.View(ctx, func(tx ReadTx) error {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		out, err = appStatus(ctx, tx, app, now)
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
	if err := who.RequireOperator(); err != nil {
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
	if err := who.RequireOperator(); err != nil {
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

func appStatus(ctx context.Context, tx ReadTx, app domain.App, now time.Time) (AppStatus, error) {
	current, err := tx.Manifest(ctx, app.ID, app.Current.String())
	if err != nil {
		return AppStatus{}, err
	}
	return AppStatus{App: app, Current: current, Online: app.Online(now)}, nil
}
