package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Members and invites (ADR-0037 §9, migrations/0020_members.sql).

const (
	memberColumns = `id, email, name, role, joined_at, removed_at`
	inviteColumns = `id, hash, email, role, member, created_by, created_at, expires_at, used_at, revoked_at`
)

func (r readTx) Member(ctx context.Context, id domain.MemberID) (domain.Member, error) {
	m, err := scanMember(r.tx.QueryRowContext(ctx, `SELECT `+memberColumns+` FROM members WHERE id = ?`, string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Member{}, &domain.MemberNotFoundError{ID: id}
	}
	if err != nil {
		return domain.Member{}, fmt.Errorf("sqlite: member %s: %w", id, err)
	}
	return m, nil
}

func (r readTx) MemberByEmail(ctx context.Context, email string) (domain.Member, error) {
	m, err := scanMember(r.tx.QueryRowContext(ctx,
		`SELECT `+memberColumns+` FROM members WHERE email = ? AND removed_at IS NULL`, email))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Member{}, &domain.MemberNotFoundError{}
	}
	if err != nil {
		return domain.Member{}, fmt.Errorf("sqlite: member by email: %w", err)
	}
	return m, nil
}

func (r readTx) Members(ctx context.Context) (_ []domain.Member, err error) {
	rows, err := r.tx.QueryContext(ctx, `SELECT `+memberColumns+` FROM members WHERE removed_at IS NULL`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: members: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.Member
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: members: %w", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: members: %w", err)
	}
	return out, nil
}

func (r readTx) Invite(ctx context.Context, id domain.InviteID) (domain.Invite, error) {
	i, err := scanInvite(r.tx.QueryRowContext(ctx, `SELECT `+inviteColumns+` FROM invites WHERE id = ?`, string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Invite{}, &domain.InviteNotFoundError{ID: id}
	}
	if err != nil {
		return domain.Invite{}, fmt.Errorf("sqlite: invite %s: %w", id, err)
	}
	return i, nil
}

func (r readTx) InviteByHash(ctx context.Context, hash string) (domain.Invite, error) {
	i, err := scanInvite(r.tx.QueryRowContext(ctx, `SELECT `+inviteColumns+` FROM invites WHERE hash = ?`, hash))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Invite{}, &domain.InviteNotFoundError{}
	}
	if err != nil {
		return domain.Invite{}, fmt.Errorf("sqlite: invite by hash: %w", err)
	}
	return i, nil
}

func (r readTx) OpenInvites(ctx context.Context) (_ []domain.Invite, err error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+inviteColumns+` FROM invites WHERE used_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: open invites: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.Invite
	for rows.Next() {
		i, err := scanInvite(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: open invites: %w", err)
		}
		out = append(out, i)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: open invites: %w", err)
	}
	return out, nil
}

func (w writeTx) PutMember(ctx context.Context, m domain.Member) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO members (`+memberColumns+`) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET
		   email = excluded.email, name = excluded.name, role = excluded.role,
		   joined_at = excluded.joined_at, removed_at = excluded.removed_at`,
		string(m.ID), m.Email, m.Name, string(m.Role), m.JoinedAt.UnixMilli(), nullMillis(m.RemovedAt))
	if err != nil {
		return fmt.Errorf("sqlite: put member %s: %w", m.ID, err)
	}
	return nil
}

func (w writeTx) PutInvite(ctx context.Context, i domain.Invite) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO invites (`+inviteColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET
		   hash = excluded.hash, email = excluded.email, role = excluded.role, member = excluded.member,
		   created_by = excluded.created_by, created_at = excluded.created_at, expires_at = excluded.expires_at,
		   used_at = excluded.used_at, revoked_at = excluded.revoked_at`,
		string(i.ID), i.Hash, i.Email, string(i.Role), nullString(string(i.Member)), string(i.CreatedBy),
		i.CreatedAt.UnixMilli(), i.ExpiresAt.UnixMilli(), nullMillis(i.UsedAt), nullMillis(i.RevokedAt))
	if err != nil {
		return fmt.Errorf("sqlite: put invite %s: %w", i.ID, err)
	}
	return nil
}

func scanMember(s scanner) (domain.Member, error) {
	var (
		id, email, name, role string
		joinedAt              int64
		removedAt             sql.NullInt64
	)
	if err := s.Scan(&id, &email, &name, &role, &joinedAt, &removedAt); err != nil {
		return domain.Member{}, err
	}
	return domain.Member{
		ID: domain.MemberID(id), Email: email, Name: name, Role: domain.Role(role),
		JoinedAt: fromMillis(joinedAt), RemovedAt: fromNullMillis(removedAt),
	}, nil
}

func scanInvite(s scanner) (domain.Invite, error) {
	var (
		id, hash, email, role, createdBy string
		member                           sql.NullString
		createdAt, expiresAt             int64
		usedAt, revokedAt                sql.NullInt64
	)
	if err := s.Scan(&id, &hash, &email, &role, &member, &createdBy, &createdAt, &expiresAt, &usedAt, &revokedAt); err != nil {
		return domain.Invite{}, err
	}
	return domain.Invite{
		ID: domain.InviteID(id), Hash: hash, Email: email, Role: domain.Role(role),
		Member: domain.MemberID(member.String), CreatedBy: domain.TokenID(createdBy),
		CreatedAt: fromMillis(createdAt), ExpiresAt: fromMillis(expiresAt),
		UsedAt: fromNullMillis(usedAt), RevokedAt: fromNullMillis(revokedAt),
	}, nil
}
