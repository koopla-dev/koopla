package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// The apps of the "koopla test" artboard (design/specs/cli-test.md §1):
// budget at 3.0.2 live, and two rules from other apps that call add_row.
const (
	budgetLive = `{"koopla": "0.1", "app": "budget", "version": "3.0.2",
		"transport": {"kind": "http", "url": "https://budget.example/koopla"},
		"actions": {
			"add_row": {
				"input": {"type": "object", "properties": {
					"amount": {"type": "number"}, "category": {"type": "string"}, "currency": {"type": "string"}}},
				"output": {"type": "object", "required": ["id"], "properties": {"id": {"type": "string"}}}},
			"sync_row": {
				"input": {"type": "object", "required": ["rowId"], "properties": {"rowId": {"type": "string"}}},
				"output": {"type": "object", "properties": {"ok": {"type": "boolean"}}}}}}`
	// budgetNext is the board's 3.1.0: add_row's amount becomes a string,
	// category becomes required and currency goes; sync_row's rowId becomes
	// an integer, and its output gains two fields.
	budgetNext = `{"koopla": "0.1", "app": "budget", "version": "3.1.0",
		"transport": {"kind": "http", "url": "https://budget.example/koopla"},
		"actions": {
			"add_row": {
				"input": {"type": "object", "required": ["category"], "properties": {
					"amount": {"type": "string"}, "category": {"type": "string"}}},
				"output": {"type": "object", "required": ["id"], "properties": {"id": {"type": "string"}}}},
			"sync_row": {
				"input": {"type": "object", "required": ["rowId"], "properties": {"rowId": {"type": "integer"}}},
				"output": {"type": "object", "properties": {"ok": {"type": "boolean"},
					"syncedAt": {"type": "string"}, "rows": {"type": "integer"}}}}}}`
	invoicerApp = `{"koopla": "0.1", "app": "invoicer", "version": "1.0.0", "transport": {"kind": "http", "url": "https://invoicer.example/koopla"},
		"events": {"invoice.paid": {"payload": {"type": "object", "required": ["amount"], "properties": {"amount": {"type": "number"}}}}}}`
	expensesApp = `{"koopla": "0.1", "app": "expenses", "version": "1.0.0", "transport": {"kind": "http", "url": "https://expenses.example/koopla"},
		"events": {"expense.approved": {"payload": {"type": "object", "required": ["currency"], "properties": {"currency": {"type": "string"}}}}}}`
	budgetRules = `{"commit": "main@4f2a91c", "rules": [
		{"source": "rules/invoice-to-budget.yaml", "rule": {"rule": "invoice-to-budget", "on": "invoicer.invoice.paid",
			"call": "budget.add_row", "map": {"amount": "$.amount"}}},
		{"source": "rules/expenses-to-budget.yaml", "rule": {"rule": "expenses-to-budget", "on": "expenses.expense.approved",
			"call": "budget.add_row", "map": {"currency": "$.currency"}}}]}`
)

// newBudgetEnv is a hub with budget 3.0.2 live and the board's two rules
// applied.
func newBudgetEnv(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	for _, doc := range []string{budgetLive, invoicerApp, expensesApp} {
		e.publish(t, doc)
		e.clock.Advance(time.Minute)
	}
	e.applyRules(t, budgetRules)
	return e
}

// TestGoldenContracts pins POST /api/v1/manifests/check and
// POST /api/v1/tokens (ADR-0021 §2, §3).
func TestGoldenContracts(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"check-failing", "ContractCheck", func(t *testing.T, e *env) request {
			return post("/api/v1/manifests/check", budgetNext).as(e.createCIToken(t, "budget"))
		}},
		{"check-unchanged", "ContractCheck", func(t *testing.T, e *env) request {
			// Another URL under the same version: transport isn't compared.
			return post("/api/v1/manifests/check", strings.Replace(budgetLive, "budget.example", "localhost:3000", 1)).as(e.createCIToken(t, "budget"))
		}},
		{"check-version-conflict", "ContractCheck", func(t *testing.T, e *env) request {
			return post("/api/v1/manifests/check", strings.Replace(budgetNext, `"3.1.0"`, `"3.0.2"`, 1)).as(e.createCIToken(t, "budget"))
		}},
		{"check-no-live", "ContractCheck", func(_ *testing.T, e *env) request {
			return post("/api/v1/manifests/check", strings.Replace(budgetLive, `"budget"`, `"ledger"`, 1)).as(e.operator)
		}},
		{"check-forbidden-app", "Problem", func(t *testing.T, e *env) request {
			return post("/api/v1/manifests/check", invoicerApp).as(e.createCIToken(t, "budget"))
		}},
		{"check-forbidden-scope", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t, "actions:serve")
			paired := e.pair(t, code, strings.Replace(budgetLive, `"budget"`, `"ledger"`, 1))
			return post("/api/v1/manifests/check", "not a manifest").as(paired.Secret)
		}},
		{"check-manifest-invalid", "Problem", func(t *testing.T, e *env) request {
			return post("/api/v1/manifests/check", `{"koopla": "0.1", "app": "budget"}`).as(e.createCIToken(t, "budget"))
		}},
		{"token-created", "CreatedToken", func(_ *testing.T, e *env) request {
			return post("/api/v1/tokens", `{"kind": "ci", "app": "budget"}`).as(e.operator)
		}},
		{"token-request-invalid", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/tokens", `{"kind": "app", "app": "budget"}`).as(e.operator)
		}},
		{"token-request-not-json", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/tokens", `{"kind":`).as(e.operator)
		}},
		{"token-app-not-found", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/tokens", `{"kind": "ci", "app": "nope"}`).as(e.operator)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newBudgetEnv(t)
			checkGolden(t, tt.name, tt.def, e.do(tt.req(t, e)))
		})
	}
}

// TestCheckChangesNothing: a check stores no version and writes no audit
// entry, so the next publish of the same document still creates it.
func TestCheckChangesNothing(t *testing.T) {
	t.Parallel()
	e := newBudgetEnv(t)
	ci := e.createCIToken(t, "budget")
	audit := func() string {
		t.Helper()
		return e.do(get("/api/v1/audit").as(e.operator)).Body.String()
	}
	before := audit()

	if rec := e.do(post("/api/v1/manifests/check", budgetNext).as(ci)); rec.Code != http.StatusOK {
		t.Fatalf("check: %d %s", rec.Code, rec.Body)
	}
	if after := audit(); after != before {
		t.Errorf("the audit log changed after a check:\n%s\nwant\n%s", after, before)
	}
	if rec := e.do(get("/api/v1/apps/budget/manifests/3.1.0").as(e.operator)); rec.Code != http.StatusNotFound {
		t.Errorf("3.1.0 after a check: %d, want 404", rec.Code)
	}
}

// TestCITokenOnlyChecks: a CI token is answered 403 on every route but the
// check (ADR-0021 §3).
func TestCITokenOnlyChecks(t *testing.T) {
	t.Parallel()
	e := newBudgetEnv(t)
	ci := e.createCIToken(t, "budget")

	for _, r := range []request{
		post("/api/v1/manifests", budgetNext),
		post("/api/v1/apps/budget/heartbeat", ""),
		post("/api/v1/apps/budget/events", `{"event": "row.added", "payload": {}}`),
		get("/api/v1/call-keys"),
		get("/api/v1/apps"),
		get("/api/v1/apps/budget"),
		get("/api/v1/rules"),
		get("/api/v1/tokens"),
		post("/api/v1/tokens", `{"kind": "ci", "app": "budget"}`),
		get("/api/v1/hub"),
		get("/api/v1/stream"),
		get("/api/v1/events"),
		get("/api/v1/audit"),
	} {
		rec := e.do(r.as(ci))
		if rec.Code != http.StatusForbidden || problemCode(t, rec) != "forbidden" {
			t.Errorf("%s %s with a CI token: %d %s, want 403 forbidden", r.method, r.path, rec.Code, rec.Body)
		}
	}
	if rec := e.do(post("/api/v1/manifests/check", budgetNext).as(ci)); rec.Code != http.StatusOK {
		t.Errorf("the check with a CI token: %d %s", rec.Code, rec.Body)
	}
}

// createCIToken creates a CI token for app as the operator and returns its
// secret.
func (e *env) createCIToken(t *testing.T, app string) string {
	t.Helper()
	rec := e.do(post("/api/v1/tokens", `{"kind":"ci","app":"`+app+`"}`).as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create a CI token: %d %s", rec.Code, rec.Body)
	}
	var created struct {
		Secret string `json:"secret"`
	}
	decode(t, rec, &created)
	return created.Secret
}
