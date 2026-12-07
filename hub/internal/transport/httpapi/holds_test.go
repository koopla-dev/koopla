package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func put(path, body string) request {
	return request{method: http.MethodPut, path: path, contentType: "application/json", body: body}
}

// invoicerWithoutCurrency is invoicer.json at version with create_invoice's
// input no longer declaring currency, which the quickstart rule sets: a
// breaking change the rule uses.
func invoicerWithoutCurrency(t *testing.T, version string) string {
	t.Helper()
	return strings.NewReplacer(
		`"1.2.0"`, `"`+version+`"`,
		`"required": ["billTo", "amount", "currency"]`, `"required": ["billTo", "amount"]`,
		`"exclusiveMinimum": 0 },
        "currency": { "type": "string", "pattern": "^[A-Z]{3}$" }`, `"exclusiveMinimum": 0 }`,
	).Replace(string(fixture(t, "manifests/valid/invoicer.json")))
}

// TestGoldenRuleHolds pins the routes of paused and pinned rules and of an
// app's check (ADR-0022 §9). Requests act as the operator, on a hub with
// the quickstart rule applied.
func TestGoldenRuleHolds(t *testing.T) {
	t.Parallel()

	// broken publishes invoicer 2.0.0 without currency, which pauses the
	// quickstart rule.
	broken := func(t *testing.T, e *env) {
		t.Helper()
		e.publish(t, invoicerWithoutCurrency(t, "2.0.0"))
		e.clock.Advance(time.Minute)
	}
	tests := []struct {
		name  string
		setup func(t *testing.T, e *env)
		req   request
		body  string // the hub-api.schema.json definition of a 2xx body
	}{
		{name: "rule-states", req: get("/api/v1/rules/state"), body: "RuleStates"},
		{name: "rule-states-paused", setup: broken, req: get("/api/v1/rules/state"), body: "RuleStates"},
		{name: "rule-pause", req: post("/api/v1/rules/invoice-on-order/pause", ""), body: "RuleState"},
		{name: "rule-not-found", req: post("/api/v1/rules/nope/pause", "")},
		{name: "rule-resume-running", req: post("/api/v1/rules/invoice-on-order/resume", ""), body: "RuleState"},
		{name: "rule-resume-incompatible", setup: broken, req: post("/api/v1/rules/invoice-on-order/resume", "")},
		{name: "rule-pin", setup: broken, req: put("/api/v1/rules/invoice-on-order/pins/invoicer", `{"version": "1.2.0"}`), body: "RuleState"},
		{name: "rule-pin-current", req: put("/api/v1/rules/invoice-on-order/pins/invoicer", `{"version": "1.2.0"}`)},
		{name: "rule-pin-app-unused", req: put("/api/v1/rules/invoice-on-order/pins/budget", `{"version": "1.0.0"}`)},
		{name: "rule-pin-version-not-found", req: put("/api/v1/rules/invoice-on-order/pins/invoicer", `{"version": "0.9.0"}`)},
		{name: "rule-pin-not-json", req: put("/api/v1/rules/invoice-on-order/pins/invoicer", `{"version": 1}`)},
		{name: "rule-unpin", setup: func(t *testing.T, e *env) {
			broken(t, e)
			if rec := e.do(put("/api/v1/rules/invoice-on-order/pins/invoicer", `{"version": "1.2.0"}`).as(e.operator)); rec.Code != http.StatusOK {
				t.Fatalf("pin: %d %s", rec.Code, rec.Body)
			}
			e.clock.Advance(time.Minute)
		}, req: del("/api/v1/rules/invoice-on-order/pins/invoicer"), body: "RuleState"},
		{name: "app-check-first", req: get("/api/v1/apps/invoicer/check"), body: "AppCheck"},
		{name: "app-check", setup: broken, req: get("/api/v1/apps/invoicer/check"), body: "AppCheck"},
		{name: "app-check-not-found", req: get("/api/v1/apps/nope/check")},
		{name: "app-contract", setup: broken, req: get("/api/v1/apps/invoicer"), body: "App"},
		{name: "rules-plan-paused", setup: broken, req: post("/api/v1/rules/plan", strings.Replace(quickstart, `{"commit"`, `{"basedOn": 1, "commit"`, 1)), body: "RulePlan"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			if tt.setup != nil {
				tt.setup(t, e)
			}
			checkGolden(t, tt.name, tt.body, e.do(tt.req.as(e.operator)))
		})
	}
}

// TestGoldenPausedEvent pins an event held by a paused rule: its row is
// paused, and its delivery has no input until it is mapped again (ADR-0022
// §6).
func TestGoldenPausedEvent(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	e.applyRules(t, quickstart)
	e.publish(t, invoicerWithoutCurrency(t, "2.0.0"))
	rec := e.do(post("/api/v1/apps/shop/events", orderPaid).as(e.operator))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	var receipt struct{ ID string }
	if err := json.Unmarshal(rec.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "event-paused", "EventDetail", e.do(get("/api/v1/events/"+receipt.ID).as(e.operator)))
	checkGolden(t, "events-paused", "EventPage", e.do(get("/api/v1/events?status=paused").as(e.operator)))
}
