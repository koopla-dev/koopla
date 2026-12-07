package sqlite

import (
	"context"
	"database/sql"
	"errors"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// ExecForTest runs one statement on the writer, for tests that check the
// schema's own constraints without going through core.Tx.
func ExecForTest(ctx context.Context, s *Store, query string) error {
	_, err := s.writer.ExecContext(ctx, query)
	return err
}

// LastCallTimesPlanForTest returns the detail of each step of
// LastCallTimes' query plan, as EXPLAIN QUERY PLAN reports it.
func LastCallTimesPlanForTest(ctx context.Context, s *Store) ([]string, error) {
	return planForTest(ctx, s, lastCallTimesQuery)
}

// ActiveRuleCallsPlanForTest is LastCallTimesPlanForTest for the query of
// ActiveRuleCalls that finds each rule's newest attempt.
func ActiveRuleCallsPlanForTest(ctx context.Context, s *Store) ([]string, error) {
	return planForTest(ctx, s, ruleLastCallsQuery)
}

// ListEventsPlanForTest returns the detail of each step of the query plan
// ListEvents runs for q, as EXPLAIN QUERY PLAN reports it.
func ListEventsPlanForTest(ctx context.Context, s *Store, q domain.EventQuery) (_ []string, err error) {
	args, err := listArgs(q)
	if err != nil {
		return nil, err
	}
	return planForTest(ctx, s, listQuery(candidateSource(q.Filter)), args...)
}

// EventCountsPlanForTest is ListEventsPlanForTest for EventCounts.
func EventCountsPlanForTest(ctx context.Context, s *Store) ([]string, error) {
	return planForTest(ctx, s, eventCountsQuery, sql.Named("since", 0), sql.Named("until", 1), sql.Named("bucket", 1))
}

// planForTest returns the detail of each step of query's plan, run with
// args.
func planForTest(ctx context.Context, s *Store, query string, args ...any) (_ []string, err error) {
	rows, err := s.reader.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []string
	for rows.Next() {
		var (
			id, parent, unused int
			detail             string
		)
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			return nil, err
		}
		out = append(out, detail)
	}
	return out, rows.Err()
}

// AuditEntriesForTest reads the audit log in id order. The store port has no
// read: BORG-411 adds one.
func AuditEntriesForTest(ctx context.Context, s *Store) (_ []domain.AuditEntry, err error) {
	rows, err := s.reader.QueryContext(ctx,
		`SELECT id, at, actor, coalesce(token, ''), coalesce(app, ''), action, detail FROM audit_log ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.AuditEntry
	for rows.Next() {
		var (
			e                                  domain.AuditEntry
			at                                 int64
			id, actor, token, app, action, doc string
		)
		if err := rows.Scan(&id, &at, &actor, &token, &app, &action, &doc); err != nil {
			return nil, err
		}
		e.ID, e.At, e.Actor, e.Token, e.App = domain.AuditID(id), fromMillis(at), domain.AuditActor(actor), domain.TokenID(token), domain.AppID(app)
		e.Action, e.Detail = domain.AuditAction(action), []byte(doc)
		out = append(out, e)
	}
	return out, rows.Err()
}
