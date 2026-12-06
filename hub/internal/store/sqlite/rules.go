package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Rule sets, events and their deliveries (ADR-0010 §8,
// migrations/0005_rules_events.sql).

const (
	eventColumns    = `id, app, event, version, received_at, payload, problems, rule_set`
	deliveryColumns = `event, rule, rule_set, call, params, problems, state`
)

func (r readTx) ActiveRuleSet(ctx context.Context) (domain.RuleSetRecord, error) {
	var (
		s         domain.RuleSetRecord
		appliedAt int64
		appliedBy string
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT revision, applied_at, applied_by, commit_ref FROM rule_sets ORDER BY revision DESC LIMIT 1`,
	).Scan(&s.Revision, &appliedAt, &appliedBy, &s.Commit)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.RuleSetRecord{}, nil
	}
	if err != nil {
		return domain.RuleSetRecord{}, fmt.Errorf("sqlite: active rule set: %w", err)
	}
	s.AppliedAt, s.AppliedBy = fromMillis(appliedAt), domain.TokenID(appliedBy)

	rows, err := r.tx.QueryContext(ctx,
		`SELECT id, source, digest, document FROM rules WHERE revision = ? ORDER BY id`, s.Revision)
	if err != nil {
		return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rules of revision %d: %w", s.Revision, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, source, digest, document string
		if err := rows.Scan(&id, &source, &digest, &document); err != nil {
			return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rules of revision %d: %w", s.Revision, err)
		}
		s.Rules = append(s.Rules, domain.RuleRecord{
			ID: domain.RuleID(id), Source: source, Digest: digest, Document: []byte(document),
		})
	}
	if err := rows.Err(); err != nil {
		return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rules of revision %d: %w", s.Revision, err)
	}
	return s, nil
}

func (r readTx) RuleSetRevision(ctx context.Context) (int, error) {
	var revision int
	if err := r.tx.QueryRowContext(ctx, `SELECT coalesce(max(revision), 0) FROM rule_sets`).Scan(&revision); err != nil {
		return 0, fmt.Errorf("sqlite: rule set revision: %w", err)
	}
	return revision, nil
}

func (r readTx) Rule(ctx context.Context, revision int, id domain.RuleID) (domain.RuleRecord, error) {
	rec := domain.RuleRecord{ID: id}
	var document string
	err := r.tx.QueryRowContext(ctx,
		`SELECT source, digest, document FROM rules WHERE revision = ? AND id = ?`, revision, string(id),
	).Scan(&rec.Source, &rec.Digest, &document)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.RuleRecord{}, &domain.RuleNotFoundError{Revision: revision, ID: id}
	}
	if err != nil {
		return domain.RuleRecord{}, fmt.Errorf("sqlite: rule %s of revision %d: %w", id, revision, err)
	}
	rec.Document = []byte(document)
	return rec, nil
}

func (r readTx) PendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error) {
	// Event ids sort by time, so the deliveries_pending index gives the
	// oldest event first.
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+deliveryColumns+` FROM deliveries WHERE state = 'pending' ORDER BY event, rule LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("sqlite: pending deliveries: %w", err)
	}
	out, err := scanDeliveries(rows)
	if err != nil {
		return nil, fmt.Errorf("sqlite: pending deliveries: %w", err)
	}
	return out, nil
}

func (r readTx) Event(ctx context.Context, id domain.EventID) (domain.EventRecord, []domain.Delivery, error) {
	e, err := scanEvent(r.tx.QueryRowContext(ctx, `SELECT `+eventColumns+` FROM events WHERE id = ?`, string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.EventRecord{}, nil, &domain.EventNotFoundError{ID: id}
	}
	if err != nil {
		return domain.EventRecord{}, nil, fmt.Errorf("sqlite: event %s: %w", id, err)
	}
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+deliveryColumns+` FROM deliveries WHERE event = ? ORDER BY rule`, string(id))
	if err != nil {
		return domain.EventRecord{}, nil, fmt.Errorf("sqlite: deliveries of %s: %w", id, err)
	}
	ds, err := scanDeliveries(rows)
	if err != nil {
		return domain.EventRecord{}, nil, fmt.Errorf("sqlite: deliveries of %s: %w", id, err)
	}
	return e, ds, nil
}

func (w writeTx) AddRuleSet(ctx context.Context, s domain.RuleSetRecord) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO rule_sets (revision, applied_at, applied_by, commit_ref) VALUES (?, ?, ?, ?)`,
		s.Revision, s.AppliedAt.UnixMilli(), string(s.AppliedBy), s.Commit)
	if err != nil {
		return fmt.Errorf("sqlite: add rule set %d: %w", s.Revision, err)
	}
	for _, r := range s.Rules {
		_, err := w.tx.ExecContext(ctx,
			`INSERT INTO rules (revision, id, source, digest, document) VALUES (?, ?, ?, ?, ?)`,
			s.Revision, string(r.ID), r.Source, r.Digest, string(r.Document))
		if err != nil {
			return fmt.Errorf("sqlite: add rule %s to revision %d: %w", r.ID, s.Revision, err)
		}
	}
	return nil
}

func (w writeTx) AddEvent(ctx context.Context, e domain.EventRecord, ds []domain.Delivery) error {
	problems, err := encodeProblems(e.Problems)
	if err != nil {
		return fmt.Errorf("sqlite: add event %s: %w", e.ID, err)
	}
	_, err = w.tx.ExecContext(ctx,
		`INSERT INTO events (`+eventColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		string(e.ID), string(e.App), e.Event, e.Version.String(), e.ReceivedAt.UnixMilli(),
		string(e.Payload), problems, sql.NullInt64{Int64: int64(e.RuleSet), Valid: e.RuleSet != 0})
	if err != nil {
		return fmt.Errorf("sqlite: add event %s: %w", e.ID, err)
	}
	for _, d := range ds {
		problems, err := encodeProblems(d.Problems)
		if err != nil {
			return fmt.Errorf("sqlite: add delivery of %s by %s: %w", d.Event, d.Rule, err)
		}
		_, err = w.tx.ExecContext(ctx,
			`INSERT INTO deliveries (`+deliveryColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			string(d.Event), string(d.Rule), d.RuleSet, string(d.Call), nullBytes(d.Params), problems, string(d.State))
		if err != nil {
			return fmt.Errorf("sqlite: add delivery of %s by %s: %w", d.Event, d.Rule, err)
		}
	}
	return nil
}

func (w writeTx) SetDeliveryState(ctx context.Context, call domain.CallID, s domain.DeliveryState) error {
	if _, err := w.tx.ExecContext(ctx, `UPDATE deliveries SET state = ? WHERE call = ?`, string(s), string(call)); err != nil {
		return fmt.Errorf("sqlite: set the delivery of %s to %s: %w", call, s, err)
	}
	return nil
}

func (w writeTx) DeleteEvents(ctx context.Context, receivedBefore time.Time, limit int) error {
	// The subquery walks events_by_received; ON DELETE CASCADE takes the
	// deliveries.
	_, err := w.tx.ExecContext(ctx,
		`DELETE FROM events WHERE id IN (
		   SELECT id FROM events
		   WHERE received_at < ?
		     AND NOT EXISTS (SELECT 1 FROM deliveries WHERE event = events.id AND state = 'pending')
		   ORDER BY received_at LIMIT ?)`,
		receivedBefore.UnixMilli(), limit)
	if err != nil {
		return fmt.Errorf("sqlite: delete events: %w", err)
	}
	return nil
}

func scanEvent(s scanner) (domain.EventRecord, error) {
	var (
		id, app, event, version, payload string
		receivedAt                       int64
		problems                         sql.NullString
		ruleSet                          sql.NullInt64
	)
	if err := s.Scan(&id, &app, &event, &version, &receivedAt, &payload, &problems, &ruleSet); err != nil {
		return domain.EventRecord{}, err
	}
	v, err := domain.ParseVersion(version)
	if err != nil {
		return domain.EventRecord{}, fmt.Errorf("version: %w", err)
	}
	e := domain.EventRecord{
		ID: domain.EventID(id), App: domain.AppID(app), Event: event, Version: v,
		ReceivedAt: fromMillis(receivedAt), Payload: []byte(payload), RuleSet: int(ruleSet.Int64),
	}
	if problems.Valid {
		if e.Problems, err = decodeProblems(problems.String); err != nil {
			return domain.EventRecord{}, err
		}
	}
	return e, nil
}

func scanDeliveries(rows *sql.Rows) ([]domain.Delivery, error) {
	defer func() { _ = rows.Close() }()

	var out []domain.Delivery
	for rows.Next() {
		var (
			d                     domain.Delivery
			event, rule, call, st string
			params, problems      sql.NullString
		)
		if err := rows.Scan(&event, &rule, &d.RuleSet, &call, &params, &problems, &st); err != nil {
			return nil, err
		}
		d.Event, d.Rule, d.Call, d.State = domain.EventID(event), domain.RuleID(rule), domain.CallID(call), domain.DeliveryState(st)
		if params.Valid {
			d.Params = []byte(params.String)
		}
		if problems.Valid {
			var err error
			if d.Problems, err = decodeProblems(problems.String); err != nil {
				return nil, err
			}
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
