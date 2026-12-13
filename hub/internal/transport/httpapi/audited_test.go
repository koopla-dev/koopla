package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// head is the seq of the audit log's newest entry.
func (e *env) head(t *testing.T) int64 {
	t.Helper()
	var page struct {
		Entries []struct {
			Seq int64 `json:"seq"`
		} `json:"entries"`
	}
	rec := e.do(get("/api/v1/audit?limit=1").as(e.operator))
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || len(page.Entries) != 1 {
		t.Fatalf("the audit log's head: %v %s", err, rec.Body)
	}
	return page.Entries[0].Seq
}

// notAChange says why a route that isn't a GET writes no audit entry, or
// why this test leaves it to another one: it changes nothing, it is traffic
// (ADR-0019 §2, ADR-0038 §7), or its setup needs a hub of its own.
//
//nolint:gosec // G101: routes and their reasons, not credentials
var notAChange = map[string]string{
	"POST /api/v1/pairings":                     "public: the pairing's own entry is tested with the pairing (access_test.go)",
	"POST /api/v1/session":                      "sign-in is not recorded (ADR-0007, ADR-0036)",
	"DELETE /api/v1/session":                    "sign-out is not recorded",
	"POST /api/v1/invites/accept":               "public: member.joined is tested with the accept (members_test.go)",
	"POST /api/v1/manifests/check":              "a dry run",
	"POST /api/v1/apps/{app}/heartbeat":         "presence, not a change",
	"POST /api/v1/apps/{app}/events":            "traffic",
	"POST /api/v1/rules/preview":                "a dry run",
	"POST /api/v1/rules/plan":                   "a dry run",
	"POST /api/v1/replays/plan":                 "a dry run",
	"PUT /api/v1/rule-drafts/{rule}":            "a draft runs nothing until it is applied (ADR-0026)",
	"DELETE /api/v1/rule-drafts/{rule}":         "a draft runs nothing until it is applied (ADR-0026)",
	"POST /api/v1/sign-in-links":                "sessions are not recorded (ADR-0036 §9)",
	"POST /api/v1/tokens/{id}/consents":         "an OAuth sign-in's own entry is tested with the callback (consents_test.go)",
	"PUT /api/v1/tokens/{id}/server-credential": "tested with an MCP app (servercredential_test.go)",
	"POST /api/v1/apps/{app}/sync":              "tested with an MCP app (mcp_test.go)",
	"PUT /api/v1/rules":                         "an empty set at revision 0 changes nothing; rule.applied is tested with a rule set (rules_test.go)",
	"POST /api/v1/links":                        "public: link.created is tested with the link code (link_test.go)",
	"DELETE /api/v1/links/{name}":               "link.revoked is tested with a link (link_test.go)",
	"PUT /api/v1/upstream":                      "only a --home hub serves it: tested with its upstream (upstream_test.go)",
	"DELETE /api/v1/upstream":                   "only a --home hub serves it: tested with its upstream (upstream_test.go)",
	"POST /api/v1/replays":                      "tested with its failed calls (replays_test.go)",
	"POST /api/v1/rules/{rule}/pause":           "tested with a rule (rules_test.go)",
	"POST /api/v1/rules/{rule}/resume":          "tested with a rule (rules_test.go)",
	"PUT /api/v1/rules/{rule}/pins/{app}":       "tested with a rule (rules_test.go)",
	"DELETE /api/v1/rules/{rule}/pins/{app}":    "tested with a rule (rules_test.go)",
}

// TestEveryChangeIsAudited is ADR-0038 §7's test: each change the hub's
// routes make, performed as an owner, moves the audit log's head, and a
// route that isn't a GET is either here or in notAChange with its reason, so
// a new one can't be left out.
func TestEveryChangeIsAudited(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	put := func(path, body string) request {
		r := post(path, body)
		r.method = http.MethodPut
		return r
	}
	var (
		member accepted
		invite invited
		token  string
	)
	steps := []struct {
		route string
		do    func() request
	}{
		{"POST /api/v1/manifests", func() request { return post("/api/v1/manifests", notes) }},
		{"POST /api/v1/pairing-codes", func() request { return post("/api/v1/pairing-codes", `{}`) }},
		{"POST /api/v1/tokens", func() request { return post("/api/v1/tokens", `{"kind":"ci","app":"notes"}`) }},
		{"DELETE /api/v1/tokens/{id}", func() request {
			var created struct {
				Token struct {
					ID string `json:"id"`
				} `json:"token"`
			}
			decode(t, e.do(post("/api/v1/tokens", `{"kind":"ci","app":"notes"}`).as(e.operator)), &created)
			token = created.Token.ID
			return del("/api/v1/tokens/" + token)
		}},
		{"PUT /api/v1/audit/webhook", func() request {
			return put("/api/v1/audit/webhook", `{"url":"https://logs.example.com/k","enabled":false}`)
		}},
		{"PUT /api/v1/settings", func() request { return put("/api/v1/settings", `{"name":"acme-hub"}`) }},
		{"PUT /api/v1/notifications/{channel}", func() request {
			return put("/api/v1/notifications/slack", `{"enabled":true,"kinds":["contract_broke"],"url":"https://hooks.slack.com/x"}`)
		}},
		{"POST /api/v1/invites", func() request { return post("/api/v1/invites", `{"email":"mira@acme.io","role":"editor"}`) }},
		{"DELETE /api/v1/invites/{id}", func() request {
			invite = e.invite(t, "sam@acme.io", "viewer")
			return del("/api/v1/invites/" + invite.Invite.ID)
		}},
		{"PUT /api/v1/members/{id}/role", func() request {
			member = e.member(t, "viewer")
			return put("/api/v1/members/"+member.Member.ID+"/role", `{"role":"editor"}`)
		}},
		{"POST /api/v1/members/{id}/sign-in-reset", func() request {
			return post("/api/v1/members/"+member.Member.ID+"/sign-in-reset", "")
		}},
		{"DELETE /api/v1/members/{id}", func() request { return del("/api/v1/members/" + member.Member.ID) }},
	}
	done := map[string]bool{}
	for _, step := range steps {
		req := step.do().as(e.operator)
		before := e.head(t)
		if rec := e.do(req); rec.Code >= 300 {
			t.Fatalf("%s: %d %s", step.route, rec.Code, rec.Body)
		}
		if after := e.head(t); after <= before {
			t.Errorf("%s changed something and wrote no audit entry", step.route)
		}
		done[step.route] = true
	}

	for _, route := range httpapi.Routes() {
		if strings.HasPrefix(route.Pattern, "GET ") || done[route.Pattern] {
			continue
		}
		if _, ok := notAChange[route.Pattern]; !ok {
			t.Errorf("%s isn't a GET, and is neither tested above nor in notAChange with its reason", route.Pattern)
		}
	}
	for pattern := range notAChange {
		found := false
		for _, route := range httpapi.Routes() {
			found = found || route.Pattern == pattern
		}
		if !found {
			t.Errorf("notAChange names %s, which is no route", pattern)
		}
	}
}
