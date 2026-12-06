package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The quickstart's rule set (README §9), as koopla rules apply sends it.
const (
	quickstartRule = `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`
	quickstart = `{"commit": "main@4f2a91c", "rules": [{"source": "rules/invoice-on-order.yaml", "rule": ` + quickstartRule + `}]}`
	orderPaid  = `{"event": "order.paid", "payload": {"order": {"id": "ord_1", "lines": [{"sku": "A", "quantity": 1}]},
		"customer": {"email": "ana@example.com"}, "total": 129.9, "currency": "EUR"}}`
)

// TestGoldenRules pins the routes and problems of ADR-0010 §9. Requests act
// as the operator, on a hub with the shop.json and invoicer.json fixtures.
func TestGoldenRules(t *testing.T) {
	t.Parallel()

	misspelled := strings.Replace(quickstart, "customer.email", "customer.emial", 1)
	tests := []struct {
		name  string
		rules string // a rule set applied first
		req   request
		body  string // the hub-api.schema.json definition of a 2xx body
	}{
		{name: "event-accepted", rules: quickstart, req: post("/api/v1/apps/shop/events", orderPaid), body: "EventReceipt"},
		{name: "event-invalid", req: post("/api/v1/apps/shop/events", `{"event": "order.shipped", "payload": {}}`)},
		{name: "event-message-invalid", req: post("/api/v1/apps/shop/events", `{"event": "order.paid"}`)},
		{name: "event-not-json", req: post("/api/v1/apps/shop/events", `{"event":`)},
		{name: "event-app-not-found", req: post("/api/v1/apps/nope/events", orderPaid)},
		{name: "rules-empty", req: get("/api/v1/rules"), body: "RuleSet"},
		{name: "rules", rules: quickstart, req: get("/api/v1/rules"), body: "RuleSet"},
		{name: "rules-plan", req: post("/api/v1/rules/plan", quickstart), body: "RulePlan"},
		{name: "rules-apply", req: putRules(quickstart), body: "RulePlan"},
		{name: "rules-apply-unchanged", rules: quickstart, req: putRules(strings.Replace(quickstart, `{"commit"`, `{"basedOn": 1, "commit"`, 1)), body: "RulePlan"},
		{name: "rules-apply-removes", rules: quickstart, req: putRules(`{"basedOn": 1, "rules": []}`), body: "RulePlan"},
		{name: "rules-invalid", req: post("/api/v1/rules/plan", misspelled)},
		{name: "rules-request-invalid", req: post("/api/v1/rules/plan", `{"rules": [{"rule": {}}]}`)},
		{name: "rules-not-json", req: putRules(`{"rules":`)},
		{name: "rules-changed", rules: quickstart, req: putRules(quickstart)},
		{name: "rule-revision", rules: quickstart, req: get("/api/v1/rules/revisions/1"), body: "RuleSet"},
		{name: "rule-revision-empty", rules: quickstart, req: get("/api/v1/rules/revisions/0"), body: "RuleSet"},
		{name: "rule-revision-not-found", rules: quickstart, req: get("/api/v1/rules/revisions/7")},
		{name: "rule-revision-not-a-number", req: get("/api/v1/rules/revisions/01")},
		{name: "rules-plan-restore", rules: quickstart, req: post("/api/v1/rules/plan", `{"basedOn": 1, "restore": 0}`), body: "RulePlan"},
		{name: "rules-apply-restore", rules: quickstart, req: putRules(`{"basedOn": 1, "restore": 0}`), body: "RulePlan"},
		{name: "rules-restore-not-found", rules: quickstart, req: post("/api/v1/rules/plan", `{"basedOn": 1, "restore": 7}`)},
		{name: "rules-restore-with-rules", req: post("/api/v1/rules/plan", `{"restore": 0, "rules": []}`)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			if tt.rules != "" {
				e.applyRules(t, tt.rules)
			}
			checkGolden(t, tt.name, tt.body, e.do(tt.req.as(e.operator)))
		})
	}
}

func TestGoldenContractsChanged(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	invoicer := strings.Replace(string(fixture(t, "manifests/valid/invoicer.json")), `"1.2.0"`, `"1.3.0"`, 1)
	e.rulesStore.before(func() { e.publish(t, invoicer) })
	checkGolden(t, "contracts-changed", "", e.do(putRules(quickstart).as(e.operator)))
}

// TestGoldenRuleActivity pins lastRanAt and queued: the quickstart rule
// matched one event, whose delivery is still pending.
func TestGoldenRuleActivity(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	e.applyRules(t, quickstart)
	rec := e.do(post("/api/v1/apps/shop/events", orderPaid).as(e.operator))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	e.clock.Advance(time.Hour)
	checkGolden(t, "rules-plan-ran", "RulePlan", e.do(post("/api/v1/rules/plan", `{"rules": []}`).as(e.operator)))
}

func TestEventsNeedTheirAppsToken(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	rec := e.do(post("/api/v1/apps/shop/events", orderPaid))
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("without a token: %d, want 401", rec.Code)
	}
}

// TestGoldenPairingRules pins the rules report of a pairing's 201
// (ADR-0016 §4): invoicer pairs a new version while the quickstart rule
// calls it.
func TestGoldenPairingRules(t *testing.T) {
	t.Parallel()

	invoicer := string(fixture(t, "manifests/valid/invoicer.json"))
	for name, manifest := range map[string]string{
		"pairing-rules-compatible": strings.Replace(invoicer, `"1.2.0"`, `"1.3.0"`, 1),
		"pairing-rules-broken": strings.NewReplacer(`"1.2.0"`, `"2.0.0"`, `"create_invoice"`, `"issue_invoice"`).
			Replace(invoicer),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			code, _ := e.createCode(t)
			body := `{"code":"` + code + `","manifest":` + manifest + `}`
			if err := validate.HubAPI("PairingRequest", []byte(body)); err != nil {
				t.Fatalf("the request is not a PairingRequest: %v", err)
			}
			checkGolden(t, name, "Pairing", e.do(post("/api/v1/pairings", body)))
		})
	}
}

// newRulesEnv is newEnv with the shop.json and invoicer.json fixtures
// published, a minute apart.
func newRulesEnv(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	for _, name := range []string{"shop", "invoicer"} {
		e.publish(t, string(fixture(t, "manifests/valid/"+name+".json")))
		e.clock.Advance(time.Minute)
	}
	return e
}

func (e *env) applyRules(t *testing.T, body string) {
	t.Helper()
	rec := e.do(putRules(body).as(e.operator))
	if rec.Code != http.StatusOK {
		t.Fatalf("apply: %d %s", rec.Code, rec.Body)
	}
	e.clock.Advance(time.Minute)
}

// hookStore runs a hook once, just before its next Update.
type hookStore struct {
	core.Store
	mu   sync.Mutex
	hook func()
}

func (s *hookStore) before(hook func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hook = hook
}

func (s *hookStore) Update(ctx context.Context, fn func(core.Tx) error) error {
	s.mu.Lock()
	hook := s.hook
	s.hook = nil
	s.mu.Unlock()
	if hook != nil {
		hook()
	}
	return s.Store.Update(ctx, fn)
}
