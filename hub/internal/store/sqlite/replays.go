package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Replays (ADR-0021 §8, migrations/0013_replays.sql): the replays table,
// and the move that starts a delivery's new run.

// replayRow is a delivery's replay columns: its id, and the replay's at,
// actor and against, all NULL before a replay.
type replayRow struct {
	id, actor, against sql.NullString
	at                 sql.NullInt64
}

// dest is where Scan writes the columns, in deliveryRead's order.
func (r *replayRow) dest() []any { return []any{&r.id, &r.at, &r.actor, &r.against} }

// delivery is the row as a delivery's replay, or nil when it has none.
func (r *replayRow) delivery() *domain.DeliveryReplay {
	if !r.id.Valid {
		return nil
	}
	return &domain.DeliveryReplay{
		ID: domain.ReplayID(r.id.String), At: fromMillis(r.at.Int64),
		Actor: domain.AuditActor(r.actor.String), Against: domain.Against(r.against.String),
	}
}

// replayID is the id of a delivery's replay, or empty for none.
func replayID(r *domain.DeliveryReplay) domain.ReplayID {
	if r == nil {
		return ""
	}
	return r.ID
}

func (w writeTx) AddReplay(ctx context.Context, r domain.ReplayRecord) error {
	sel, err := domain.EncodeReplaySelection(r.Select)
	if err != nil {
		return fmt.Errorf("sqlite: add replay %s: %w", r.ID, err)
	}
	_, err = w.tx.ExecContext(ctx,
		`INSERT INTO replays (id, at, actor, token, against, selection, count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		string(r.ID), r.At.UnixMilli(), string(r.Actor), nullString(string(r.Token)), string(r.Against), string(sel), r.Count)
	if err != nil {
		return fmt.Errorf("sqlite: add replay %s: %w", r.ID, err)
	}
	return nil
}

func (w writeTx) ReplayDelivery(ctx context.Context, call domain.CallID, changes int, next domain.Delivery) (bool, error) {
	if next.Replay == nil {
		return false, fmt.Errorf("sqlite: replay %s: the delivery names no replay", call)
	}
	// While its rule is paused, it waits as paused (ADR-0022 §6).
	res, err := w.tx.ExecContext(ctx,
		`UPDATE deliveries SET rule_set = :rule_set, app = :app, params = :params, problems = NULL,
		   state = `+pausedRow+`, due_at = CASE WHEN `+pausedRow+` <> :state THEN NULL ELSE :due END,
		   reason = NULL, base = attempts, replay = :replay, changes = changes + 1
		 WHERE call = :call AND state = 'failed' AND changes = :changes`,
		sql.Named("rule_set", next.RuleSet), sql.Named("app", string(next.App)), sql.Named("params", nullBytes(next.Params)),
		sql.Named("state", string(domain.DeliveryPending)), sql.Named("due", nullMillis(next.DueAt)),
		sql.Named("replay", string(next.Replay.ID)), sql.Named("call", string(call)), sql.Named("changes", changes))
	if err != nil {
		return false, fmt.Errorf("sqlite: replay %s: %w", call, err)
	}
	return changed(res)
}

func (r readTx) Replay(ctx context.Context, id domain.ReplayID) (domain.ReplayRecord, error) {
	var (
		rec                    = domain.ReplayRecord{ID: id}
		at                     int64
		actor, against, selDoc string
		token                  sql.NullString
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT at, actor, token, against, selection, count FROM replays WHERE id = ?`, string(id),
	).Scan(&at, &actor, &token, &against, &selDoc, &rec.Count)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ReplayRecord{}, &domain.ReplayNotFoundError{ID: id}
	}
	if err != nil {
		return domain.ReplayRecord{}, fmt.Errorf("sqlite: replay %s: %w", id, err)
	}
	rec.At, rec.Actor, rec.Token, rec.Against = fromMillis(at), domain.AuditActor(actor), domain.TokenID(token.String), domain.Against(against)
	if rec.Select, err = domain.DecodeReplaySelection([]byte(selDoc)); err != nil {
		return domain.ReplayRecord{}, fmt.Errorf("sqlite: replay %s: %w", id, err)
	}
	return rec, nil
}

// replayFailuresQuery reads a replay's deliveries that failed again, with
// the action their rule calls, newest attempt first, through
// deliveries_by_replay.
const replayFailuresQuery = `SELECT d.call, d.event, d.app, d.reason,
    substr(json_extract(r.document, '$.call'), instr(json_extract(r.document, '$.call'), '.') + 1)
  FROM deliveries d JOIN rules r ON r.revision = d.rule_set AND r.id = d.rule
  WHERE d.replay = :replay AND d.state = 'failed'
  ORDER BY (SELECT max(started_at) FROM calls WHERE id = d.call) DESC NULLS LAST, d.call
  LIMIT :limit`

func (r readTx) ReplayProgress(ctx context.Context, id domain.ReplayID) (domain.ReplayProgress, []domain.ReplayFailure, error) {
	rec, err := r.Replay(ctx, id)
	if err != nil {
		return domain.ReplayProgress{}, nil, err
	}
	var p domain.ReplayProgress
	err = r.tx.QueryRowContext(ctx,
		`SELECT count(*) FILTER (WHERE state IN ('pending', 'paused')), count(*) FILTER (WHERE state = 'sending'),
		        count(*) FILTER (WHERE state = 'delivered'), count(*) FILTER (WHERE state = 'failed')
		 FROM deliveries WHERE replay = ?`, string(id),
	).Scan(&p.Pending, &p.Sending, &p.Delivered, &p.Failed)
	if err != nil {
		return domain.ReplayProgress{}, nil, fmt.Errorf("sqlite: progress of replay %s: %w", id, err)
	}
	// A delivery replayed again names the newer replay, and a deleted one
	// is gone: neither is counted above.
	p.Untracked = max(rec.Count-p.Pending-p.Sending-p.Delivered-p.Failed, 0)

	failures, err := r.replayFailures(ctx, id)
	if err != nil {
		return domain.ReplayProgress{}, nil, fmt.Errorf("sqlite: failures of replay %s: %w", id, err)
	}
	for i, f := range failures {
		last, ok, err := r.lastCallRecord(ctx, f.Call)
		if err != nil {
			return domain.ReplayProgress{}, nil, fmt.Errorf("sqlite: failures of replay %s: %w", id, err)
		}
		if ok {
			failures[i].Last = &last
		}
	}
	return p, failures, nil
}

func (r readTx) replayFailures(ctx context.Context, id domain.ReplayID) ([]domain.ReplayFailure, error) {
	rows, err := r.tx.QueryContext(ctx, replayFailuresQuery,
		sql.Named("replay", string(id)), sql.Named("limit", domain.MaxReplayFailures))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []domain.ReplayFailure{}
	for rows.Next() {
		var (
			f                        domain.ReplayFailure
			call, event, app, reason string
		)
		if err := rows.Scan(&call, &event, &app, &reason, &f.Action); err != nil {
			return nil, err
		}
		f.Call, f.Event, f.App, f.Reason = domain.CallID(call), domain.EventID(event), domain.AppID(app), domain.FailReason(reason)
		out = append(out, f)
	}
	return out, rows.Err()
}

// lastCallRecord is a call's newest recorded attempt, and false when it
// has none.
func (r readTx) lastCallRecord(ctx context.Context, call domain.CallID) (domain.CallRecord, bool, error) {
	rec, err := scanCallRecord(r.tx.QueryRowContext(ctx,
		`SELECT `+callColumns+` FROM calls WHERE id = ? ORDER BY attempt DESC LIMIT 1`, string(call)))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CallRecord{}, false, nil
	}
	return rec, err == nil, err
}
