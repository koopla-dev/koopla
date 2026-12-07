package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and bodies of the Events feed (ADR-0015 §3, §5, §6): EventPage,
// EventDetail and EventStats in hub-api.schema.json.

// listEvents answers GET /api/v1/events.
func (a *api) listEvents(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query(), "limit")
	if err != nil {
		a.fail(w, r, err)
		return
	}
	q, err := domain.ParseEventQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	page, err := a.eventLog.List(r.Context(), who, q)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := eventPageBody{Events: make([]eventSummaryBody, 0, len(page.Events))}
	for _, e := range page.Events {
		out.Events = append(out.Events, eventSummary(e))
	}
	if page.Next != "" {
		next := string(page.Next)
		out.Next = &next
	}
	writeJSON(w, http.StatusOK, out)
}

// readEvent answers GET /api/v1/events/{id}.
func (a *api) readEvent(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	d, err := a.eventLog.Read(r.Context(), who, domain.EventID(r.PathValue("id")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, eventDetail(d))
}

// eventStats answers GET /api/v1/event-stats.
func (a *api) eventStats(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	rng, err := domain.ParseEventStatsQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	s, err := a.eventLog.Stats(r.Context(), who, rng)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, eventStatsBody(s))
}

// queryDocument turns a query string into the JSON object the spec checks
// (ADR-0015 §3): one member per parameter, a string, or an array of strings
// when it is given more than once, which the schema then refuses. A
// parameter in integers whose value is digits is a number.
func queryDocument(query url.Values, integers ...string) ([]byte, error) {
	doc := make(map[string]any, len(query))
	for name, values := range query {
		if len(values) > 1 {
			doc[name] = values
			continue
		}
		doc[name] = values[0]
		for _, n := range integers {
			if n != name {
				continue
			}
			if i, err := strconv.ParseInt(values[0], 10, 32); err == nil {
				doc[name] = i
			}
		}
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return nil, fmt.Errorf("encode the query: %w", err)
	}
	return out, nil
}

type eventPageBody struct {
	Events []eventSummaryBody `json:"events"`
	// Next is null when nothing older matches.
	Next *string `json:"next"`
}

type eventSummaryBody struct {
	ID         string                `json:"id"`
	App        string                `json:"app"`
	Event      string                `json:"event"`
	ReceivedAt string                `json:"receivedAt"`
	Valid      bool                  `json:"valid"`
	Status     string                `json:"status"`
	Changes    int                   `json:"changes"`
	Deliveries []deliverySummaryBody `json:"deliveries"`
}

type deliverySummaryBody struct {
	Rule        string `json:"rule"`
	Call        string `json:"call"`
	App         string `json:"app"`
	Action      string `json:"action"`
	State       string `json:"state"`
	Attempts    int    `json:"attempts"`
	MaxAttempts int    `json:"maxAttempts"`
	// DueAt is set exactly while pending, and Reason while failed.
	DueAt  string `json:"dueAt,omitempty"`
	Reason string `json:"reason,omitempty"`
	// Last is null before an attempt is recorded.
	Last *attemptSummaryBody `json:"last"`
	// Replay is null before a replay.
	Replay *deliveryReplayBody `json:"replay"`
}

type attemptSummaryBody struct {
	Attempt    int    `json:"attempt"`
	Outcome    string `json:"outcome"`
	StartedAt  string `json:"startedAt"`
	DurationMs int64  `json:"durationMs"`
}

type eventDetailBody struct {
	ID         string          `json:"id"`
	App        string          `json:"app"`
	Event      string          `json:"event"`
	ReceivedAt string          `json:"receivedAt"`
	Valid      bool            `json:"valid"`
	Status     string          `json:"status"`
	Changes    int             `json:"changes"`
	Version    string          `json:"version"`
	Payload    json.RawMessage `json:"payload"`
	// Problems are set exactly when Valid is false.
	Problems []problemItem `json:"problems,omitempty"`
	// RuleSet is null when no set was active or the event broke its
	// contract.
	RuleSet    *int                 `json:"ruleSet"`
	Deliveries []deliveryDetailBody `json:"deliveries"`
}

type deliveryDetailBody struct {
	deliverySummaryBody
	// Input is left out when the map failed, and Problems are its problems
	// then, and while a paused or released delivery waits to be mapped
	// (ADR-0022 §6).
	Input    json.RawMessage   `json:"input,omitempty"`
	Problems []problemItem     `json:"problems,omitempty"`
	Calls    []callAttemptBody `json:"calls"`
}

// callAttemptBody is one recorded attempt. Members that don't apply are
// left out.
type callAttemptBody struct {
	Attempt    int             `json:"attempt"`
	StartedAt  string          `json:"startedAt"`
	DurationMs int64           `json:"durationMs"`
	Outcome    string          `json:"outcome"`
	Reason     string          `json:"reason,omitempty"`
	HTTPStatus int             `json:"httpStatus,omitempty"`
	ErrorCode  *int            `json:"errorCode,omitempty"`
	Version    string          `json:"version,omitempty"`
	Response   json.RawMessage `json:"response,omitempty"`
	Problems   []problemItem   `json:"problems,omitempty"`
	Detail     string          `json:"detail,omitempty"`
	// Pinned is the version the input was checked against, when the rule
	// was pinned to one (ADR-0022 §5).
	Pinned string `json:"pinned,omitempty"`
}

type eventStatsResponse struct {
	At                string            `json:"at"`
	Range             string            `json:"range"`
	BucketSeconds     int               `json:"bucketSeconds"`
	Buckets           []eventBucketBody `json:"buckets"`
	Events            int               `json:"events"`
	Failed            int               `json:"failed"`
	DeliveredFirstTry *float64          `json:"deliveredFirstTry"`
}

type eventBucketBody struct {
	Events    int `json:"events"`
	Delivered int `json:"delivered"`
	Failed    int `json:"failed"`
}

// activityMessage carries the rows of changed events (ADR-0015 §7). Gap is
// left out unless rows were dropped.
type activityMessage struct {
	Type   string             `json:"type"` // "activity"
	Gap    bool               `json:"gap,omitempty"`
	Events []eventSummaryBody `json:"events"`
}

func eventSummary(e domain.EventSummary) eventSummaryBody {
	out := eventSummaryBody{
		ID: string(e.ID), App: string(e.App), Event: e.Event, ReceivedAt: timestamp(e.ReceivedAt),
		Valid: e.Valid, Status: string(e.Status()), Changes: e.Changes(),
		Deliveries: make([]deliverySummaryBody, 0, len(e.Deliveries)),
	}
	for _, d := range e.Deliveries {
		out.Deliveries = append(out.Deliveries, deliverySummary(d))
	}
	return out
}

func deliverySummary(d domain.DeliverySummary) deliverySummaryBody {
	out := deliverySummaryBody{
		Rule: string(d.Rule), Call: string(d.Call), App: string(d.App), Action: d.Action,
		State: string(d.State), Attempts: d.Attempts, MaxAttempts: d.MaxAttempts, Reason: string(d.Reason),
		Replay: deliveryReplay(d.Delivery),
	}
	if d.State == domain.DeliveryPending {
		out.DueAt = timestamp(d.DueAt)
	}
	out.Last = attemptSummary(d.Last)
	return out
}

// attemptSummary is l's body, or nil before an attempt is recorded.
func attemptSummary(l *domain.AttemptSummary) *attemptSummaryBody {
	if l == nil {
		return nil
	}
	return &attemptSummaryBody{
		Attempt: l.Attempt, Outcome: string(l.Outcome), StartedAt: timestamp(l.StartedAt), DurationMs: l.Duration.Milliseconds(),
	}
}

func eventDetail(d domain.EventDetail) eventDetailBody {
	s := eventSummary(d.Summary())
	out := eventDetailBody{
		ID: s.ID, App: s.App, Event: s.Event, ReceivedAt: s.ReceivedAt, Valid: s.Valid, Status: s.Status,
		Changes: s.Changes, Version: d.Record.Version.String(), Payload: d.Record.Payload,
		Deliveries: make([]deliveryDetailBody, 0, len(d.Deliveries)),
	}
	if d.Record.Problems != nil {
		out.Problems = problemItems(d.Record.Problems)
	}
	if d.Record.RuleSet != 0 {
		out.RuleSet = &d.Record.RuleSet
	}
	for i, del := range d.Deliveries {
		body := deliveryDetailBody{
			deliverySummaryBody: s.Deliveries[i],
			Input:               del.Params,
			Calls:               make([]callAttemptBody, 0, len(del.Calls)),
		}
		if del.Problems != nil {
			body.Problems = problemItems(del.Problems)
		}
		for _, c := range del.Calls {
			body.Calls = append(body.Calls, callAttempt(c))
		}
		out.Deliveries = append(out.Deliveries, body)
	}
	return out
}

func callAttempt(c domain.CallRecord) callAttemptBody {
	out := callAttemptBody{
		Attempt: c.Attempt, StartedAt: timestamp(c.StartedAt), DurationMs: c.Duration.Milliseconds(),
		Outcome: string(c.Outcome), Reason: string(c.Reason), HTTPStatus: c.HTTPStatus,
		Version: c.Version.String(), Response: c.Response, Detail: c.Detail, Pinned: c.Pinned.String(),
	}
	if c.Outcome == domain.CallAppError {
		code := c.ErrorCode
		out.ErrorCode = &code
	}
	if c.Problems != nil {
		out.Problems = problemItems(c.Problems)
	}
	return out
}

func eventStatsBody(s domain.EventStats) eventStatsResponse {
	out := eventStatsResponse{
		At: timestamp(s.At), Range: string(s.Range), BucketSeconds: int(s.Bucket / time.Second),
		Buckets: make([]eventBucketBody, len(s.Buckets)), Events: s.Events, Failed: s.Failed,
		DeliveredFirstTry: s.DeliveredFirstTry,
	}
	for i, b := range s.Buckets {
		out.Buckets[i] = eventBucketBody(b)
	}
	return out
}
