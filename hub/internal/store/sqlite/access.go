package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Tokens and pairing codes (ADR-0007 §10, migrations/0002_access.sql).

//nolint:gosec // G101: a list of column names, not a credential
const tokenColumns = `id, hash, kind, app, link, scopes, prefix, created_at, expires_at, last_used_at, revoked_at, member, parent`

// codeQuery reads codes with the app their token paired.
const codeQuery = `SELECT c.id, c.hash, c.scopes, c.link, c.created_at, c.expires_at, c.used_at, c.token, t.app
	FROM pairing_codes c LEFT JOIN tokens t ON t.id = c.token`

func (r readTx) Token(ctx context.Context, id domain.TokenID) (domain.Token, error) {
	row := r.tx.QueryRowContext(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE id = ?`, string(id))
	t, err := scanToken(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Token{}, &domain.TokenNotFoundError{ID: id}
	}
	if err != nil {
		return domain.Token{}, fmt.Errorf("sqlite: token %s: %w", id, err)
	}
	return t, nil
}

func (r readTx) TokenByHash(ctx context.Context, hash string) (domain.Token, error) {
	row := r.tx.QueryRowContext(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE hash = ?`, hash)
	t, err := scanToken(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Token{}, &domain.TokenNotFoundError{}
	}
	if err != nil {
		return domain.Token{}, fmt.Errorf("sqlite: token by hash: %w", err)
	}
	return t, nil
}

func (r readTx) Tokens(ctx context.Context) ([]domain.Token, error) {
	return r.tokens(ctx, `SELECT `+tokenColumns+` FROM tokens`)
}

func (r readTx) PairingCode(ctx context.Context, id domain.PairingCodeID) (domain.PairingCode, error) {
	row := r.tx.QueryRowContext(ctx, codeQuery+` WHERE c.id = ?`, string(id))
	c, err := scanPairingCode(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.PairingCode{}, &domain.PairingCodeNotFoundError{ID: id}
	}
	if err != nil {
		return domain.PairingCode{}, fmt.Errorf("sqlite: pairing code %s: %w", id, err)
	}
	return c, nil
}

func (r readTx) PairingCodeByHash(ctx context.Context, hash string) (domain.PairingCode, error) {
	row := r.tx.QueryRowContext(ctx, codeQuery+` WHERE c.hash = ?`, hash)
	c, err := scanPairingCode(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.PairingCode{}, &domain.PairingCodeNotFoundError{}
	}
	if err != nil {
		return domain.PairingCode{}, fmt.Errorf("sqlite: pairing code by hash: %w", err)
	}
	return c, nil
}

func (r readTx) LinkTokens(ctx context.Context, link domain.LinkName) ([]domain.Token, error) {
	return r.tokens(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE link = ?`, string(link))
}

func (r readTx) LinkExists(ctx context.Context, link domain.LinkName) (bool, error) {
	var exists bool
	err := r.tx.QueryRowContext(ctx,
		`SELECT EXISTS (SELECT 1 FROM tokens WHERE link = :link) OR EXISTS (SELECT 1 FROM pairing_codes WHERE link = :link)`,
		sql.Named("link", string(link))).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("sqlite: link %s exists: %w", link, err)
	}
	return exists, nil
}

// tokens reads the tokens a query selects with tokenColumns.
func (r readTx) tokens(ctx context.Context, query string, args ...any) ([]domain.Token, error) {
	rows, err := r.tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("sqlite: tokens: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.Token
	for rows.Next() {
		t, err := scanToken(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: tokens: %w", err)
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: tokens: %w", err)
	}
	return out, nil
}

func (w writeTx) PutToken(ctx context.Context, t domain.Token) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO tokens (`+tokenColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET
		   hash = excluded.hash, kind = excluded.kind, app = excluded.app, link = excluded.link,
		   scopes = excluded.scopes, prefix = excluded.prefix, created_at = excluded.created_at,
		   expires_at = excluded.expires_at, last_used_at = excluded.last_used_at,
		   revoked_at = excluded.revoked_at, member = excluded.member, parent = excluded.parent`,
		string(t.ID), t.Hash, string(t.Kind), nullString(string(t.App)), nullString(string(t.Link)), joinScopes(t.Scopes), t.Prefix,
		t.CreatedAt.UnixMilli(), nullMillis(t.ExpiresAt), nullMillis(t.LastUsedAt), nullMillis(t.RevokedAt),
		nullString(string(t.Member)), nullString(string(t.Parent)))
	if err != nil {
		return fmt.Errorf("sqlite: put token %s: %w", t.ID, err)
	}
	return nil
}

func (w writeTx) PutPairingCode(ctx context.Context, c domain.PairingCode) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO pairing_codes (id, hash, scopes, link, created_at, expires_at, used_at, token)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET
		   hash = excluded.hash, scopes = excluded.scopes, link = excluded.link, created_at = excluded.created_at,
		   expires_at = excluded.expires_at, used_at = excluded.used_at, token = excluded.token`,
		string(c.ID), c.Hash, joinScopes(c.Scopes), nullString(string(c.Link)), c.CreatedAt.UnixMilli(), c.ExpiresAt.UnixMilli(),
		nullMillis(c.UsedAt), nullString(string(c.Token)))
	if err != nil {
		return fmt.Errorf("sqlite: put pairing code %s: %w", c.ID, err)
	}
	return nil
}

func (w writeTx) DeletePairingCodes(ctx context.Context, expiredBefore time.Time) error {
	_, err := w.tx.ExecContext(ctx, `DELETE FROM pairing_codes WHERE expires_at < ?`, expiredBefore.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: delete pairing codes: %w", err)
	}
	return nil
}

func (w writeTx) DeleteSessions(ctx context.Context, expiredBefore time.Time) error {
	_, err := w.tx.ExecContext(ctx, `DELETE FROM tokens WHERE kind = 'session' AND expires_at < ?`, expiredBefore.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: delete sessions: %w", err)
	}
	return nil
}

func scanToken(s scanner) (domain.Token, error) {
	var (
		id, hash, kind, scopes, prefix string
		app, link, member, parent      sql.NullString
		createdAt                      int64
		expiresAt, lastUsedAt, revoked sql.NullInt64
	)
	if err := s.Scan(&id, &hash, &kind, &app, &link, &scopes, &prefix, &createdAt, &expiresAt, &lastUsedAt, &revoked, &member, &parent); err != nil {
		return domain.Token{}, err
	}
	return domain.Token{
		ID:         domain.TokenID(id),
		Kind:       domain.TokenKind(kind),
		Hash:       hash,
		App:        domain.AppID(app.String),
		Link:       domain.LinkName(link.String),
		Scopes:     splitScopes(scopes),
		Prefix:     prefix,
		CreatedAt:  fromMillis(createdAt),
		ExpiresAt:  fromNullMillis(expiresAt),
		LastUsedAt: fromNullMillis(lastUsedAt),
		RevokedAt:  fromNullMillis(revoked),
		Member:     domain.MemberID(member.String),
		Parent:     domain.TokenID(parent.String),
	}, nil
}

func scanPairingCode(s scanner) (domain.PairingCode, error) {
	var (
		id, hash, scopes     string
		createdAt, expiresAt int64
		usedAt               sql.NullInt64
		link, token, app     sql.NullString
	)
	if err := s.Scan(&id, &hash, &scopes, &link, &createdAt, &expiresAt, &usedAt, &token, &app); err != nil {
		return domain.PairingCode{}, err
	}
	return domain.PairingCode{
		ID:        domain.PairingCodeID(id),
		Hash:      hash,
		Scopes:    splitScopes(scopes),
		Link:      domain.LinkName(link.String),
		CreatedAt: fromMillis(createdAt),
		ExpiresAt: fromMillis(expiresAt),
		UsedAt:    fromNullMillis(usedAt),
		Token:     domain.TokenID(token.String),
		App:       domain.AppID(app.String),
	}, nil
}

// joinScopes stores scopes as space-separated text. Scopes contain no
// spaces: domain.ParseScope refuses them.
func joinScopes(scopes []domain.Scope) string {
	parts := make([]string, len(scopes))
	for i, s := range scopes {
		parts[i] = string(s)
	}
	return strings.Join(parts, " ")
}

func splitScopes(text string) []domain.Scope {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return nil
	}
	out := make([]domain.Scope, len(fields))
	for i, f := range fields {
		out[i] = domain.Scope(f)
	}
	return out
}

// nullString stores "" as NULL.
func nullString(s string) sql.NullString {
	return sql.NullString{String: s, Valid: s != ""}
}

// nullMillis stores the zero time as NULL.
func nullMillis(t time.Time) sql.NullInt64 {
	return sql.NullInt64{Int64: t.UnixMilli(), Valid: !t.IsZero()}
}

func fromNullMillis(n sql.NullInt64) time.Time {
	if !n.Valid {
		return time.Time{}
	}
	return fromMillis(n.Int64)
}
