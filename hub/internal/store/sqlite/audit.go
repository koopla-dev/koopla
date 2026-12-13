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

// The audit log and its webhook (ADR-0019 §4). The store only keeps rows:
// it never computes a hash, and it has no way to change or delete an
// entry.

const auditColumns = `seq, id, at, actor, token, app, apps, action, detail, prev, hash`

// auditSelect reads entries with the member behind a member entry, who is
// found through the token the entry used (ADR-0037 §7).
const auditSelect = `SELECT a.seq, a.id, a.at, a.actor, a.token, a.app, a.apps, a.action, a.detail, a.prev, a.hash,
	m.id, m.name, m.email
	FROM audit_log a LEFT JOIN tokens t ON t.id = a.token LEFT JOIN members m ON m.id = t.member`

func (r readTx) AuditHead(ctx context.Context) (domain.AuditHead, error) {
	var head domain.AuditHead
	err := r.tx.QueryRowContext(ctx, `SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1`).
		Scan(&head.Seq, &head.Hash)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return domain.EmptyAuditHead, nil
	case err != nil:
		return domain.AuditHead{}, fmt.Errorf("sqlite: audit head: %w", err)
	}
	return head, nil
}

func (r readTx) AuditEntriesBefore(ctx context.Context, before int64, n int) ([]domain.AuditEntry, error) {
	if before <= 0 {
		return r.auditEntries(ctx, auditSelect+` ORDER BY a.seq DESC LIMIT ?`, n)
	}
	return r.auditEntries(ctx, auditSelect+` WHERE a.seq < ? ORDER BY a.seq DESC LIMIT ?`, before, n)
}

func (r readTx) AuditEntriesAfter(ctx context.Context, after int64, n int) ([]domain.AuditEntry, error) {
	return r.auditEntries(ctx, auditSelect+` WHERE a.seq > ? ORDER BY a.seq LIMIT ?`, after, n)
}

func (r readTx) auditEntries(ctx context.Context, query string, args ...any) (_ []domain.AuditEntry, err error) {
	rows, err := r.tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("sqlite: audit entries: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.AuditEntry
	for rows.Next() {
		var (
			e                                domain.AuditEntry
			at                               int64
			token, app                       sql.NullString
			id, actor, apps, action, detail  string
			memberID, memberName, memberMail sql.NullString
		)
		if err := rows.Scan(&e.Seq, &id, &at, &actor, &token, &app, &apps, &action, &detail, &e.Prev, &e.Hash,
			&memberID, &memberName, &memberMail); err != nil {
			return nil, fmt.Errorf("sqlite: audit entries: %w", err)
		}
		e.ID, e.At, e.Actor = domain.AuditID(id), fromMillis(at), domain.AuditActor(actor)
		e.Token, e.App = domain.TokenID(token.String), domain.AppID(app.String)
		e.Apps = []domain.AppID{}
		if apps != "" {
			for a := range strings.SplitSeq(apps, " ") {
				e.Apps = append(e.Apps, domain.AppID(a))
			}
		}
		e.Action, e.Detail = domain.AuditAction(action), []byte(detail)
		if memberID.Valid {
			e.Member = &domain.AuditMember{ID: domain.MemberID(memberID.String), Name: memberName.String, Email: memberMail.String}
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: audit entries: %w", err)
	}
	return out, nil
}

func (r readTx) AuditCounts(ctx context.Context, since time.Time) (_ map[domain.AuditActor]int, err error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT actor, count(*) FROM audit_log WHERE at >= ? GROUP BY actor`, since.UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("sqlite: audit counts: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	out := map[domain.AuditActor]int{}
	for rows.Next() {
		var (
			actor string
			n     int
		)
		if err := rows.Scan(&actor, &n); err != nil {
			return nil, fmt.Errorf("sqlite: audit counts: %w", err)
		}
		out[domain.AuditActor(actor)] = n
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: audit counts: %w", err)
	}
	return out, nil
}

func (r readTx) AuditWebhook(ctx context.Context) (domain.AuditWebhook, error) {
	var (
		w                                  domain.AuditWebhook
		url, lastError                     sql.NullString
		lastSent, failingSince, lastStatus sql.NullInt64
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT url, enabled, sent_seq, last_sent_at, failing_since, last_error, last_status FROM audit_webhook WHERE id = 1`).
		Scan(&url, &w.Enabled, &w.SentSeq, &lastSent, &failingSince, &lastError, &lastStatus)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return domain.AuditWebhook{}, nil
	case err != nil:
		return domain.AuditWebhook{}, fmt.Errorf("sqlite: audit webhook: %w", err)
	}
	w.URL = url.String
	if lastSent.Valid {
		w.LastSentAt = fromMillis(lastSent.Int64)
	}
	if failingSince.Valid {
		w.FailingSince = fromMillis(failingSince.Int64)
	}
	if lastError.Valid {
		w.LastError = &domain.WebhookError{Code: domain.WebhookErrorCode(lastError.String), HTTPStatus: int(lastStatus.Int64)}
	}
	return w, nil
}

func (w writeTx) AddAuditEntry(ctx context.Context, e domain.AuditEntry) error {
	apps := make([]string, len(e.Apps))
	for i, a := range e.Apps {
		apps[i] = string(a)
	}
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO audit_log (`+auditColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		e.Seq, string(e.ID), e.At.UnixMilli(), string(e.Actor), nullString(string(e.Token)), nullString(string(e.App)),
		strings.Join(apps, " "), string(e.Action), string(e.Detail), e.Prev, e.Hash)
	if err != nil {
		return fmt.Errorf("sqlite: add audit entry %s: %w", e.ID, err)
	}
	return nil
}

func (w writeTx) PutAuditWebhook(ctx context.Context, hook domain.AuditWebhook) error {
	code, status := webhookError(hook.LastError)
	_, err := w.tx.ExecContext(ctx,
		`INSERT OR REPLACE INTO audit_webhook (id, url, enabled, sent_seq, last_sent_at, failing_since, last_error, last_status)
		 VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
		nullString(hook.URL), hook.Enabled, hook.SentSeq, nullMillis(hook.LastSentAt), nullMillis(hook.FailingSince), code, status)
	if err != nil {
		return fmt.Errorf("sqlite: put audit webhook: %w", err)
	}
	return nil
}

func (w writeTx) MarkAuditSent(ctx context.Context, url string, from, sent int64, at time.Time) (bool, error) {
	res, err := w.tx.ExecContext(ctx,
		`UPDATE audit_webhook SET sent_seq = ?, last_sent_at = ?, failing_since = NULL, last_error = NULL, last_status = NULL
		 WHERE id = 1 AND enabled = 1 AND url = ? AND sent_seq = ?`,
		sent, at.UnixMilli(), url, from)
	if err != nil {
		return false, fmt.Errorf("sqlite: mark audit entry %d sent: %w", sent, err)
	}
	return changed(res)
}

func (w writeTx) MarkAuditFailed(ctx context.Context, url string, from int64, at time.Time, failure domain.WebhookError) (bool, error) {
	code, status := webhookError(&failure)
	res, err := w.tx.ExecContext(ctx,
		`UPDATE audit_webhook SET failing_since = coalesce(failing_since, ?), last_error = ?, last_status = ?
		 WHERE id = 1 AND enabled = 1 AND url = ? AND sent_seq = ?`,
		at.UnixMilli(), code, status, url, from)
	if err != nil {
		return false, fmt.Errorf("sqlite: mark audit entry %d failed: %w", from+1, err)
	}
	return changed(res)
}

func webhookError(e *domain.WebhookError) (sql.NullString, sql.NullInt64) {
	if e == nil {
		return sql.NullString{}, sql.NullInt64{}
	}
	return sql.NullString{String: string(e.Code), Valid: true},
		sql.NullInt64{Int64: int64(e.HTTPStatus), Valid: e.Code == domain.WebhookHTTPStatus}
}
