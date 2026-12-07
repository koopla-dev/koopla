package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and problems of ADR-0023 §8. Requests act as the operator, on
// a hub with the shop.json and invoicer.json fixtures.

// misspelledRule is quickstartRule with billTo misspelled, as the
// done-when edits it.
var misspelledRule = strings.Replace(quickstartRule, "customer.email", "customer.emial", 1)

// draftRequest is a RuleDraftRequest; base "" sends null.
func draftRequest(rule, base string) string {
	b := "null"
	if base != "" {
		b = `"` + base + `"`
	}
	return fmt.Sprintf(`{"source": "rules/invoice-on-order.yaml", "base": %s, "rule": %s}`, b, rule)
}

// activeDigest returns the active digest of the quickstart rule.
func (e *env) activeDigest(t *testing.T) string {
	t.Helper()
	rec := e.do(get("/api/v1/rules").as(e.operator))
	var set struct {
		Rules []struct {
			Digest string `json:"digest"`
		} `json:"rules"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &set); err != nil || len(set.Rules) == 0 {
		t.Fatalf("rules: %v %s", err, rec.Body)
	}
	return set.Rules[0].Digest
}

// publishOrderPaid publishes orderPaid and returns its id.
func (e *env) publishOrderPaid(t *testing.T) string {
	t.Helper()
	rec := e.do(post("/api/v1/apps/shop/events", orderPaid).as(e.operator))
	var receipt struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &receipt); err != nil || rec.Code != http.StatusAccepted {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	return receipt.ID
}

func TestGoldenRulePreview(t *testing.T) {
	t.Parallel()

	preview := func(rule, against string) request {
		return post("/api/v1/rules/preview", `{"rule": `+rule+`, `+against+`}`)
	}
	tests := []struct {
		name string
		req  func(event string) request
		body string
	}{
		{name: "rule-preview-sample", req: func(string) request { return preview(quickstartRule, `"sample": "one"`) }, body: "RulePreview"},
		{name: "rule-preview-event", req: func(id string) request { return preview(quickstartRule, `"event": "`+id+`"`) }, body: "RulePreview"},
		{name: "rule-preview-problems", req: func(id string) request { return preview(misspelledRule, `"event": "`+id+`"`) }, body: "RulePreview"},
		{name: "rule-preview-unparsed", req: func(string) request { return preview(`{"rule": "a"}`, `"sample": "least"`) }, body: "RulePreview"},
		{name: "rule-preview-app-not-found", req: func(string) request {
			return preview(`{"rule": "a", "on": "shop.order.paid", "call": "ledger.add"}`, `"sample": "two"`)
		}, body: "RulePreview"},
		{name: "rule-preview-invalid", req: func(string) request { return post("/api/v1/rules/preview", `{"rule": {}}`) }},
		{name: "rule-preview-not-json", req: func(string) request { return post("/api/v1/rules/preview", `{"rule":`) }},
		{name: "rule-preview-event-mismatch", req: func(id string) request {
			return preview(`{"rule": "a", "on": "shop.order.shipped", "call": "invoicer.create_invoice"}`, `"event": "`+id+`"`)
		}},
		{name: "rule-preview-event-not-found", req: func(string) request {
			return preview(quickstartRule, `"event": "evt_01M95W1M3YKGZ538QGFD6HHSN9"`)
		}},
		{name: "rule-preview-too-large", req: func(string) request {
			return preview(`{"rule": "`+strings.Repeat("a", 64<<10)+`"}`, `"sample": "one"`)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			id := e.publishOrderPaid(t)
			checkGolden(t, tt.name, tt.body, e.do(tt.req(id).as(e.operator)))
		})
	}
}

func TestGoldenRuleRevisions(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		path string
		body string
	}{
		{name: "rule-revisions", path: "/api/v1/rules/revisions?rule=invoice-on-order", body: "RuleRevisions"},
		{name: "rule-revisions-limit", path: "/api/v1/rules/revisions?rule=invoice-on-order&limit=1", body: "RuleRevisions"},
		{name: "rule-revisions-none", path: "/api/v1/rules/revisions?rule=never-applied", body: "RuleRevisions"},
		{name: "rule-revisions-query-invalid", path: "/api/v1/rules/revisions?limit=101"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			e.applyRules(t, `{"basedOn": 1, "commit": "main@9c1e0aa", "rules": [{"source": "rules/invoice-on-order.yaml", "rule": `+
				strings.Replace(quickstartRule, `"$.currency"`, `"\"EUR\""`, 1)+`}]}`)
			e.applyRules(t, `{"basedOn": 2, "commit": "main@1d2e3f4", "rules": []}`)
			checkGolden(t, tt.name, tt.body, e.do(get(tt.path).as(e.operator)))
		})
	}
}

func TestGoldenRuleDrafts(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		// saved is a draft of misspelledRule saved first, on the active base.
		saved bool
		req   func(base string) request
		body  string
	}{
		{name: "rule-drafts-empty", req: func(string) request { return get("/api/v1/rule-drafts") }, body: "RuleDrafts"},
		{name: "rule-drafts", saved: true, req: func(string) request { return get("/api/v1/rule-drafts") }, body: "RuleDrafts"},
		{name: "rule-draft-saved", req: func(base string) request {
			return put("/api/v1/rule-drafts/invoice-on-order", draftRequest(misspelledRule, base))
		}, body: "RuleDraft"},
		{name: "rule-draft-new", req: func(string) request {
			return put("/api/v1/rule-drafts/audit-orders", `{"source": "rules/audit-orders.yaml", "base": null, "rule": `+
				`{"rule": "audit-orders", "on": "shop.order.paid", "call": "invoicer.create_invoice"}}`)
		}, body: "RuleDraft"},
		{name: "rule-draft-mismatch", req: func(base string) request {
			return put("/api/v1/rule-drafts/another-rule", draftRequest(misspelledRule, base))
		}},
		{name: "rule-draft-source-invalid", req: func(base string) request {
			return put("/api/v1/rule-drafts/invoice-on-order", strings.Replace(draftRequest(misspelledRule, base), "rules/", "../", 1))
		}},
		{name: "rule-draft-unchanged", req: func(base string) request {
			return put("/api/v1/rule-drafts/invoice-on-order", draftRequest(quickstartRule, base))
		}},
		{name: "rule-draft-stale", req: func(string) request {
			return put("/api/v1/rule-drafts/invoice-on-order", draftRequest(misspelledRule, "sha256:"+strings.Repeat("0", 64)))
		}},
		{name: "rule-draft-stale-removed", req: func(string) request {
			return put("/api/v1/rule-drafts/gone", `{"source": "rules/gone.yaml", "base": "sha256:`+strings.Repeat("0", 64)+
				`", "rule": {"rule": "gone", "on": "shop.order.paid", "call": "invoicer.create_invoice"}}`)
		}},
		{name: "rule-draft-discarded", saved: true, req: func(string) request { return del("/api/v1/rule-drafts/invoice-on-order") }},
		{name: "rule-draft-not-found", req: func(string) request { return del("/api/v1/rule-drafts/invoice-on-order") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			base := e.activeDigest(t)
			if tt.saved {
				rec := e.do(put("/api/v1/rule-drafts/invoice-on-order", draftRequest(misspelledRule, base)).as(e.operator))
				if rec.Code != http.StatusOK {
					t.Fatalf("save: %d %s", rec.Code, rec.Body)
				}
			}
			checkGolden(t, tt.name, tt.body, e.do(tt.req(base).as(e.operator)))
		})
	}
}

func TestGoldenTooManyDrafts(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	err := e.store.Update(t.Context(), func(tx core.Tx) error {
		for i := range domain.MaxRuleDrafts {
			err := tx.PutRuleDraft(t.Context(), domain.RuleDraft{
				Rule: domain.RuleID(fmt.Sprintf("r%d", i)), Source: "rules/r.yaml", Digest: "sha256:0", Document: []byte(`{}`),
				SavedAt: e.clock.Now(), SavedBy: "tok_operator",
			})
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "rule-draft-too-many", "", e.do(put("/api/v1/rule-drafts/invoice-on-order", draftRequest(quickstartRule, "")).as(e.operator)))
}

func TestGoldenEventsOn(t *testing.T) {
	t.Parallel()

	e := newRulesEnv(t)
	e.applyRules(t, quickstart)
	e.publishOrderPaid(t)
	checkGolden(t, "events-on", "EventPage", e.do(get("/api/v1/events?on=shop.order.paid&limit=10").as(e.operator)))
	checkGolden(t, "events-on-none", "EventPage", e.do(get("/api/v1/events?on=shop.order.shipped").as(e.operator)))
}
