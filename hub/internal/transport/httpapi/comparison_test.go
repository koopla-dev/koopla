package httpapi_test

import (
	"testing"
	"time"
)

// TestGoldenContractComparison pins GET /api/v1/apps/{app}/compare and its
// problems (ADR-0023 §2). Requests act as the operator, on a hub with the
// quickstart rule applied and invoicer 2.0.0 published without currency.
func TestGoldenContractComparison(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		path string
		body string // the hub-api.schema.json definition of a 2xx body
	}{
		{name: "app-compare", path: "/api/v1/apps/invoicer/compare?from=1.2.0&to=2.0.0", body: "ContractComparison"},
		{name: "app-compare-same", path: "/api/v1/apps/invoicer/compare?from=2.0.0&to=2.0.0", body: "ContractComparison"},
		{name: "app-compare-query-missing", path: "/api/v1/apps/invoicer/compare?from=1.2.0"},
		{name: "app-compare-query-repeated", path: "/api/v1/apps/invoicer/compare?from=1.2.0&to=2.0.0&to=1.2.0"},
		{name: "app-compare-query-invalid", path: "/api/v1/apps/invoicer/compare?from=latest&to=2.0.0"},
		{name: "app-compare-app-not-found", path: "/api/v1/apps/nope/compare?from=1.2.0&to=2.0.0"},
		{name: "app-compare-manifest-not-found", path: "/api/v1/apps/invoicer/compare?from=1.2.0&to=3.0.0"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			e.publish(t, invoicerWithoutCurrency(t, "2.0.0"))
			e.clock.Advance(time.Minute)
			checkGolden(t, tt.name, tt.body, e.do(get(tt.path).as(e.operator)))
		})
	}
}
