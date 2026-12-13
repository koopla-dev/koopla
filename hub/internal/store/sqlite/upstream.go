package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The local hub's link to a team hub: its one upstream, the revoked link it
// remembers, the apps it shares and the outbox of their events
// (ADR-0035 §11, migrations/0020_links.sql).

func (r readTx) Upstream(ctx context.Context) (domain.UpstreamLink, bool, error) {
	var (
		u           domain.UpstreamLink
		link, token string
		createdAt   int64
	)
	err := r.tx.QueryRowContext(ctx, `SELECT hub, link, token, key_id, sealed, created_at FROM upstream WHERE id = 1`).
		Scan(&u.Hub, &link, &token, &u.KeyID, &u.Sealed, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.UpstreamLink{}, false, nil
	}
	if err != nil {
		return domain.UpstreamLink{}, false, fmt.Errorf("sqlite: upstream: %w", err)
	}
	u.Link, u.Token, u.CreatedAt = domain.LinkName(link), domain.TokenID(token), fromMillis(createdAt)
	return u, true, nil
}

func (r readTx) RevokedUpstream(ctx context.Context) (domain.RevokedLink, bool, error) {
	var (
		out       domain.RevokedLink
		link      string
		revokedAt int64
	)
	err := r.tx.QueryRowContext(ctx, `SELECT hub, link, revoked_at FROM upstream_revoked WHERE id = 1`).Scan(&out.Hub, &link, &revokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.RevokedLink{}, false, nil
	}
	if err != nil {
		return domain.RevokedLink{}, false, fmt.Errorf("sqlite: revoked upstream: %w", err)
	}
	out.Link, out.RevokedAt = domain.LinkName(link), fromMillis(revokedAt)
	return out, true, nil
}

func (r readTx) SharedApps(ctx context.Context) ([]domain.AppID, error) {
	rows, err := r.tx.QueryContext(ctx, `SELECT app FROM upstream_apps ORDER BY app`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: shared apps: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []domain.AppID{}
	for rows.Next() {
		var app string
		if err := rows.Scan(&app); err != nil {
			return nil, fmt.Errorf("sqlite: shared apps: %w", err)
		}
		out = append(out, domain.AppID(app))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: shared apps: %w", err)
	}
	return out, nil
}

func (r readTx) Shared(ctx context.Context, app domain.AppID) (bool, error) {
	var shared bool
	err := r.tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM upstream_apps WHERE app = ?)`, string(app)).Scan(&shared)
	if err != nil {
		return false, fmt.Errorf("sqlite: is %s shared: %w", app, err)
	}
	return shared, nil
}

func (r readTx) WaitingOutbox(ctx context.Context, limit int) ([]domain.OutboxItem, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+eventColumns+`, state, reason FROM events
		 JOIN (SELECT event AS item, state, reason FROM upstream_outbox WHERE state = 'waiting') ON item = events.id
		 ORDER BY received_at, id LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("sqlite: outbox: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.OutboxItem
	for rows.Next() {
		var (
			item   domain.OutboxItem
			state  string
			reason sql.NullString
		)
		item.Event, err = scanEvent(scanFunc(func(dest ...any) error {
			return rows.Scan(append(dest, &state, &reason)...)
		}))
		if err != nil {
			return nil, fmt.Errorf("sqlite: outbox: %w", err)
		}
		item.State, item.Reason = domain.OutboxState(state), reason.String
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: outbox: %w", err)
	}
	return out, nil
}

func (r readTx) OutboxCounts(ctx context.Context) (waiting, failed int, err error) {
	err = r.tx.QueryRowContext(ctx,
		`SELECT count(*) FILTER (WHERE state = 'waiting'), count(*) FILTER (WHERE state = 'failed') FROM upstream_outbox`).
		Scan(&waiting, &failed)
	if err != nil {
		return 0, 0, fmt.Errorf("sqlite: outbox counts: %w", err)
	}
	return waiting, failed, nil
}

func (w writeTx) PutUpstream(ctx context.Context, u domain.UpstreamLink) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO upstream (id, hub, link, token, key_id, sealed, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET hub = excluded.hub, link = excluded.link, token = excluded.token,
		   key_id = excluded.key_id, sealed = excluded.sealed, created_at = excluded.created_at`,
		u.Hub, string(u.Link), string(u.Token), u.KeyID, u.Sealed, u.CreatedAt.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: put upstream: %w", err)
	}
	return nil
}

func (w writeTx) DeleteUpstream(ctx context.Context) error {
	for _, stmt := range []string{`DELETE FROM upstream_outbox`, `DELETE FROM upstream_apps`, `DELETE FROM upstream`} {
		if _, err := w.tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("sqlite: delete upstream: %w", err)
		}
	}
	return nil
}

func (w writeTx) PutRevokedUpstream(ctx context.Context, r domain.RevokedLink) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO upstream_revoked (id, hub, link, revoked_at) VALUES (1, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET hub = excluded.hub, link = excluded.link, revoked_at = excluded.revoked_at`,
		r.Hub, string(r.Link), r.RevokedAt.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: put revoked upstream: %w", err)
	}
	return nil
}

func (w writeTx) DeleteRevokedUpstream(ctx context.Context) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM upstream_revoked`); err != nil {
		return fmt.Errorf("sqlite: delete revoked upstream: %w", err)
	}
	return nil
}

func (w writeTx) SetSharedApps(ctx context.Context, apps []domain.AppID) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM upstream_apps`); err != nil {
		return fmt.Errorf("sqlite: set shared apps: %w", err)
	}
	for _, app := range apps {
		if _, err := w.tx.ExecContext(ctx, `INSERT INTO upstream_apps (app) VALUES (?)`, string(app)); err != nil {
			return fmt.Errorf("sqlite: share %s: %w", app, err)
		}
	}
	return nil
}

func (w writeTx) AddOutboxItem(ctx context.Context, event domain.EventID) error {
	if _, err := w.tx.ExecContext(ctx, `INSERT INTO upstream_outbox (event, state) VALUES (?, 'waiting')`, string(event)); err != nil {
		return fmt.Errorf("sqlite: add %s to the outbox: %w", event, err)
	}
	return nil
}

func (w writeTx) DeleteOutboxItem(ctx context.Context, event domain.EventID) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM upstream_outbox WHERE event = ?`, string(event)); err != nil {
		return fmt.Errorf("sqlite: delete %s from the outbox: %w", event, err)
	}
	return nil
}

func (w writeTx) FailOutboxItem(ctx context.Context, event domain.EventID, reason string) error {
	_, err := w.tx.ExecContext(ctx, `UPDATE upstream_outbox SET state = 'failed', reason = ? WHERE event = ?`, reason, string(event))
	if err != nil {
		return fmt.Errorf("sqlite: fail %s in the outbox: %w", event, err)
	}
	return nil
}

func (w writeTx) ExpireOutbox(ctx context.Context, receivedBefore time.Time) (int, error) {
	res, err := w.tx.ExecContext(ctx,
		`UPDATE upstream_outbox SET state = 'failed', reason = 'expired'
		 WHERE state = 'waiting' AND event IN (SELECT id FROM events WHERE received_at < ?)`, receivedBefore.UnixMilli())
	if err != nil {
		return 0, fmt.Errorf("sqlite: expire the outbox: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("sqlite: expire the outbox: %w", err)
	}
	return int(n), nil
}

func (w writeTx) DropWaitingOutbox(ctx context.Context) (int, error) {
	res, err := w.tx.ExecContext(ctx, `DELETE FROM upstream_outbox WHERE state = 'waiting'`)
	if err != nil {
		return 0, fmt.Errorf("sqlite: drop the outbox: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("sqlite: drop the outbox: %w", err)
	}
	return int(n), nil
}

// scanFunc is a scanner made of a function.
type scanFunc func(dest ...any) error

func (f scanFunc) Scan(dest ...any) error { return f(dest...) }
