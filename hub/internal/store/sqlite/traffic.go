package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The reads behind the traffic of ADR-0012 §1, all on the call log.

// callActivityQuery counts attempts per app, rule and minute from since, its
// two parameters. It walks calls_by_start.
const callActivityQuery = `SELECT app, rule, (started_at - ?) / 60000 AS minute, COUNT(*) FROM calls
	WHERE started_at >= ? GROUP BY app, rule, minute`

// failingCallsQuery finds the latest attempts from since that did not end
// ok. "Latest" is checked against the primary key (id, attempt).
const failingCallsQuery = `SELECT ` + summaryColumns + ` FROM calls AS c
	WHERE c.started_at >= ? AND c.outcome <> 'ok'
	AND NOT EXISTS (SELECT 1 FROM calls AS later WHERE later.id = c.id AND later.attempt > c.attempt)`

// lastCallTimesQuery seeks calls_by_app once per app: a correlated MAX for
// each row of apps, where a GROUP BY over calls would scan the whole log.
const lastCallTimesQuery = `SELECT app, (SELECT MAX(started_at) FROM calls WHERE calls.app = apps.app) FROM apps`

// activeRuleIDsQuery lists the rules of the highest revision, by id.
const activeRuleIDsQuery = `SELECT id FROM rules
	WHERE revision = (SELECT MAX(revision) FROM rule_sets) ORDER BY id`

// ruleLastCallsQuery finds the newest attempt of each active rule that has
// one, with whether its delivery will be attempted again: pending, or
// sending another attempt (ADR-0013 §2). The newest attempt is one seek of
// calls_by_rule per rule; ties on started_at go to the higher id and
// attempt, as domain's newer orders them. The attempt's rule column names
// its rule.
const ruleLastCallsQuery = `SELECT ` + summaryColumns + `,
	EXISTS (SELECT 1 FROM deliveries AS d WHERE d.call = calls.id AND d.state IN ('pending', 'sending'))
	FROM calls WHERE rowid IN (
		SELECT (SELECT rowid FROM calls WHERE rule = r.id
			ORDER BY started_at DESC, id DESC, attempt DESC LIMIT 1)
		FROM rules AS r WHERE r.revision = (SELECT MAX(revision) FROM rule_sets))`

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
			rule             sql.NullString
			minute, attempts int64
		)
		if err := rows.Scan(&app, &rule, &minute, &attempts); err != nil {
			return nil, fmt.Errorf("sqlite: call activity: %w", err)
		}
		out = append(out, domain.CallMinute{
			App:      domain.AppID(app),
			Rule:     domain.RuleID(rule.String),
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

func (r readTx) ActiveRuleCalls(ctx context.Context) ([]domain.RuleCall, error) {
	ids, err := r.activeRuleIDs(ctx)
	if err != nil {
		return nil, err
	}
	last, err := r.ruleLastCalls(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]domain.RuleCall, 0, len(ids))
	for _, id := range ids {
		c, ok := last[id]
		if !ok {
			c = domain.RuleCall{Rule: id}
		}
		out = append(out, c)
	}
	return out, nil
}

func (r readTx) activeRuleIDs(ctx context.Context) ([]domain.RuleID, error) {
	rows, err := r.tx.QueryContext(ctx, activeRuleIDsQuery)
	if err != nil {
		return nil, fmt.Errorf("sqlite: active rules: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.RuleID
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("sqlite: active rules: %w", err)
		}
		out = append(out, domain.RuleID(id))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: active rules: %w", err)
	}
	return out, nil
}

func (r readTx) ruleLastCalls(ctx context.Context) (map[domain.RuleID]domain.RuleCall, error) {
	rows, err := r.tx.QueryContext(ctx, ruleLastCallsQuery)
	if err != nil {
		return nil, fmt.Errorf("sqlite: rules' last calls: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := map[domain.RuleID]domain.RuleCall{}
	for rows.Next() {
		var (
			row      summaryRow
			retrying bool
		)
		if err := rows.Scan(append(row.dest(), &retrying)...); err != nil {
			return nil, fmt.Errorf("sqlite: rules' last calls: %w", err)
		}
		c, err := row.summary()
		if err != nil {
			return nil, fmt.Errorf("sqlite: rules' last calls: %w", err)
		}
		id := domain.RuleID(c.Rule)
		out[id] = domain.RuleCall{Rule: id, Last: &c, Retrying: retrying}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: rules' last calls: %w", err)
	}
	return out, nil
}
