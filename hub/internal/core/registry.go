// Package core holds the hub's use cases. It declares the ports its adapters
// implement and depends only on domain (ADR-0005 §3, §4).
package core

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Registry registers apps and keeps every manifest version they publish.
type Registry struct {
	store Store
	feed  *Feed
	now   func() time.Time
}

// NewRegistry returns a registry on store that publishes changes to the app
// list on feed. now is the hub's clock; it returns UTC truncated to
// milliseconds.
func NewRegistry(store Store, feed *Feed, now func() time.Time) *Registry {
	return &Registry{store: store, feed: feed, now: now}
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
// TopicApps after the commit.
//
// Republishing a stored version with the same digest changes no record. With
// a different digest it fails with a *domain.VersionConflictError. An invalid
// manifest fails with a *domain.InvalidManifestError or domain.ErrNotJSON.
func (r *Registry) Publish(ctx context.Context, doc []byte) (Published, error) {
	// Parse before the transaction, so checking schemas never holds the
	// write lock.
	m, err := domain.ParseManifest(doc)
	if err != nil {
		return Published{}, err
	}
	now := r.now()

	var (
		out     Published
		changed bool
	)
	err = r.store.Update(ctx, func(tx Tx) error {
		app, err := tx.App(ctx, m.App)
		var notFound *domain.NotFoundError
		switch {
		case err == nil:
			changed = app.Current.String() != m.Version.String()
		case errors.As(err, &notFound):
			changed = true
		default:
			return err
		}

		stored, err := tx.Manifest(ctx, m.App, m.Version.String())
		switch {
		case err == nil:
			if stored.Digest != m.Digest {
				return &domain.VersionConflictError{App: m.App, Version: m.Version.String()}
			}
			out = Published{Record: stored}
		case errors.As(err, &notFound):
			out = Published{Record: domain.ManifestRecord{Manifest: m, PublishedAt: now}, Created: true}
			if err := tx.AddManifest(ctx, out.Record); err != nil {
				return err
			}
		default:
			return err
		}
		return tx.PutApp(ctx, domain.App{ID: m.App, Current: m.Version, LastSeen: now})
	})
	if err != nil {
		return Published{}, err
	}
	if changed || out.Created {
		r.feed.Publish(TopicApps)
	}
	return out, nil
}

// Heartbeat marks an app as seen. It publishes nothing: the Monitor notices
// when that brings an app back online (ADR-0007 §3). It fails with a
// *domain.NotFoundError for an app that never published.
func (r *Registry) Heartbeat(ctx context.Context, id domain.AppID) error {
	now := r.now()
	return r.store.Update(ctx, func(tx Tx) error {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		app.LastSeen = now
		return tx.PutApp(ctx, app)
	})
}

// Apps returns every app, ordered by id.
func (r *Registry) Apps(ctx context.Context) ([]AppStatus, error) {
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
// never published.
func (r *Registry) App(ctx context.Context, id domain.AppID) (AppStatus, error) {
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
func (r *Registry) Manifests(ctx context.Context, id domain.AppID) ([]domain.ManifestRecord, error) {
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
// app, and set for an unknown version of a known app.
func (r *Registry) Manifest(ctx context.Context, id domain.AppID, version string) (domain.ManifestRecord, error) {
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
