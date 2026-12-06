package sqlite

import (
	"context"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/callsig"
)

// The keys the hub signs its calls with (ADR-0009 §8,
// migrations/0004_call_keys.sql).

func (r readTx) CallKeys(ctx context.Context) ([]domain.CallKey, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT secret_key, created_at FROM call_keys ORDER BY created_at DESC, secret_key`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: call keys: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []domain.CallKey
	for rows.Next() {
		var (
			text      string
			createdAt int64
		)
		if err := rows.Scan(&text, &createdAt); err != nil {
			return nil, fmt.Errorf("sqlite: call keys: %w", err)
		}
		key, err := callsig.ParseSecretKey(text)
		if err != nil {
			return nil, fmt.Errorf("sqlite: call keys: %w", err)
		}
		out = append(out, domain.CallKey{Secret: key, CreatedAt: fromMillis(createdAt)})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: call keys: %w", err)
	}
	return out, nil
}

func (w writeTx) AddCallKey(ctx context.Context, k domain.CallKey) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO call_keys (secret_key, created_at) VALUES (?, ?)`,
		k.Secret.String(), k.CreatedAt.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: add call key: %w", err)
	}
	return nil
}
