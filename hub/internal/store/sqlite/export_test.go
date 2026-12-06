package sqlite

import (
	"context"
	"errors"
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

func planForTest(ctx context.Context, s *Store, query string) (_ []string, err error) {
	rows, err := s.reader.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query)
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
