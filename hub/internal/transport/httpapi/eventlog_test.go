package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// eventsEnv is a hub with the quickstart rule and one event in each state:
// delivered, retrying, failed by the app, pending, invalid, and failed by
// its map. The dispatcher doesn't run: the test moves each delivery itself.
type eventsEnv struct {
	*env
	delivered, retrying, failed, pending, invalid, mapping string
}

func newEventsEnv(t *testing.T) *eventsEnv {
	t.Helper()
	e := &eventsEnv{env: newRulesEnv(t)}
	e.applyRules(t, quickstart)

	e.delivered = e.event(t, orderPaid, http.StatusAccepted)
	e.attempt(t, e.delivered, domain.CallRecord{
		Outcome: domain.CallOK, Duration: 84 * time.Millisecond, HTTPStatus: http.StatusOK,
		Response: []byte(`{"jsonrpc":"2.0","id":"x","result":{"id":"INV-2041","status":"sent"}}`),
	})
	e.retrying = e.event(t, orderPaid, http.StatusAccepted)
	// An app error is retried.
	e.attempt(t, e.retrying, domain.CallRecord{
		Outcome: domain.CallAppError, Duration: 120 * time.Millisecond, HTTPStatus: http.StatusOK, ErrorCode: -32001,
		Response: []byte(`{"jsonrpc":"2.0","id":"x","error":{"code":-32001,"message":"Customer not found"}}`),
	})
	// A timeout of an action that isn't idempotent is not.
	e.failed = e.event(t, orderPaid, http.StatusAccepted)
	e.attempt(t, e.failed, domain.CallRecord{
		Outcome: domain.CallTimeout, Duration: 10 * time.Second, Detail: "no answer in 10s",
	})
	e.pending = e.event(t, orderPaid, http.StatusAccepted)
	e.invalid = e.event(t, `{"event": "order.shipped", "payload": {}}`, http.StatusUnprocessableEntity)
	e.mapping = e.mappingError(t, e.pending, "evt_01M95ZZZZZKFJFT2DPM84ZTC5S")
	return e
}

// event publishes doc as the shop and returns the event's id.
func (e *eventsEnv) event(t *testing.T, doc string, status int) string {
	t.Helper()
	rec := e.do(post("/api/v1/apps/shop/events", doc).as(e.operator))
	if rec.Code != status {
		t.Fatalf("publish: %d %s, want %d", rec.Code, rec.Body, status)
	}
	var body struct{ ID string }
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	e.clock.Advance(time.Second)
	return body.ID
}

// attempt claims the first attempt of the event's one delivery, records it
// as r with the hub's own fields filled in, and moves the delivery on as
// the dispatcher would.
func (e *eventsEnv) attempt(t *testing.T, event string, r domain.CallRecord) {
	t.Helper()
	ctx := t.Context()
	version, err := domain.ParseVersion("1.2.0")
	if err != nil {
		t.Fatal(err)
	}
	err = e.store.Update(ctx, func(tx core.Tx) error {
		_, ds, err := tx.Event(ctx, domain.EventID(event))
		if err != nil {
			return err
		}
		d := ds[0]
		if _, err := tx.ClaimDelivery(ctx, d.Call, 1, nil); err != nil {
			return err
		}
		d.State, d.Attempts = domain.DeliverySending, 1
		r.ID, r.Attempt, r.App, r.Action, r.Version = d.Call, 1, d.App, "create_invoice", version
		r.Rule, r.Event, r.StartedAt, r.Params = string(d.Rule), event, e.clock.Now(), d.Params
		if err := tx.AddCallRecord(ctx, r); err != nil {
			return err
		}
		next := domain.NextState(d, &r, domain.RetryPolicy{Attempts: domain.DefaultRetry.Attempts}, e.clock.Now().Add(r.Duration), 0)
		_, err = tx.SetDelivery(ctx, d.Call, 1, next)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	e.clock.Advance(time.Second)
}

// mappingError stores a copy of event as id, whose delivery's map failed:
// the hub's plan refuses a map that fails on every payload, so no applied
// rule can make one.
func (e *eventsEnv) mappingError(t *testing.T, event, id string) string {
	t.Helper()
	ctx := t.Context()
	err := e.store.Update(ctx, func(tx core.Tx) error {
		rec, ds, err := tx.Event(ctx, domain.EventID(event))
		if err != nil {
			return err
		}
		rec.ID, rec.ReceivedAt = domain.EventID(id), e.clock.Now()
		d := ds[0]
		d.Event, d.Call, d.Params, d.DueAt = rec.ID, "call_00000000000000ff", nil, time.Time{}
		d.State, d.Reason = domain.DeliveryFailed, domain.FailMappingError
		d.Problems = []validate.Problem{{
			Code: "mapping_error", At: "/map/amount",
			Message: `the map of "amount" failed: T2001 The left side of the "+" operator must evaluate to a number`,
		}}
		return tx.AddEvent(ctx, rec, []domain.Delivery{d})
	})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// TestGoldenEvents pins the Events feed's routes and problems (ADR-0015
// §3–6).
func TestGoldenEvents(t *testing.T) {
	t.Parallel()
	e := newEventsEnv(t)

	tests := []struct {
		name string
		path string
		body string // the hub-api.schema.json definition of a 2xx body
	}{
		{name: "events", path: "/api/v1/events", body: "EventPage"},
		{name: "events-page", path: "/api/v1/events?limit=2&before=" + e.failed, body: "EventPage"},
		{name: "events-filtered", path: "/api/v1/events?status=failed,retrying&app=invoicer", body: "EventPage"},
		{name: "events-search", path: "/api/v1/events?q=ORDER.PAID&rule=invoice-on-order&limit=1", body: "EventPage"},
		{name: "events-query-invalid", path: "/api/v1/events?status=failed,lost&limit=0&before=evt_1"},
		{name: "events-query-repeated", path: "/api/v1/events?app=shop&app=invoicer"},
		{name: "event-delivered", path: "/api/v1/events/" + e.delivered, body: "EventDetail"},
		{name: "event-retrying", path: "/api/v1/events/" + e.retrying, body: "EventDetail"},
		{name: "event-failed", path: "/api/v1/events/" + e.failed, body: "EventDetail"},
		{name: "event-pending", path: "/api/v1/events/" + e.pending, body: "EventDetail"},
		{name: "event-invalid-detail", path: "/api/v1/events/" + e.invalid, body: "EventDetail"},
		{name: "event-mapping-error", path: "/api/v1/events/" + e.mapping, body: "EventDetail"},
		{name: "event-not-found", path: "/api/v1/events/evt_01M95ZZZZZKFJFT2DPM84ZTC59"},
		{name: "event-stats", path: "/api/v1/event-stats?range=15m", body: "EventStats"},
		{name: "event-stats-default", path: "/api/v1/event-stats", body: "EventStats"},
		{name: "event-stats-invalid", path: "/api/v1/event-stats?range=2h"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			checkGolden(t, tt.name, tt.body, e.do(get(tt.path).as(e.operator)))
		})
	}
}

// TestGoldenEventStatsEmpty pins stats with no events: no rate.
func TestGoldenEventStatsEmpty(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	checkGolden(t, "event-stats-empty", "EventStats", e.do(get("/api/v1/event-stats?range=7d").as(e.operator)))
}

// TestEventsAreForTheOperator checks that an app's token reads no events
// (ADR-0015 §3).
func TestEventsAreForTheOperator(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	app := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret

	for _, path := range []string{"/api/v1/events", "/api/v1/events/evt_01M95ZZZZZKFJFT2DPM84ZTC5S", "/api/v1/event-stats"} {
		if rec := e.do(get(path).as(app)); rec.Code != http.StatusForbidden {
			t.Errorf("GET %s as an app: %d, want 403", path, rec.Code)
		}
		if rec := e.do(get(path)); rec.Code != http.StatusUnauthorized {
			t.Errorf("GET %s without a token: %d, want 401", path, rec.Code)
		}
	}
}

// TestStreamSendsActivity checks ADR-0015 §7 on the stream: the row of a
// changed event, and after a gap, a message with the gap first and then
// the rows in messages of at most 200.
func TestStreamSendsActivity(t *testing.T) {
	t.Parallel()
	e := &eventsEnv{env: newRulesEnv(t)}
	e.applyRules(t, quickstart)
	s := openStream(t, e.handler, e.operator)
	s.data() // the hub

	id := e.event(t, orderPaid, http.StatusAccepted)
	e.activity.Send(t.Context())
	msg := s.activity()
	if msg.Gap || len(msg.Events) != 1 || msg.Events[0].ID != id || msg.Events[0].Status != "pending" {
		t.Fatalf("after a publish: %+v, want the pending row of %s", msg, id)
	}

	var row []domain.EventSummary
	err := e.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		row, err = tx.EventsByID(t.Context(), []domain.EventID{domain.EventID(id)})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	rows := make([]domain.EventSummary, 250)
	for i := range rows {
		rows[i] = row[0]
		rows[i].ID = domain.NewEventID(e.clock.Now().Add(time.Duration(i)*time.Millisecond), [domain.EventRandomBytes]byte{})
	}
	e.feed.PublishGap()
	e.feed.PublishActivity(rows)

	var got, gaps int
	for i := 0; got < len(rows); i++ {
		msg := s.activity()
		if msg.Gap {
			gaps++
			if i != 0 {
				t.Errorf("message %d has the gap, want it first", i)
			}
		}
		if len(msg.Events) > 200 {
			t.Errorf("message %d has %d rows, want at most 200", i, len(msg.Events))
		}
		got += len(msg.Events)
	}
	if gaps != 1 || got != len(rows) {
		t.Errorf("%d gaps and %d rows, want 1 and %d", gaps, got, len(rows))
	}
}

// activity returns the next activity message, skipping invalidate messages.
func (s *stream) activity() activityMessage {
	s.t.Helper()
	for {
		var msg activityMessage
		if err := json.Unmarshal([]byte(s.data()), &msg); err != nil {
			s.t.Fatal(err)
		}
		if msg.Type == "activity" {
			return msg
		}
	}
}

type activityMessage struct {
	Type   string
	Gap    bool
	Events []struct{ ID, Status string }
}
