package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Server credentials (ADR-0030 §4, migrations/0017_server_credentials.sql).
// The store keeps them sealed and never opens them.

//nolint:gosec // G101: a list of column names, not a credential
const credentialColumns = `token, kind, origin, key_id, sealed, set_at`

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
	rows, err := r.tx.QueryContext(ctx, `SELECT `+credentialColumns+` FROM server_credentials`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: server credentials: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.SealedCredential
	for rows.Next() {
		c, err := scanCredential(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: server credentials: %w", err)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: server credentials: %w", err)
	}
	return out, nil
}

func (w writeTx) PutServerCredential(ctx context.Context, c domain.SealedCredential) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO server_credentials (`+credentialColumns+`) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (token) DO UPDATE SET
		   kind = excluded.kind, origin = excluded.origin, key_id = excluded.key_id,
		   sealed = excluded.sealed, set_at = excluded.set_at`,
		string(c.Token), string(c.Kind), c.Origin, c.KeyID, c.Sealed, c.SetAt.UnixMilli())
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
		c                        domain.SealedCredential
		token, kind, origin, key string
		setAt                    int64
	)
	if err := s.Scan(&token, &kind, &origin, &key, &c.Sealed, &setAt); err != nil {
		return domain.SealedCredential{}, err
	}
	c.Token, c.Kind, c.Origin, c.KeyID, c.SetAt = domain.TokenID(token), domain.CredentialKind(kind), origin, key, fromMillis(setAt)
	return c, nil
}
