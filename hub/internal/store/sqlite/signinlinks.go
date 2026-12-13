package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Sign-in links (ADR-0036 §9, migrations/0019_sign_in_links.sql).

func (r readTx) SignInLinkByHash(ctx context.Context, hash string) (domain.SignInLink, error) {
	var (
		createdAt, expiresAt int64
		usedAt               sql.NullInt64
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT created_at, expires_at, used_at FROM sign_in_links WHERE hash = ?`, hash,
	).Scan(&createdAt, &expiresAt, &usedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.SignInLink{}, &domain.SignInLinkNotFoundError{}
	}
	if err != nil {
		return domain.SignInLink{}, fmt.Errorf("sqlite: sign-in link by hash: %w", err)
	}
	return domain.SignInLink{
		Hash:      hash,
		CreatedAt: fromMillis(createdAt),
		ExpiresAt: fromMillis(expiresAt),
		UsedAt:    fromNullMillis(usedAt),
	}, nil
}

func (w writeTx) PutSignInLink(ctx context.Context, l domain.SignInLink) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO sign_in_links (hash, created_at, expires_at, used_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT (hash) DO UPDATE SET
		   created_at = excluded.created_at, expires_at = excluded.expires_at, used_at = excluded.used_at`,
		l.Hash, l.CreatedAt.UnixMilli(), l.ExpiresAt.UnixMilli(), nullMillis(l.UsedAt))
	if err != nil {
		return fmt.Errorf("sqlite: put sign-in link: %w", err)
	}
	return nil
}

func (w writeTx) DeleteSignInLinks(ctx context.Context, expiredBefore time.Time) error {
	_, err := w.tx.ExecContext(ctx, `DELETE FROM sign_in_links WHERE expires_at < ?`, expiredBefore.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: delete sign-in links: %w", err)
	}
	return nil
}
