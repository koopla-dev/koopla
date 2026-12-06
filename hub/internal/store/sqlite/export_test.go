package sqlite

import "context"

// ExecForTest runs one statement on the writer, for tests that check the
// schema's own constraints without going through core.Tx.
func ExecForTest(ctx context.Context, s *Store, query string) error {
	_, err := s.writer.ExecContext(ctx, query)
	return err
}
