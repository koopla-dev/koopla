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
func LastCallTimesPlanForTest(ctx context.Context, s *Store) (_ []string, err error) {
	rows, err := s.reader.QueryContext(ctx, "EXPLAIN QUERY PLAN "+lastCallTimesQuery)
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
