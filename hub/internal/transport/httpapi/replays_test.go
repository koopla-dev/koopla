package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestGoldenReplays pins the replay routes and their problems (ADR-0021
// §9), in order: each step changes what the next one reads.
func TestGoldenReplays(t *testing.T) {
	t.Parallel()
	e := newEventsEnv(t)
	byApp := `{"select":{"app":"invoicer"},"against":"original"}`
	failedOnly := `{"select":{"ids":["` + e.failed + `"]},"against":"original"}`

	steps := []struct {
		name string
		req  request
		body string
	}{
		{"replay-plan", post("/api/v1/replays/plan", byApp), "ReplayPlan"},
		{"replay-plan-current", post("/api/v1/replays/plan", `{"select":{"app":"invoicer","since":"2026-12-06T15:00:00Z"},"against":"current"}`), "ReplayPlan"},
		{"replay-plan-missing", post("/api/v1/replays/plan", `{"select":{"ids":["`+e.delivered+`","call_00000000000000000000000000000001"]},"against":"original"}`), "ReplayPlan"},
		{"replay-invalid", post("/api/v1/replays/plan", `{"select":{"ids":["invoice-123"],"extra":true},"against":"latest"}`), ""},
		{"replay-not-json", post("/api/v1/replays", `{"select":`), ""},
		{"replay-started", post("/api/v1/replays", failedOnly), "ReplayStarted"},
		{"event-replayed", get("/api/v1/events/" + e.failed), "EventDetail"},
		{"replay-nothing", post("/api/v1/replays", failedOnly), ""},
		{"replay-not-found", get("/api/v1/replays/rpl_01M95ZZZZZKFJFT2DPM84ZTC59"), ""},
	}
	var started struct {
		Replay struct{ ID string }
	}
	for _, s := range steps {
		rec := e.do(s.req.as(e.operator))
		checkGolden(t, s.name, s.body, rec)
		if s.name == "replay-started" {
			if err := json.Unmarshal(rec.Body.Bytes(), &started); err != nil {
				t.Fatal(err)
			}
		}
	}

	// The replay's attempt fails again, and its read lists it.
	e.clock.Advance(time.Second)
	e.failAgain(t, e.failed)
	checkGolden(t, "replay-failed-again", "Replay", e.do(get("/api/v1/replays/"+started.Replay.ID).as(e.operator)))
}

// failAgain claims the replayed delivery's next attempt and fails it with
// an app error, as the dispatcher would.
func (e *eventsEnv) failAgain(t *testing.T, event string) {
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
		n := d.Attempts + 1
		if _, err := tx.ClaimDelivery(ctx, d.Call, n, nil); err != nil {
			return err
		}
		r := domain.CallRecord{
			ID: d.Call, Attempt: n, App: d.App, Action: "create_invoice", Version: version, Rule: string(d.Rule), Event: event,
			StartedAt: e.clock.Now(), Duration: 38 * time.Millisecond, Outcome: domain.CallAppError, ErrorCode: -32602,
			HTTPStatus: http.StatusOK, Params: d.Params,
			Response: []byte(`{"jsonrpc":"2.0","id":"x","error":{"code":-32602,"message":"Invalid params"}}`),
		}
		if err := tx.AddCallRecord(ctx, r); err != nil {
			return err
		}
		d.State, d.Attempts = domain.DeliverySending, n
		next := domain.NextState(d, &r, domain.RetryPolicy{Attempts: domain.DefaultRetry.Attempts}, e.clock.Now(), 0)
		_, err = tx.SetDelivery(ctx, d.Call, n, next)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestReplaysAreForTheOperator checks that an app's token can't replay.
func TestReplaysAreForTheOperator(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	app := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret
	body := `{"select":{},"against":"original"}`
	for _, r := range []request{
		post("/api/v1/replays/plan", body), post("/api/v1/replays", body), get("/api/v1/replays/rpl_01M95ZZZZZKFJFT2DPM84ZTC59"),
	} {
		if rec := e.do(r.as(app)); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s as an app: %d, want 403", r.method, r.path, rec.Code)
		}
	}
}
