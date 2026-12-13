package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Server credentials (ADR-0030 §4, migrations/0017_server_credentials.sql)
// and OAuth grants (ADR-0034 §8, migrations/0018_oauth_credentials.sql).
// The store keeps them sealed and never opens them; an oauth row's plain
// columns are domain.GrantInfo.

//nolint:gosec // G101: a list of column names, not a credential
const credentialColumns = `token, kind, origin, key_id, sealed, set_at,
	issuer, expires_at, refresh_at, failed_at, failure, failure_error`

func (r readTx) ServerCredential(ctx context.Context, token domain.TokenID) (domain.SealedCredential, error) {
	row := r.tx.QueryRowContext(ctx, `SELECT `+credentialColumns+` FROM server_credentials WHERE token = ?`, string(token))
	c, err := scanCredential(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.SealedCredential{}, &domain.CredentialNotFoundError{Token: token}
	}
	if err != nil {
		return domain.SealedCredential{}, fmt.Errorf("sqlite: server credential of %s: %w", token, err)
	}
	return c, nil
}

func (r readTx) ServerCredentials(ctx context.Context) ([]domain.SealedCredential, error) {
	return r.credentials(ctx, "server credentials", `SELECT `+credentialColumns+` FROM server_credentials`)
}

func (r readTx) DueGrants(ctx context.Context, by time.Time) ([]domain.SealedCredential, error) {
	return r.credentials(ctx, "due grants",
		`SELECT `+credentialColumns+` FROM server_credentials WHERE refresh_at IS NOT NULL AND refresh_at <= ?`, by.UnixMilli())
}

func (r readTx) NextGrantRefresh(ctx context.Context) (time.Time, error) {
	var next sql.NullInt64
	err := r.tx.QueryRowContext(ctx, `SELECT min(refresh_at) FROM server_credentials WHERE refresh_at IS NOT NULL`).Scan(&next)
	if err != nil {
		return time.Time{}, fmt.Errorf("sqlite: next grant refresh: %w", err)
	}
	return fromNullMillis(next), nil
}

// credentials runs query and scans each row it returns.
func (r readTx) credentials(ctx context.Context, what, query string, args ...any) ([]domain.SealedCredential, error) {
	rows, err := r.tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("sqlite: %s: %w", what, err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.SealedCredential
	for rows.Next() {
		c, err := scanCredential(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: %s: %w", what, err)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: %s: %w", what, err)
	}
	return out, nil
}

func (w writeTx) PutServerCredential(ctx context.Context, c domain.SealedCredential) error {
	var (
		issuer, failure, failureError sql.NullString
		expiresAt, refreshAt, failed  sql.NullInt64
	)
	if g := c.Grant; g != nil {
		issuer = sql.NullString{String: g.Issuer, Valid: true}
		expiresAt, refreshAt = nullMillis(g.ExpiresAt), nullMillis(g.RefreshAt)
		if f := g.Failure; f != nil {
			failed = sql.NullInt64{Int64: f.At.UnixMilli(), Valid: true}
			failure, failureError = sql.NullString{String: string(f.Failure), Valid: true}, nullString(f.Error)
		}
	}
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO server_credentials (`+credentialColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (token) DO UPDATE SET
		   kind = excluded.kind, origin = excluded.origin, key_id = excluded.key_id,
		   sealed = excluded.sealed, set_at = excluded.set_at, issuer = excluded.issuer,
		   expires_at = excluded.expires_at, refresh_at = excluded.refresh_at, failed_at = excluded.failed_at,
		   failure = excluded.failure, failure_error = excluded.failure_error`,
		string(c.Token), string(c.Kind), c.Origin, c.KeyID, c.Sealed, c.SetAt.UnixMilli(),
		issuer, expiresAt, refreshAt, failed, failure, failureError)
	if err != nil {
		return fmt.Errorf("sqlite: put server credential of %s: %w", c.Token, err)
	}
	return nil
}

func (w writeTx) DeleteServerCredential(ctx context.Context, token domain.TokenID) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM server_credentials WHERE token = ?`, string(token)); err != nil {
		return fmt.Errorf("sqlite: delete server credential of %s: %w", token, err)
	}
	return nil
}

func scanCredential(s scanner) (domain.SealedCredential, error) {
	var (
		c                             domain.SealedCredential
		token, kind, origin, key      string
		setAt                         int64
		issuer, failure, failureError sql.NullString
		expiresAt, refreshAt, failed  sql.NullInt64
	)
	if err := s.Scan(&token, &kind, &origin, &key, &c.Sealed, &setAt,
		&issuer, &expiresAt, &refreshAt, &failed, &failure, &failureError); err != nil {
		return domain.SealedCredential{}, err
	}
	c.Token, c.Kind, c.Origin, c.KeyID, c.SetAt = domain.TokenID(token), domain.CredentialKind(kind), origin, key, fromMillis(setAt)
	if issuer.Valid {
		c.Grant = &domain.GrantInfo{Issuer: issuer.String, ExpiresAt: fromNullMillis(expiresAt), RefreshAt: fromNullMillis(refreshAt)}
		if failure.Valid {
			c.Grant.Failure = &domain.RefreshFailure{
				At: fromNullMillis(failed), Failure: domain.RefreshFailureKind(failure.String), Error: failureError.String,
			}
		}
	}
	return c, nil
}
