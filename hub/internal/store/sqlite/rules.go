package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Rule sets, events and their deliveries (ADR-0010 §8, ADR-0013 §9,
// migrations/0005_rules_events.sql, 0006_delivery_retries.sql and
// 0012_replays.sql). Every statement that moves a delivery adds 1 to its
// changes (ADR-0015 §8).

const (
	eventColumns    = `id, app, event, version, received_at, payload, problems, rule_set, idempotency_key`
	deliveryColumns = `event, rule, rule_set, call, app, params, problems, state, attempts, due_at, reason, changes, base, replay`
	// deliveryRead is deliveryColumns with the latest replay's at, actor
	// and against, each through the replays table's primary key.
	deliveryRead = deliveryColumns + `,
	  (SELECT rp.at FROM replays rp WHERE rp.id = replay),
	  (SELECT rp.actor FROM replays rp WHERE rp.id = replay),
	  (SELECT rp.against FROM replays rp WHERE rp.id = replay)`
)

func (r readTx) ActiveRuleSet(ctx context.Context) (domain.RuleSetRecord, error) {
	revision, err := r.RuleSetRevision(ctx)
	if err != nil || revision == 0 {
		return domain.RuleSetRecord{}, err
	}
	return r.RuleSet(ctx, revision)
}

func (r readTx) RuleSet(ctx context.Context, revision int) (domain.RuleSetRecord, error) {
	if revision == 0 {
		return domain.RuleSetRecord{}, nil
	}
	var (
		s         = domain.RuleSetRecord{Revision: revision}
		appliedAt int64
		appliedBy string
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT applied_at, applied_by, commit_ref FROM rule_sets WHERE revision = ?`, revision,
	).Scan(&appliedAt, &appliedBy, &s.Commit)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.RuleSetRecord{}, &domain.RevisionNotFoundError{Revision: revision}
	}
	if err != nil {
		return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rule set %d: %w", revision, err)
	}
	s.AppliedAt, s.AppliedBy = fromMillis(appliedAt), domain.TokenID(appliedBy)

	rows, err := r.tx.QueryContext(ctx,
		`SELECT id, source, digest, document, sent FROM rules WHERE revision = ? ORDER BY id`, s.Revision)
	if err != nil {
		return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rules of revision %d: %w", s.Revision, err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var (
			id, source, digest, document string
			sent                         sql.NullString
		)
		if err := rows.Scan(&id, &source, &digest, &document, &sent); err != nil {
			return domain.RuleSetRecord{}, fmt.Errorf("sqlite: rules of revision %d: %w", s.Revision, err)
		}
		s.Rules = append(s.Rules, domain.RuleRecord{
			ID: domain.RuleID(id), Source: source, Digest: digest, Document: []byte(document), Sent: textBytes(sent),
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

func (r readTx) RuleActivity(ctx context.Context) (map[domain.RuleID]domain.RuleActivity, error) {
	// Queued deliveries come through the partial indexes on pending and
	// sending ones, and held ones through deliveries_paused; rule_runs is
	// small, one row per rule id ever run.
	rows, err := r.tx.QueryContext(ctx, `
SELECT rule, max(last_ran_at), sum(queued), sum(held) FROM (
  SELECT rule, last_ran_at, 0 AS queued, 0 AS held FROM rule_runs
  UNION ALL
  SELECT rule, NULL, count(*), 0 FROM deliveries WHERE state IN ('pending', 'sending') GROUP BY rule
  UNION ALL
  SELECT rule, NULL, 0, count(*) FROM deliveries WHERE state = 'paused' GROUP BY rule
) GROUP BY rule`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: rule activity: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[domain.RuleID]domain.RuleActivity{}
	for rows.Next() {
		var (
			rule    string
			lastRan sql.NullInt64
			a       domain.RuleActivity
		)
		if err := rows.Scan(&rule, &lastRan, &a.Queued, &a.Held); err != nil {
			return nil, fmt.Errorf("sqlite: rule activity: %w", err)
		}
		a.LastRanAt = fromNullMillis(lastRan)
		out[domain.RuleID(rule)] = a
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: rule activity: %w", err)
	}
	return out, nil
}

func (r readTx) Rule(ctx context.Context, revision int, id domain.RuleID) (domain.RuleRecord, error) {
	rec := domain.RuleRecord{ID: id}
	var (
		document string
		sent     sql.NullString
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT source, digest, document, sent FROM rules WHERE revision = ? AND id = ?`, revision, string(id),
	).Scan(&rec.Source, &rec.Digest, &document, &sent)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.RuleRecord{}, &domain.RuleNotFoundError{Revision: revision, ID: id}
	}
	if err != nil {
		return domain.RuleRecord{}, fmt.Errorf("sqlite: rule %s of revision %d: %w", id, revision, err)
	}
	rec.Document, rec.Sent = []byte(document), textBytes(sent)
	return rec, nil
}

// sessionOpen is true for an app the session hold doesn't hold: any app but
// a websocket app with no session (ADR-0031 §4). It reads apps as a.
const sessionOpen = `(a.kind <> 'websocket' OR a.connected_at IS NOT NULL)`

// dueQuery reads due deliveries in two parts, each from the apps it needs
// through an index, so an app's held deliveries are never scanned:
//
//   - every due delivery of a reachable app, through deliveries_due
//   - for each unreachable app with no attempt in flight, the first
//     attempt of a run due earliest, through deliveries_first: its probe.
//     A replay starts a run, so it goes out as a probe (ADR-0024 §2)
//
// A websocket app with no session is in neither part: the session hold
// keeps everything, probes included, until a session opens (ADR-0031 §4).
// CROSS JOIN keeps apps as the outer loop (ADR-0013 §9).
const dueQuery = `
SELECT ` + deliveryRead + ` FROM (
  SELECT d.*
  FROM apps a CROSS JOIN deliveries d
  WHERE (a.unreached_at IS NULL OR a.unreached_at <= a.last_seen_at)
    AND ` + sessionOpen + `
    AND d.app = a.app AND d.state = 'pending' AND d.due_at <= :now
  UNION ALL
  SELECT d.*
  FROM apps a CROSS JOIN deliveries d
  WHERE a.unreached_at > a.last_seen_at
    AND ` + sessionOpen + `
    AND NOT EXISTS (SELECT 1 FROM deliveries s WHERE s.app = a.app AND s.state = 'sending')
    AND d.call = (
      SELECT f.call FROM deliveries f
      WHERE f.app = a.app AND f.state = 'pending' AND f.attempts = f.base AND f.due_at <= :now
      ORDER BY f.due_at, f.event, f.rule LIMIT 1)
)
ORDER BY due_at, event, rule
LIMIT :limit`

func (r readTx) DueDeliveries(ctx context.Context, now time.Time, limit int) ([]domain.Delivery, error) {
	rows, err := r.tx.QueryContext(ctx, dueQuery, sql.Named("now", now.UnixMilli()), sql.Named("limit", limit))
	if err != nil {
		return nil, fmt.Errorf("sqlite: due deliveries: %w", err)
	}
	out, err := scanDeliveries(rows)
	if err != nil {
		return nil, fmt.Errorf("sqlite: due deliveries: %w", err)
	}
	return out, nil
}

func (r readTx) SendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT `+deliveryRead+` FROM deliveries WHERE state = 'sending' ORDER BY event, rule LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("sqlite: sending deliveries: %w", err)
	}
	out, err := scanDeliveries(rows)
	if err != nil {
		return nil, fmt.Errorf("sqlite: sending deliveries: %w", err)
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
		`SELECT `+deliveryRead+` FROM deliveries WHERE event = ? ORDER BY rule`, string(id))
	if err != nil {
		return domain.EventRecord{}, nil, fmt.Errorf("sqlite: deliveries of %s: %w", id, err)
	}
	ds, err := scanDeliveries(rows)
	if err != nil {
		return domain.EventRecord{}, nil, fmt.Errorf("sqlite: deliveries of %s: %w", id, err)
	}
	return e, ds, nil
}

func (r readTx) EventByIdempotencyKey(ctx context.Context, app domain.AppID, key string) (domain.EventRecord, error) {
	e, err := scanEvent(r.tx.QueryRowContext(ctx,
		`SELECT `+eventColumns+` FROM events WHERE app = ? AND idempotency_key = ?`, string(app), key))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.EventRecord{}, &domain.EventNotFoundError{}
	}
	if err != nil {
		return domain.EventRecord{}, fmt.Errorf("sqlite: event of %s by its key: %w", app, err)
	}
	return e, nil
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
			`INSERT INTO rules (revision, id, source, digest, document, sent) VALUES (?, ?, ?, ?, ?, ?)`,
			s.Revision, string(r.ID), r.Source, r.Digest, string(r.Document), nullBytes(r.Sent))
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
		`INSERT INTO events (`+eventColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		string(e.ID), string(e.App), e.Event, e.Version.String(), e.ReceivedAt.UnixMilli(),
		string(e.Payload), problems, sql.NullInt64{Int64: int64(e.RuleSet), Valid: e.RuleSet != 0},
		nullString(e.IdempotencyKey))
	if err != nil {
		return fmt.Errorf("sqlite: add event %s: %w", e.ID, err)
	}
	for _, d := range ds {
		problems, err := encodeProblems(d.Problems)
		if err != nil {
			return fmt.Errorf("sqlite: add delivery of %s by %s: %w", d.Event, d.Rule, err)
		}
		// A pending delivery whose rule was paused after the intake read
		// is stored paused (ADR-0022 §6).
		_, err = w.tx.ExecContext(ctx,
			`INSERT INTO deliveries (`+deliveryColumns+`) VALUES (:event, :rule, :rule_set, :call, :app, :params, :problems,
			   `+pausedNew+`, :attempts, CASE WHEN `+pausedNew+` <> :state THEN NULL ELSE :due END, :reason, :changes,
			   :base, :replay)`,
			sql.Named("event", string(d.Event)), sql.Named("rule", string(d.Rule)), sql.Named("rule_set", d.RuleSet),
			sql.Named("call", string(d.Call)), sql.Named("app", string(d.App)), sql.Named("params", nullBytes(d.Params)),
			sql.Named("problems", problems), sql.Named("state", string(d.State)), sql.Named("attempts", d.Attempts),
			sql.Named("due", nullMillis(d.DueAt)), sql.Named("reason", nullString(string(d.Reason))),
			sql.Named("changes", d.Changes), sql.Named("base", d.Base), sql.Named("replay", nullString(string(replayID(d.Replay)))))
		if err != nil {
			return fmt.Errorf("sqlite: add delivery of %s by %s: %w", d.Event, d.Rule, err)
		}
		// "Last ran" outlives the event (ADR-0017 §6): the later time wins.
		_, err = w.tx.ExecContext(ctx,
			`INSERT INTO rule_runs (rule, last_ran_at) VALUES (?, ?)
			 ON CONFLICT (rule) DO UPDATE SET last_ran_at = max(last_ran_at, excluded.last_ran_at)`,
			string(d.Rule), e.ReceivedAt.UnixMilli())
		if err != nil {
			return fmt.Errorf("sqlite: record that %s ran: %w", d.Rule, err)
		}
	}
	return nil
}

func (w writeTx) ClaimDelivery(ctx context.Context, call domain.CallID, attempt int, params []byte) (bool, error) {
	// The holds and the one-probe rule of dueQuery hold here too, in the
	// write, the session hold included (ADR-0031 §4): the caller's read of DueDeliveries may be older than another
	// claim, or than its app becoming unreachable (ADR-0013 §7). The probe
	// is the first attempt of a run: attempts = base before the claim.
	// params is the input the caller mapped, stored only where the row has
	// none (ADR-0022 §6).
	res, err := w.tx.ExecContext(ctx,
		`UPDATE deliveries SET state = 'sending', attempts = :attempt, due_at = NULL, changes = changes + 1,
		   params = coalesce(params, :params)
		 WHERE call = :call AND state = 'pending' AND attempts = :attempt - 1
		   AND (params IS NOT NULL OR :params IS NOT NULL)
		   AND NOT EXISTS (SELECT 1 FROM apps a WHERE a.app = deliveries.app AND NOT `+sessionOpen+`)
		   AND (
		     EXISTS (SELECT 1 FROM apps a WHERE a.app = deliveries.app
		             AND (a.unreached_at IS NULL OR a.unreached_at <= a.last_seen_at))
		     OR (attempts = base AND NOT EXISTS (
		       SELECT 1 FROM deliveries s WHERE s.app = deliveries.app AND s.state = 'sending')))`,
		sql.Named("attempt", attempt), sql.Named("call", string(call)), sql.Named("params", nullBytes(params)))
	if err != nil {
		return false, fmt.Errorf("sqlite: claim attempt %d of %s: %w", attempt, call, err)
	}
	return changed(res)
}

func (w writeTx) UnclaimDelivery(ctx context.Context, call domain.CallID, attempt int, dueAt time.Time) (bool, error) {
	// While its rule is paused, it goes back as paused (ADR-0022 §6).
	res, err := w.tx.ExecContext(ctx,
		`UPDATE deliveries SET state = `+pausedRow+`, attempts = :attempts,
		   due_at = CASE WHEN `+pausedRow+` <> :state THEN NULL ELSE :due END, changes = changes + 1
		 WHERE call = :call AND state = 'sending' AND attempts = :attempt`,
		sql.Named("state", string(domain.DeliveryPending)), sql.Named("attempts", attempt-1),
		sql.Named("due", dueAt.UnixMilli()), sql.Named("call", string(call)), sql.Named("attempt", attempt))
	if err != nil {
		return false, fmt.Errorf("sqlite: unclaim attempt %d of %s: %w", attempt, call, err)
	}
	return changed(res)
}

func (w writeTx) SetDelivery(ctx context.Context, call domain.CallID, attempt int, next domain.Delivery) (bool, error) {
	// A retry of a paused rule waits as paused (ADR-0022 §6).
	res, err := w.tx.ExecContext(ctx,
		`UPDATE deliveries SET state = `+pausedRow+`, attempts = :attempts,
		   due_at = CASE WHEN `+pausedRow+` <> :state THEN NULL ELSE :due END, reason = :reason, changes = changes + 1
		 WHERE call = :call AND state = 'sending' AND attempts = :attempt`,
		sql.Named("state", string(next.State)), sql.Named("attempts", next.Attempts), sql.Named("due", nullMillis(next.DueAt)),
		sql.Named("reason", nullString(string(next.Reason))), sql.Named("call", string(call)), sql.Named("attempt", attempt))
	if err != nil {
		return false, fmt.Errorf("sqlite: set the delivery of %s to %s: %w", call, next.State, err)
	}
	return changed(res)
}

func (w writeTx) ExpireDeliveries(ctx context.Context, receivedBefore time.Time, limit int) ([]domain.Delivery, error) {
	// The subquery walks events_by_received, and the primary key finds each
	// event's deliveries. A replayed delivery counts from its latest replay
	// when that is later (ADR-0024 §7).
	rows, err := w.tx.QueryContext(ctx,
		`UPDATE deliveries SET state = 'failed', reason = 'expired', due_at = NULL, changes = changes + 1
		 WHERE call IN (
		   SELECT d.call FROM events e JOIN deliveries d ON d.event = e.id
		   WHERE e.received_at < :before AND d.state IN ('pending', 'paused')
		     AND (d.replay IS NULL OR (SELECT r.at FROM replays r WHERE r.id = d.replay) < :before)
		   ORDER BY e.received_at LIMIT :limit)
		 RETURNING `+deliveryRead,
		sql.Named("before", receivedBefore.UnixMilli()), sql.Named("limit", limit))
	if err != nil {
		return nil, fmt.Errorf("sqlite: expire deliveries: %w", err)
	}
	out, err := scanDeliveries(rows)
	if err != nil {
		return nil, fmt.Errorf("sqlite: expire deliveries: %w", err)
	}
	return out, nil
}

// changed reports whether an UPDATE matched its one row.
func changed(res sql.Result) (bool, error) {
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("sqlite: rows affected: %w", err)
	}
	return n == 1, nil
}

func (w writeTx) DeleteEvents(ctx context.Context, receivedBefore time.Time, limit int) error {
	// The subquery walks events_by_received; ON DELETE CASCADE takes the
	// deliveries and outbox rows. An event with a delivery replayed since is
	// kept 7 days after that replay (ADR-0024 §7), and one waiting to go to
	// the team hub until its row expires (ADR-0035 §5).
	_, err := w.tx.ExecContext(ctx,
		`DELETE FROM events WHERE id IN (
		   SELECT id FROM events
		   WHERE received_at < :before
		     AND NOT EXISTS (SELECT 1 FROM deliveries WHERE event = events.id AND state IN ('pending', 'paused', 'sending'))
		     AND NOT EXISTS (SELECT 1 FROM deliveries d JOIN replays r ON r.id = d.replay
		                     WHERE d.event = events.id AND r.at >= :before)
		     AND NOT EXISTS (SELECT 1 FROM upstream_outbox WHERE event = events.id AND state = 'waiting')
		   ORDER BY received_at LIMIT :limit)`,
		sql.Named("before", receivedBefore.UnixMilli()), sql.Named("limit", limit))
	if err != nil {
		return fmt.Errorf("sqlite: delete events: %w", err)
	}
	return nil
}

func scanEvent(s scanner) (domain.EventRecord, error) {
	var (
		id, app, event, version, payload string
		receivedAt                       int64
		problems, key                    sql.NullString
		ruleSet                          sql.NullInt64
	)
	if err := s.Scan(&id, &app, &event, &version, &receivedAt, &payload, &problems, &ruleSet, &key); err != nil {
		return domain.EventRecord{}, err
	}
	v, err := domain.ParseVersion(version)
	if err != nil {
		return domain.EventRecord{}, fmt.Errorf("version: %w", err)
	}
	e := domain.EventRecord{
		ID: domain.EventID(id), App: domain.AppID(app), Event: event, Version: v,
		ReceivedAt: fromMillis(receivedAt), Payload: []byte(payload), RuleSet: int(ruleSet.Int64),
		IdempotencyKey: key.String,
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
		d, err := scanDelivery(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func scanDelivery(s scanner) (domain.Delivery, error) {
	var (
		d                          domain.Delivery
		event, rule, call, app, st string
		params, problems, reason   sql.NullString
		dueAt                      sql.NullInt64
		replay                     replayRow
	)
	err := s.Scan(append([]any{
		&event, &rule, &d.RuleSet, &call, &app, &params, &problems, &st, &d.Attempts, &dueAt, &reason,
		&d.Changes, &d.Base,
	}, replay.dest()...)...)
	if err != nil {
		return domain.Delivery{}, err
	}
	d.Replay = replay.delivery()
	d.Event, d.Rule, d.Call, d.App = domain.EventID(event), domain.RuleID(rule), domain.CallID(call), domain.AppID(app)
	d.State, d.DueAt, d.Reason = domain.DeliveryState(st), fromNullMillis(dueAt), domain.FailReason(reason.String)
	if params.Valid {
		d.Params = []byte(params.String)
	}
	if problems.Valid {
		var err error
		if d.Problems, err = decodeProblems(problems.String); err != nil {
			return domain.Delivery{}, err
		}
	}
	return d, nil
}
