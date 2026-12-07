package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The call log (ADR-0009 §6, migrations/0003_calls.sql).

// summaryColumns are a domain.CallSummary's: callColumns without the
// bodies.
const summaryColumns = `id, attempt, app, action, version, rule, event, started_at, duration_ms,
	outcome, reason, http_status, error_code`

const callColumns = summaryColumns + `, params, response, problems, detail, pinned`

func (r readTx) AppTokens(ctx context.Context, app domain.AppID) ([]domain.Token, error) {
	rows, err := r.tx.QueryContext(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE app = ?`, string(app))
	if err != nil {
		return nil, fmt.Errorf("sqlite: tokens of %s: %w", app, err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.Token
	for rows.Next() {
		t, err := scanToken(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: tokens of %s: %w", app, err)
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: tokens of %s: %w", app, err)
	}
	return out, nil
}

func (r readTx) CallRecords(ctx context.Context, id domain.CallID) ([]domain.CallRecord, error) {
	rows, err := r.tx.QueryContext(ctx, `SELECT `+callColumns+` FROM calls WHERE id = ?`, string(id))
	if err != nil {
		return nil, fmt.Errorf("sqlite: call %s: %w", id, err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.CallRecord
	for rows.Next() {
		c, err := scanCallRecord(rows)
		if err != nil {
			return nil, fmt.Errorf("sqlite: call %s: %w", id, err)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: call %s: %w", id, err)
	}
	return out, nil
}

func (w writeTx) AddCallRecord(ctx context.Context, c domain.CallRecord) error {
	problems, err := encodeProblems(c.Problems)
	if err != nil {
		return fmt.Errorf("sqlite: add call %s attempt %d: %w", c.ID, c.Attempt, err)
	}
	var duration, errorCode sql.NullInt64
	if c.Outcome.Attempted() {
		duration = sql.NullInt64{Int64: c.Duration.Milliseconds(), Valid: true}
	}
	if c.Outcome == domain.CallAppError {
		errorCode = sql.NullInt64{Int64: int64(c.ErrorCode), Valid: true}
	}
	_, err = w.tx.ExecContext(ctx,
		`INSERT INTO calls (`+callColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		string(c.ID), c.Attempt, string(c.App), c.Action, nullString(c.Version.String()),
		nullString(c.Rule), nullString(c.Event), c.StartedAt.UnixMilli(), duration,
		string(c.Outcome), nullString(string(c.Reason)),
		sql.NullInt64{Int64: int64(c.HTTPStatus), Valid: c.HTTPStatus != 0}, errorCode,
		string(c.Params), nullBytes(c.Response), problems, c.Detail, nullString(c.Pinned.String()))
	if err != nil {
		return fmt.Errorf("sqlite: add call %s attempt %d: %w", c.ID, c.Attempt, err)
	}
	return nil
}

func (w writeTx) DeleteCallRecords(ctx context.Context, startedBefore time.Time, limit int) error {
	// The subquery walks calls_by_start, so it reads no more than limit rows.
	_, err := w.tx.ExecContext(ctx,
		`DELETE FROM calls WHERE rowid IN (
		   SELECT rowid FROM calls WHERE started_at < ? ORDER BY started_at LIMIT ?)`,
		startedBefore.UnixMilli(), limit)
	if err != nil {
		return fmt.Errorf("sqlite: delete calls: %w", err)
	}
	return nil
}

func scanCallRecord(s scanner) (domain.CallRecord, error) {
	var (
		row                summaryRow
		params, detail     string
		response, problems sql.NullString
		pinned             sql.NullString
	)
	if err := s.Scan(append(row.dest(), &params, &response, &problems, &detail, &pinned)...); err != nil {
		return domain.CallRecord{}, err
	}
	sum, err := row.summary()
	if err != nil {
		return domain.CallRecord{}, err
	}
	c := domain.CallRecord{
		ID:         sum.ID,
		Attempt:    sum.Attempt,
		App:        sum.App,
		Action:     sum.Action,
		Version:    sum.Version,
		Rule:       sum.Rule,
		Event:      sum.Event,
		StartedAt:  sum.StartedAt,
		Duration:   sum.Duration,
		Outcome:    sum.Outcome,
		Reason:     sum.Reason,
		HTTPStatus: sum.HTTPStatus,
		ErrorCode:  sum.ErrorCode,
		Params:     []byte(params),
		Detail:     detail,
	}
	if response.Valid {
		c.Response = []byte(response.String)
	}
	if pinned.Valid {
		if c.Pinned, err = domain.ParseVersion(pinned.String); err != nil {
			return domain.CallRecord{}, fmt.Errorf("pinned: %w", err)
		}
	}
	if problems.Valid {
		if c.Problems, err = decodeProblems(problems.String); err != nil {
			return domain.CallRecord{}, err
		}
	}
	return c, nil
}

// summaryRow holds summaryColumns as they are scanned.
type summaryRow struct {
	id, app, action, outcome        string
	attempt                         int
	startedAt                       int64
	version, rule, event, reason    sql.NullString
	duration, httpStatus, errorCode sql.NullInt64
}

// dest returns the scan destinations of summaryColumns, in order.
func (r *summaryRow) dest() []any {
	return []any{
		&r.id, &r.attempt, &r.app, &r.action, &r.version, &r.rule, &r.event, &r.startedAt,
		&r.duration, &r.outcome, &r.reason, &r.httpStatus, &r.errorCode,
	}
}

func (r *summaryRow) summary() (domain.CallSummary, error) {
	c := domain.CallSummary{
		ID:         domain.CallID(r.id),
		Attempt:    r.attempt,
		App:        domain.AppID(r.app),
		Action:     r.action,
		Rule:       r.rule.String,
		Event:      r.event.String,
		StartedAt:  fromMillis(r.startedAt),
		Duration:   time.Duration(r.duration.Int64) * time.Millisecond,
		Outcome:    domain.CallOutcome(r.outcome),
		Reason:     domain.RefusalReason(r.reason.String),
		HTTPStatus: int(r.httpStatus.Int64),
		ErrorCode:  int(r.errorCode.Int64),
	}
	if r.version.Valid {
		v, err := domain.ParseVersion(r.version.String)
		if err != nil {
			return domain.CallSummary{}, fmt.Errorf("version: %w", err)
		}
		c.Version = v
	}
	return c, nil
}

// problemRow is how a problem is stored: the shape of manifest_invalid's
// problems in the API (ADR-0005 §7).
type problemRow struct {
	Code    string `json:"code"`
	At      string `json:"at"`
	Message string `json:"message"`
}

// encodeProblems stores no problems as NULL.
func encodeProblems(problems []validate.Problem) (sql.NullString, error) {
	if len(problems) == 0 {
		return sql.NullString{}, nil
	}
	rows := make([]problemRow, len(problems))
	for i, p := range problems {
		rows[i] = problemRow{Code: string(p.Code), At: p.At, Message: p.Message}
	}
	text, err := json.Marshal(rows)
	if err != nil {
		return sql.NullString{}, fmt.Errorf("encode problems: %w", err)
	}
	return sql.NullString{String: string(text), Valid: true}, nil
}

func decodeProblems(text string) ([]validate.Problem, error) {
	var rows []problemRow
	if err := json.Unmarshal([]byte(text), &rows); err != nil {
		return nil, fmt.Errorf("problems: %w", err)
	}
	out := make([]validate.Problem, len(rows))
	for i, r := range rows {
		out[i] = validate.Problem{Code: validate.Code(r.Code), At: r.At, Message: r.Message}
	}
	return out, nil
}

// nullBytes stores nil as NULL.
func nullBytes(b []byte) sql.NullString {
	return sql.NullString{String: string(b), Valid: b != nil}
}
