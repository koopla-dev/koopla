package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The hub's settings (ADR-0037 §5, migrations/0020_members.sql).

func (r readTx) HubSettings(ctx context.Context) (domain.HubSettings, error) {
	var (
		name sql.NullString
		days int
	)
	err := r.tx.QueryRowContext(ctx, `SELECT name, event_retention_days FROM hub_settings WHERE id = 1`).Scan(&name, &days)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DefaultHubSettings(), nil
	}
	if err != nil {
		return domain.HubSettings{}, fmt.Errorf("sqlite: hub settings: %w", err)
	}
	return domain.HubSettings{Name: name.String, EventRetentionDays: days}, nil
}

func (w writeTx) PutHubSettings(ctx context.Context, s domain.HubSettings) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO hub_settings (id, name, event_retention_days) VALUES (1, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET name = excluded.name, event_retention_days = excluded.event_retention_days`,
		nullString(s.Name), s.EventRetentionDays)
	if err != nil {
		return fmt.Errorf("sqlite: put hub settings: %w", err)
	}
	return nil
}
