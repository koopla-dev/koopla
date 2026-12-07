package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The reads of the Events feed (ADR-0015 §3–§6,
// migrations/0009_events_feed.sql).

// statusExpr is an event's status (ADR-0015 §2) in SQL, for the event
// aliased e: one aggregate over its deliveries through their primary key.
// It is the one copy of domain.StatusOf in SQL, which the list's filter and
// the stats both use; a test holds the two together.
const statusExpr = `(SELECT CASE
    WHEN e.problems IS NOT NULL THEN 'failed'
    WHEN count(*) = 0 THEN 'unmatched'
    WHEN max(s.state = 'failed') THEN 'failed'
    WHEN max(s.state = 'paused') THEN 'paused'
    WHEN max((s.state = 'pending' AND s.attempts > s.base) OR (s.state = 'sending' AND s.attempts > s.base + 1)) THEN 'retrying'
    WHEN max(s.state IN ('pending', 'sending')) THEN 'pending'
    ELSE 'delivered'
  END FROM deliveries s WHERE s.event = e.id)`

// firstTryExpr is 1 for an event aliased e that matched a rule and whose
// every delivery was delivered on its first attempt, and 0 otherwise.
const firstTryExpr = `(SELECT count(*) > 0 AND min(f.state = 'delivered' AND f.attempts = 1)
  FROM deliveries f WHERE f.event = e.id)`

// beforeAll is a `before` that sorts after every event id, for a list that
// starts at the newest: ids are evt_ and Crockford base32.
const beforeAll = "evt_~"

// The candidate sources of ADR-0015 §4. Each yields at most
// domain.EventCandidates event ids below :before, newest first, from an
// index whose order is the event id. A source of two parts limits each, so
// it never sorts more than twice the cap.
const (
	sourceID = `SELECT id FROM events WHERE id = :q AND id < :before
	  UNION SELECT event FROM deliveries WHERE call = :q AND event < :before`
	sourceFailed  = `SELECT * FROM (SELECT event AS id FROM deliveries WHERE state = 'failed' AND event < :before ORDER BY event DESC LIMIT :cap)`
	sourceInvalid = `SELECT * FROM (SELECT id FROM events WHERE problems IS NOT NULL AND id < :before ORDER BY id DESC LIMIT :cap)`
	// The condition repeats deliveries_retrying's, so SQLite can use it.
	sourceRetrying = `SELECT * FROM (SELECT event AS id FROM deliveries
	  WHERE ((state = 'pending' AND attempts > base) OR (state = 'sending' AND attempts > base + 1)) AND event < :before
	  ORDER BY event DESC LIMIT :cap)`
	// Paused deliveries are few and short-lived (72 hours at most), so this
	// source reads them through deliveries_paused and sorts them.
	sourcePaused = `SELECT * FROM (SELECT event AS id FROM deliveries WHERE state = 'paused' AND event < :before
	  ORDER BY event DESC LIMIT :cap)`
	sourceRule = `SELECT event AS id FROM deliveries WHERE rule = :rule AND event < :before ORDER BY event DESC LIMIT :cap`
	// An event's name is checked on the rows events_by_app reads, so on
	// needs no index of its own (ADR-0026 §5).
	sourceOn  = `SELECT id FROM events WHERE app = :onapp AND event = :onevent AND id < :before ORDER BY id DESC LIMIT :cap`
	sourceApp = `SELECT * FROM (SELECT id FROM events WHERE app = :app AND id < :before ORDER BY id DESC LIMIT :cap)
	  UNION SELECT * FROM (SELECT event AS id FROM deliveries WHERE app = :app AND event < :before ORDER BY event DESC LIMIT :cap)`
	sourceAll = `SELECT id FROM events WHERE id < :before ORDER BY id DESC LIMIT :cap`
)

// candidateSource picks the source for f, in ADR-0015 §4's order: an id,
// the failed, paused and retrying sets, the rule, the on event, the app,
// every event.
func candidateSource(f domain.EventFilter) string {
	problems := len(f.Statuses) > 0 && !slices.ContainsFunc(f.Statuses, func(s domain.EventStatus) bool {
		return s != domain.EventFailed && s != domain.EventPaused && s != domain.EventRetrying
	})
	switch {
	case f.Q != "" && f.IDQuery():
		return sourceID
	case problems:
		var parts []string
		if slices.Contains(f.Statuses, domain.EventFailed) {
			parts = append(parts, sourceFailed, sourceInvalid)
		}
		if slices.Contains(f.Statuses, domain.EventPaused) {
			parts = append(parts, sourcePaused)
		}
		if slices.Contains(f.Statuses, domain.EventRetrying) {
			parts = append(parts, sourceRetrying)
		}
		return strings.Join(parts, " UNION ")
	case f.Rule != "":
		return sourceRule
	case f.On != (domain.EventAddress{}):
		return sourceOn
	case f.App != "":
		return sourceApp
	default:
		return sourceAll
	}
}

// matchExpr is domain.EventFilter.Matches in SQL, for the event aliased e,
// with the filter's parts as named parameters. A part left empty matches.
const matchExpr = `(:app = '' OR e.app = :app OR EXISTS (SELECT 1 FROM deliveries a WHERE a.event = e.id AND a.app = :app))
  AND (:rule = '' OR EXISTS (SELECT 1 FROM deliveries r WHERE r.event = e.id AND r.rule = :rule))
  AND (:onapp = '' OR (e.app = :onapp AND e.event = :onevent))
  AND (:statuses = '[]' OR ` + statusExpr + ` IN (SELECT value FROM json_each(:statuses)))
  AND (:q = ''
    OR (:idq AND (e.id = :q OR EXISTS (SELECT 1 FROM deliveries c WHERE c.event = e.id AND c.call = :q)))
    OR (NOT :idq AND instr(e.app || '.' || e.event, lower(:q)) > 0))`

// listQuery returns the first domain.EventCandidates candidates of source,
// newest first, each with whether it matches the filter.
func listQuery(source string) string {
	return `SELECT cand.id, ` + matchExpr + `
	  FROM (SELECT id FROM (` + source + `) ORDER BY id DESC LIMIT :cap) cand
	  JOIN events e ON e.id = cand.id ORDER BY cand.id DESC`
}

// listArgs are the named parameters of listQuery and its sources.
func listArgs(q domain.EventQuery) ([]any, error) {
	statuses, err := json.Marshal(q.Filter.Statuses)
	if err != nil {
		return nil, fmt.Errorf("encode statuses: %w", err)
	}
	if q.Filter.Statuses == nil {
		statuses = []byte("[]")
	}
	before := string(q.Before)
	if before == "" {
		before = beforeAll
	}
	return []any{
		sql.Named("app", string(q.Filter.App)),
		sql.Named("rule", string(q.Filter.Rule)),
		sql.Named("onapp", string(q.Filter.On.App)),
		sql.Named("onevent", q.Filter.On.Event),
		sql.Named("statuses", string(statuses)),
		sql.Named("q", q.Filter.Q),
		sql.Named("idq", q.Filter.IDQuery()),
		sql.Named("before", before),
		sql.Named("cap", domain.EventCandidates),
	}, nil
}

func (r readTx) ListEvents(ctx context.Context, q domain.EventQuery) (domain.EventPage, error) {
	args, err := listArgs(q)
	if err != nil {
		return domain.EventPage{}, fmt.Errorf("sqlite: list events: %w", err)
	}
	ids, next, err := r.matches(ctx, q, args)
	if err != nil {
		return domain.EventPage{}, fmt.Errorf("sqlite: list events: %w", err)
	}
	events, err := r.EventsByID(ctx, ids)
	if err != nil {
		return domain.EventPage{}, err
	}
	return domain.EventPage{Events: events, Next: next}, nil
}

// matches reads candidates until it has q.Limit matches and one more, or the
// source ends. next is the last match when one more matches, the last
// candidate when the source stopped at its cap, and empty when nothing older
// matches.
func (r readTx) matches(ctx context.Context, q domain.EventQuery, args []any) (ids []domain.EventID, next domain.EventID, err error) {
	rows, err := r.tx.QueryContext(ctx, listQuery(candidateSource(q.Filter)), args...)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = rows.Close() }()
	candidates := 0
	var last string
	for rows.Next() {
		var ok bool
		if err := rows.Scan(&last, &ok); err != nil {
			return nil, "", err
		}
		candidates++
		if !ok {
			continue
		}
		if len(ids) == q.Limit {
			return ids, ids[len(ids)-1], nil
		}
		ids = append(ids, domain.EventID(last))
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	if candidates >= domain.EventCandidates {
		return ids, domain.EventID(last), nil
	}
	return ids, "", nil
}

// summaryDeliveryQuery reads the deliveries of the events in a JSON array,
// with the action and the attempts their rule allows, their newest attempt
// without bodies through the call log's primary key, and their latest
// replay through the replays table's.
const summaryDeliveryQuery = `SELECT d.event, d.rule, d.rule_set, d.call, d.app, d.state, d.attempts, d.due_at, d.reason, d.changes,
    d.base, d.replay, rp.at, rp.actor, rp.against,
    substr(json_extract(r.document, '$.call'), instr(json_extract(r.document, '$.call'), '.') + 1),
    coalesce(json_extract(r.document, '$.retry.attempts'), :defaultAttempts),
    c.attempt, c.outcome, c.started_at, c.duration_ms
  FROM deliveries d
  JOIN rules r ON r.revision = d.rule_set AND r.id = d.rule
  LEFT JOIN calls c ON c.id = d.call AND c.attempt = (SELECT max(attempt) FROM calls WHERE id = d.call)
  LEFT JOIN replays rp ON rp.id = d.replay
  WHERE d.event IN (SELECT value FROM json_each(:ids))
  ORDER BY d.event, d.rule`

func (r readTx) EventsByID(ctx context.Context, ids []domain.EventID) ([]domain.EventSummary, error) {
	if len(ids) == 0 {
		return []domain.EventSummary{}, nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, fmt.Errorf("sqlite: events by id: %w", err)
	}
	rows, err := r.tx.QueryContext(ctx,
		`SELECT id, app, event, received_at, problems IS NULL FROM events
		 WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id DESC`, string(list))
	if err != nil {
		return nil, fmt.Errorf("sqlite: events by id: %w", err)
	}
	out, index, err := scanSummaries(rows)
	if err != nil {
		return nil, fmt.Errorf("sqlite: events by id: %w", err)
	}
	rows, err = r.tx.QueryContext(ctx, summaryDeliveryQuery,
		sql.Named("ids", string(list)), sql.Named("defaultAttempts", domain.DefaultRetry.Attempts))
	if err != nil {
		return nil, fmt.Errorf("sqlite: deliveries by event: %w", err)
	}
	if err := scanDeliverySummaries(rows, out, index); err != nil {
		return nil, fmt.Errorf("sqlite: deliveries by event: %w", err)
	}
	return out, nil
}

func scanSummaries(rows *sql.Rows) ([]domain.EventSummary, map[domain.EventID]int, error) {
	defer func() { _ = rows.Close() }()
	out := []domain.EventSummary{}
	index := map[domain.EventID]int{}
	for rows.Next() {
		var (
			id, app, event string
			receivedAt     int64
			e              domain.EventSummary
		)
		if err := rows.Scan(&id, &app, &event, &receivedAt, &e.Valid); err != nil {
			return nil, nil, err
		}
		e.ID, e.App, e.Event, e.ReceivedAt = domain.EventID(id), domain.AppID(app), event, fromMillis(receivedAt)
		index[e.ID] = len(out)
		out = append(out, e)
	}
	return out, index, rows.Err()
}

// scanDeliverySummaries adds each delivery to its event in out.
func scanDeliverySummaries(rows *sql.Rows, out []domain.EventSummary, index map[domain.EventID]int) error {
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var (
			d                          domain.DeliverySummary
			event, rule, call, app, st string
			reason                     sql.NullString
			dueAt                      sql.NullInt64
			attempt, started, duration sql.NullInt64
			outcome                    sql.NullString
			replay                     replayRow
		)
		dest := append([]any{&event, &rule, &d.RuleSet, &call, &app, &st, &d.Attempts, &dueAt, &reason, &d.Changes, &d.Base},
			replay.dest()...)
		err := rows.Scan(append(dest, &d.Action, &d.MaxAttempts, &attempt, &outcome, &started, &duration)...)
		if err != nil {
			return err
		}
		d.Replay = replay.delivery()
		d.Event, d.Rule, d.Call, d.App = domain.EventID(event), domain.RuleID(rule), domain.CallID(call), domain.AppID(app)
		d.State, d.DueAt, d.Reason = domain.DeliveryState(st), fromNullMillis(dueAt), domain.FailReason(reason.String)
		if attempt.Valid {
			d.Last = &domain.AttemptSummary{
				Attempt: int(attempt.Int64), Outcome: domain.CallOutcome(outcome.String),
				StartedAt: fromMillis(started.Int64), Duration: time.Duration(duration.Int64) * time.Millisecond,
			}
		}
		if i, ok := index[d.Event]; ok {
			out[i].Deliveries = append(out[i].Deliveries, d)
		}
	}
	return rows.Err()
}

// eventCountsQuery counts the events received in [:since, :until) by
// bucket, walking events_by_received, with statusExpr and firstTryExpr for
// what each is now.
const eventCountsQuery = `SELECT k, count(*), sum(st = 'delivered'), sum(st = 'failed'), sum(matched), sum(first)
  FROM (SELECT (e.received_at - :since) / :bucket AS k, ` + statusExpr + ` AS st,
          e.problems IS NULL AND EXISTS (SELECT 1 FROM deliveries m WHERE m.event = e.id) AS matched,
          ` + firstTryExpr + ` AS first
        FROM events e WHERE e.received_at >= :since AND e.received_at < :until)
  GROUP BY k`

func (r readTx) EventCounts(ctx context.Context, since, until time.Time, bucket time.Duration) ([]domain.EventBucketCount, error) {
	rows, err := r.tx.QueryContext(ctx, eventCountsQuery,
		sql.Named("since", since.UnixMilli()), sql.Named("until", until.UnixMilli()), sql.Named("bucket", bucket.Milliseconds()))
	if err != nil {
		return nil, fmt.Errorf("sqlite: event counts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.EventBucketCount
	for rows.Next() {
		var (
			k int64
			c domain.EventBucketCount
		)
		if err := rows.Scan(&k, &c.Events, &c.Delivered, &c.Failed, &c.Matched, &c.FirstTry); err != nil {
			return nil, fmt.Errorf("sqlite: event counts: %w", err)
		}
		c.Start = since.Add(time.Duration(k) * bucket)
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: event counts: %w", err)
	}
	return out, nil
}

func (r readTx) LatestEventAt(ctx context.Context) (time.Time, bool, error) {
	var latest sql.NullInt64
	if err := r.tx.QueryRowContext(ctx, `SELECT max(received_at) FROM events`).Scan(&latest); err != nil {
		return time.Time{}, false, fmt.Errorf("sqlite: latest event: %w", err)
	}
	if !latest.Valid {
		return time.Time{}, false, nil
	}
	return fromMillis(latest.Int64), true, nil
}
