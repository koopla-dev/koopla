package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The reads behind the traffic of ADR-0012 §1, all on the call log.

// callActivityQuery counts attempts per app and minute from since, its two
// parameters. It walks calls_by_start.
const callActivityQuery = `SELECT app, (started_at - ?) / 60000 AS minute, COUNT(*) FROM calls
	WHERE started_at >= ? GROUP BY app, minute`

// failingCallsQuery finds the latest attempts from since that did not end
// ok. "Latest" is checked against the primary key (id, attempt).
const failingCallsQuery = `SELECT ` + summaryColumns + ` FROM calls AS c
	WHERE c.started_at >= ? AND c.outcome <> 'ok'
	AND NOT EXISTS (SELECT 1 FROM calls AS later WHERE later.id = c.id AND later.attempt > c.attempt)`

// lastCallTimesQuery seeks calls_by_app once per app: a correlated MAX for
// each row of apps, where a GROUP BY over calls would scan the whole log.
const lastCallTimesQuery = `SELECT app, (SELECT MAX(started_at) FROM calls WHERE calls.app = apps.app) FROM apps`

func (r readTx) CallActivity(ctx context.Context, since time.Time) ([]domain.CallMinute, error) {
	from := since.UnixMilli()
	rows, err := r.tx.QueryContext(ctx, callActivityQuery, from, from)
	if err != nil {
		return nil, fmt.Errorf("sqlite: call activity: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.CallMinute
	for rows.Next() {
		var (
			app              string
			minute, attempts int64
		)
		if err := rows.Scan(&app, &minute, &attempts); err != nil {
			return nil, fmt.Errorf("sqlite: call activity: %w", err)
		}
		out = append(out, domain.CallMinute{
			App:      domain.AppID(app),
			Start:    since.Add(time.Duration(minute) * time.Minute),
			Attempts: int(attempts),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: call activity: %w", err)
	}
	return out, nil
}

func (r readTx) FailingCalls(ctx context.Context, since time.Time) ([]domain.CallSummary, error) {
	rows, err := r.tx.QueryContext(ctx, failingCallsQuery, since.UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("sqlite: failing calls: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.CallSummary
	for rows.Next() {
		var row summaryRow
		if err := rows.Scan(row.dest()...); err != nil {
			return nil, fmt.Errorf("sqlite: failing calls: %w", err)
		}
		c, err := row.summary()
		if err != nil {
			return nil, fmt.Errorf("sqlite: failing calls: %w", err)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: failing calls: %w", err)
	}
	return out, nil
}

func (r readTx) LastCallTimes(ctx context.Context) (map[domain.AppID]time.Time, error) {
	rows, err := r.tx.QueryContext(ctx, lastCallTimesQuery)
	if err != nil {
		return nil, fmt.Errorf("sqlite: last call times: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := map[domain.AppID]time.Time{}
	for rows.Next() {
		var (
			app  string
			last sql.NullInt64
		)
		if err := rows.Scan(&app, &last); err != nil {
			return nil, fmt.Errorf("sqlite: last call times: %w", err)
		}
		if last.Valid {
			out[domain.AppID(app)] = fromMillis(last.Int64)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: last call times: %w", err)
	}
	return out, nil
}

func (r readTx) LatestCallAt(ctx context.Context) (time.Time, bool, error) {
	var latest sql.NullInt64
	if err := r.tx.QueryRowContext(ctx, `SELECT MAX(started_at) FROM calls`).Scan(&latest); err != nil {
		return time.Time{}, false, fmt.Errorf("sqlite: latest call: %w", err)
	}
	if !latest.Valid {
		return time.Time{}, false, nil
	}
	return fromMillis(latest.Int64), true, nil
}
