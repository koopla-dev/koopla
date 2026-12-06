package core

import (
	"context"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Store keeps the hub's state. Adapters implement it (ADR-0005 §4):
//
//   - Update transactions are serialisable. An adapter may retry fn after a
//     serialisation failure, so fn reads and writes only through its Tx and
//     has no other side effects.
//   - A lookup that finds nothing returns a *domain.NotFoundError. Any other
//     failure is the adapter's own error, which callers treat as internal.
//   - fn must not keep its transaction after it returns.
type Store interface {
	// View runs fn in a read-only transaction that sees one consistent
	// snapshot.
	View(ctx context.Context, fn func(ReadTx) error) error
	// Update runs fn in a read-write transaction. Its writes commit together
	// if fn returns nil, and are rolled back otherwise.
	Update(ctx context.Context, fn func(Tx) error) error
	Close() error
}

// ReadTx reads the hub's state inside a transaction.
type ReadTx interface {
	App(ctx context.Context, id domain.AppID) (domain.App, error)
	// Apps returns every app, ordered by id.
	Apps(ctx context.Context) ([]domain.App, error)
	Manifest(ctx context.Context, id domain.AppID, version string) (domain.ManifestRecord, error)
	// Manifests returns every version of an app, in any order.
	Manifests(ctx context.Context, id domain.AppID) ([]domain.ManifestRecord, error)
}

// Tx reads and writes the hub's state inside a transaction.
type Tx interface {
	ReadTx
	// PutApp inserts the app or replaces it.
	PutApp(ctx context.Context, app domain.App) error
	// AddManifest stores a new version of an app.
	AddManifest(ctx context.Context, m domain.ManifestRecord) error
}
