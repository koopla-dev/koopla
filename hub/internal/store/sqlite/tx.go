package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// appColumns are an app's stored columns, which PutApp writes.
const appColumns = `app, current_version, last_seen_at, unreached_at, kind, connected_at`

// appSelect is what scanApp reads: the stored columns, then first_seen_at,
// computed from the app's manifests through their primary key (ADR-0012
// §3). The foreign key on current_version means every app has a manifest.
const appSelect = appColumns + `,
	(SELECT MIN(published_at) FROM manifests WHERE manifests.app = apps.app) AS first_seen_at`

type readTx struct{ tx *sql.Tx }

type writeTx struct{ readTx }

var (
	_ core.ReadTx = readTx{}
	_ core.Tx     = writeTx{}
)

func (r readTx) App(ctx context.Context, id domain.AppID) (domain.App, error) {
	row := r.tx.QueryRowContext(ctx,
		`SELECT `+appSelect+` FROM apps WHERE app = ?`, string(id))
	app, err := scanApp(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.App{}, &domain.NotFoundError{App: id}
	}
	if err != nil {
		return domain.App{}, fmt.Errorf("sqlite: app %s: %w", id, err)
	}
	return app, nil
}

func (r readTx) Apps(ctx context.Context) ([]domain.App, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+appSelect+` FROM apps ORDER BY app`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: apps: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.App
	for rows.Next() {
		app, err := scanApp(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: apps: %w", err)
		}
		out = append(out, app)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: apps: %w", err)
	}
	return out, nil
}

func (r readTx) Manifest(ctx context.Context, id domain.AppID, version string) (domain.ManifestRecord, error) {
	row := r.tx.QueryRowContext(ctx,
		`SELECT document, published_at FROM manifests WHERE app = ? AND version = ?`, string(id), version)
	m, err := scanManifest(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ManifestRecord{}, &domain.NotFoundError{App: id, Version: version}
	}
	if err != nil {
		return domain.ManifestRecord{}, fmt.Errorf("sqlite: manifest %s %s: %w", id, version, err)
	}
	return m, nil
}

func (r readTx) Manifests(ctx context.Context, id domain.AppID) ([]domain.ManifestRecord, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT document, published_at FROM manifests WHERE app = ?`, string(id))
	if err != nil {
		return nil, fmt.Errorf("sqlite: manifests of %s: %w", id, err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.ManifestRecord
	for rows.Next() {
		m, err := scanManifest(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: manifests of %s: %w", id, err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: manifests of %s: %w", id, err)
	}
	return out, nil
}

func (w writeTx) PutApp(ctx context.Context, app domain.App) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO apps (`+appColumns+`) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (app) DO UPDATE SET
		   current_version = excluded.current_version,
		   last_seen_at = excluded.last_seen_at,
		   unreached_at = excluded.unreached_at,
		   kind = excluded.kind,
		   connected_at = excluded.connected_at`,
		string(app.ID), app.Current.String(), app.LastSeen.UnixMilli(), nullMillis(app.UnreachedAt),
		string(kindOrHTTP(app.Kind)), nullMillis(app.ConnectedAt))
	if err != nil {
		return fmt.Errorf("sqlite: put app %s: %w", app.ID, err)
	}
	return nil
}

// kindOrHTTP stores an app whose kind was never set as http, the column's
// default.
func kindOrHTTP(k domain.TransportKind) domain.TransportKind {
	if k == "" {
		return domain.TransportHTTP
	}
	return k
}

// ClearSessions forgets every app's sessions: none survives a restart
// (ADR-0031 §3).
func (w writeTx) ClearSessions(ctx context.Context) error {
	if _, err := w.tx.ExecContext(ctx, `UPDATE apps SET connected_at = NULL WHERE connected_at IS NOT NULL`); err != nil {
		return fmt.Errorf("sqlite: clear sessions: %w", err)
	}
	return nil
}

func (w writeTx) AddManifest(ctx context.Context, m domain.ManifestRecord) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES (?, ?, ?, ?, ?)`,
		string(m.App), m.Version.String(), m.Digest, string(m.Document), m.PublishedAt.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: add manifest %s %s: %w", m.App, m.Version, err)
	}
	return nil
}

type scanner interface{ Scan(dest ...any) error }

func scanApp(s scanner) (domain.App, error) {
	var (
		id, current string
		lastSeen    int64
		unreachedAt sql.NullInt64
		kind        string
		connectedAt sql.NullInt64
		firstSeen   int64
	)
	if err := s.Scan(&id, &current, &lastSeen, &unreachedAt, &kind, &connectedAt, &firstSeen); err != nil {
		return domain.App{}, err
	}
	version, err := domain.ParseVersion(current)
	if err != nil {
		return domain.App{}, fmt.Errorf("current version: %w", err)
	}
	return domain.App{
		ID:          domain.AppID(id),
		Current:     version,
		LastSeen:    fromMillis(lastSeen),
		UnreachedAt: fromNullMillis(unreachedAt),
		Kind:        domain.TransportKind(kind),
		ConnectedAt: fromNullMillis(connectedAt),
		FirstSeen:   fromMillis(firstSeen),
	}, nil
}

func scanManifest(s scanner) (domain.ManifestRecord, error) {
	var (
		document    string
		publishedAt int64
	)
	if err := s.Scan(&document, &publishedAt); err != nil {
		return domain.ManifestRecord{}, err
	}
	m, err := domain.DecodeManifest([]byte(document))
	if err != nil {
		return domain.ManifestRecord{}, err
	}
	return domain.ManifestRecord{Manifest: m, PublishedAt: fromMillis(publishedAt)}, nil
}

func fromMillis(ms int64) time.Time { return time.UnixMilli(ms).UTC() }
