package domain

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The Events feed's read model (ADR-0015): one row per event with its
// deliveries, its status, the filters of the list and the stats of the
// header and chart.

// EventStatus is an event's status, derived from its deliveries
// (ADR-0015 §2). The list is closed.
type EventStatus string

// The statuses of an event, worst first.
const (
	// EventFailed means the event broke its contract, or a delivery failed.
	EventFailed EventStatus = "failed"
	// EventPaused means a delivery waits for its rule to resume
	// (ADR-0022 §6).
	EventPaused EventStatus = "paused"
	// EventRetrying means a delivery waits for or makes a second or later
	// attempt.
	EventRetrying EventStatus = "retrying"
	// EventPending means a delivery waits for or makes its first attempt.
	EventPending EventStatus = "pending"
	// EventUnmatched means the event matched no rule.
	EventUnmatched EventStatus = "unmatched"
	// EventDelivered means every delivery was delivered.
	EventDelivered EventStatus = "delivered"
)

// EventStatuses returns every status, worst first. Each call returns a new
// slice.
func EventStatuses() []EventStatus {
	return []EventStatus{EventFailed, EventPaused, EventRetrying, EventPending, EventUnmatched, EventDelivered}
}

// StatusOf is the status of an event that broke its contract when valid is
// false, with deliveries ds. The first line of ADR-0015 §2's table that
// matches wins, so the worst delivery decides.
func StatusOf(valid bool, ds []Delivery) EventStatus {
	if !valid {
		return EventFailed
	}
	if len(ds) == 0 {
		return EventUnmatched
	}
	worst := EventDelivered
	for _, d := range ds {
		if s := deliveryStatus(d); worse(s, worst) {
			worst = s
		}
	}
	return worst
}

// deliveryStatus is what one delivery makes its event, on its own. It
// counts the run, so a replay starts pending (ADR-0024 §2).
func deliveryStatus(d Delivery) EventStatus {
	switch d.State {
	case DeliveryFailed:
		return EventFailed
	case DeliveryPaused:
		return EventPaused
	case DeliveryPending:
		if d.Run() >= 1 {
			return EventRetrying
		}
		return EventPending
	case DeliverySending:
		if d.Run() >= 2 {
			return EventRetrying
		}
		return EventPending
	case DeliveryDelivered:
		return EventDelivered
	}
	return EventDelivered
}

// worse reports whether a comes before b in EventStatuses.
func worse(a, b EventStatus) bool {
	all := EventStatuses()
	return slices.Index(all, a) < slices.Index(all, b)
}

// AttemptSummary is a delivery's newest recorded attempt, without bodies.
type AttemptSummary struct {
	Attempt   int
	Outcome   CallOutcome
	StartedAt time.Time
	// Duration is 0 when nothing was sent.
	Duration time.Duration
}

// DeliverySummary is a delivery as the feed shows it: its stored state, the
// action it calls and how many attempts its rule allows, and its newest
// attempt. A list read leaves the embedded Params and Problems empty.
type DeliverySummary struct {
	Delivery
	Action string
	// MaxAttempts is the retry.attempts of the rule revision the delivery
	// names.
	MaxAttempts int
	// Last is nil before an attempt is recorded.
	Last *AttemptSummary
}

// EventSummary is one row of the Events feed: an event with its deliveries,
// without bodies.
type EventSummary struct {
	ID         EventID
	App        AppID
	Event      string
	ReceivedAt time.Time
	// Valid is false when the event broke its app's contract. It then has
	// no deliveries.
	Valid bool
	// Deliveries are sorted by rule.
	Deliveries []DeliverySummary
}

// Status is the row's status (ADR-0015 §2).
func (e EventSummary) Status() EventStatus {
	ds := make([]Delivery, len(e.Deliveries))
	for i, d := range e.Deliveries {
		ds[i] = d.Delivery
	}
	return StatusOf(e.Valid, ds)
}

// Changes is the sum of its deliveries' Changes. Of two copies of a row,
// the one with more changes is newer (ADR-0015 §8).
func (e EventSummary) Changes() int {
	n := 0
	for _, d := range e.Deliveries {
		n += d.Changes
	}
	return n
}

// DeliveryDetail is a delivery with its input, or its map's problems, and
// every recorded attempt.
type DeliveryDetail struct {
	DeliverySummary
	// Calls are the delivery's attempts, oldest first. It is empty once the
	// call log has deleted them.
	Calls []CallRecord
}

// NewDeliveryDetail joins a stored delivery with the rule it names and the
// records of its call.
func NewDeliveryDetail(d Delivery, r Rule, calls []CallRecord) DeliveryDetail {
	calls = slices.Clone(calls)
	slices.SortFunc(calls, func(a, b CallRecord) int { return cmp.Compare(a.Attempt, b.Attempt) })
	out := DeliveryDetail{
		DeliverySummary: DeliverySummary{Delivery: d, Action: r.Call.Action, MaxAttempts: r.Retry.Attempts},
		Calls:           calls,
	}
	if len(calls) > 0 {
		newest := calls[len(calls)-1]
		out.Last = &AttemptSummary{
			Attempt: newest.Attempt, Outcome: newest.Outcome, StartedAt: newest.StartedAt, Duration: newest.Duration,
		}
	}
	return out
}

// EventDetail is an event with everything the Events page's detail panel
// shows (ADR-0015 §5).
type EventDetail struct {
	Record     EventRecord
	Deliveries []DeliveryDetail
}

// Summary is the detail's row.
func (e EventDetail) Summary() EventSummary {
	out := EventSummary{
		ID: e.Record.ID, App: e.Record.App, Event: e.Record.Event, ReceivedAt: e.Record.ReceivedAt,
		Valid: e.Record.Problems == nil, Deliveries: make([]DeliverySummary, len(e.Deliveries)),
	}
	for i, d := range e.Deliveries {
		out.Deliveries[i] = d.DeliverySummary
	}
	return out
}

// EventFilter narrows the Events feed (ADR-0015 §4). Its parts combine with
// AND, and a zero part matches everything.
type EventFilter struct {
	// App matches events that came from the app or call it.
	App AppID
	// Rule matches events with a delivery for the rule.
	Rule RuleID
	// On matches events whose <app>.<event> is this one (ADR-0026 §5).
	On EventAddress
	// Statuses matches events whose status is one of them.
	Statuses []EventStatus
	// Q matches by text or by id: see Matches.
	Q string
}

var (
	eventIDPattern = regexp.MustCompile(`^evt_[0-9A-HJKMNP-TV-Z]{26}$`)
	callIDPattern  = regexp.MustCompile(`^call_[0-9a-f]{16}([0-9a-f]{16})?$`)
)

// IDQuery reports whether Q has the shape of an event id or a call id. Such
// a Q matches only by id, so a store can answer it from one event.
func (f EventFilter) IDQuery() bool {
	return eventIDPattern.MatchString(f.Q) || callIDPattern.MatchString(f.Q)
}

// Matches reports whether the row passes the filter. It is the reference
// for every row of ADR-0015 §4's table, and stores answer the same:
//
//   - App: the event came from the app, or one of its deliveries calls it.
//   - Rule: one of its deliveries is for the rule.
//   - On: its app and event are On's.
//   - Statuses: its status is one of them.
//   - Q: when Q has the shape of an id, the event's id or one of its call
//     ids is Q. Otherwise Q in lower case is part of <app>.<event>.
func (f EventFilter) Matches(e EventSummary) bool {
	if f.App != "" && e.App != f.App && !slices.ContainsFunc(e.Deliveries, func(d DeliverySummary) bool { return d.App == f.App }) {
		return false
	}
	if f.Rule != "" && !slices.ContainsFunc(e.Deliveries, func(d DeliverySummary) bool { return d.Rule == f.Rule }) {
		return false
	}
	if f.On != (EventAddress{}) && (e.App != f.On.App || e.Event != f.On.Event) {
		return false
	}
	if len(f.Statuses) > 0 && !slices.Contains(f.Statuses, e.Status()) {
		return false
	}
	switch {
	case f.Q == "":
		return true
	case f.IDQuery():
		return string(e.ID) == f.Q || slices.ContainsFunc(e.Deliveries, func(d DeliverySummary) bool { return string(d.Call) == f.Q })
	default:
		return strings.Contains(string(e.App)+"."+e.Event, strings.ToLower(f.Q))
	}
}

// The bounds of a list read (ADR-0015 §3, §4).
const (
	// DefaultEventLimit is how many events a page holds when the query
	// doesn't say.
	DefaultEventLimit = 50
	// MaxEventLimit is the most a page holds.
	MaxEventLimit = 200
	// EventCandidates is the most events one list read looks at, so a rare
	// match costs several short requests, never one long one.
	EventCandidates = 5000
)

// EventQuery asks for one page of the feed.
type EventQuery struct {
	Filter EventFilter
	// Before, when set, asks only for events older than it.
	Before EventID
	// Limit is from 1 to MaxEventLimit.
	Limit int
}

// EventPage is one page of the feed, newest first. It can hold fewer than
// the query's limit and still have a Next.
type EventPage struct {
	Events []EventSummary
	// Next is the Before of the next page, or empty when nothing older
	// matches.
	Next EventID
}

// InvalidQueryError reports a query that breaks its definition in
// hub-api.schema.json. Problems point into the query as a JSON object:
// /limit, /status.
type InvalidQueryError struct {
	Problems []validate.Problem
}

func (e *InvalidQueryError) Error() string {
	return "query " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ParseEventQuery checks a list query, as a JSON object with one member per
// parameter, against EventQuery in hub-api.schema.json. It returns an
// *InvalidQueryError for a query that breaks it.
func ParseEventQuery(doc []byte) (EventQuery, error) {
	if err := checkQuery("EventQuery", doc); err != nil {
		return EventQuery{}, err
	}
	var d struct {
		App    string `json:"app"`
		Rule   string `json:"rule"`
		On     string `json:"on"`
		Status string `json:"status"`
		Q      string `json:"q"`
		Before string `json:"before"`
		Limit  *int   `json:"limit"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return EventQuery{}, fmt.Errorf("decode the query: %w", err)
	}
	q := EventQuery{
		Filter: EventFilter{App: AppID(d.App), Rule: RuleID(d.Rule), Q: d.Q},
		Before: EventID(d.Before),
		Limit:  DefaultEventLimit,
	}
	if d.Limit != nil {
		q.Limit = *d.Limit
	}
	if d.On != "" {
		// EventQuery's pattern puts exactly one dot after the app id.
		app, event, _ := strings.Cut(d.On, ".")
		q.Filter.On = EventAddress{App: AppID(app), Event: event}
	}
	if d.Status != "" {
		for s := range strings.SplitSeq(d.Status, ",") {
			if !slices.Contains(q.Filter.Statuses, EventStatus(s)) {
				q.Filter.Statuses = append(q.Filter.Statuses, EventStatus(s))
			}
		}
	}
	return q, nil
}

// checkQuery checks doc against a definition of hub-api.schema.json.
func checkQuery(def string, doc []byte) error {
	err := validate.HubAPI(def, doc)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		return &InvalidQueryError{Problems: invalid.Problems}
	case err != nil:
		return fmt.Errorf("check the query: %w", err)
	}
	return nil
}
