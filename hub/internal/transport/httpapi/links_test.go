package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// adaNotes is the minimal manifest as the link ada publishes it.
const adaNotes = `{"koopla":"0.1","app":"ada-notes","version":"0.1.0","transport":{"kind":"websocket"}}`

// TestGoldenLinks pins the team hub's side of links (ADR-0035 §4, §10):
// link codes, the exchange, the list, revoking, and the problems of
// reserved ids.
func TestGoldenLinks(t *testing.T) {
	t.Parallel()

	notes := string(fixture(t, "manifests/valid/minimal.json"))
	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"link-code-created", "PairingCode", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"link":"ada"}`).as(e.operator)
		}},
		{"link-code-with-scopes", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"link":"ada","scopes":[]}`).as(e.operator)
		}},
		{"link-name-invalid", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"link":"ada-2"}`).as(e.operator)
		}},
		{"link-name-taken", "Problem", func(t *testing.T, e *env) request {
			e.publish(t, adaNotes)
			return post("/api/v1/pairing-codes", `{"link":"ada"}`).as(e.operator)
		}},
		{"link-created", "LinkCreated", func(t *testing.T, e *env) request {
			return post("/api/v1/links", `{"code":"`+e.createLinkCode(t, "ada")+`"}`)
		}},
		{"link-code-wrong-kind", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return post("/api/v1/links", `{"code":"`+code+`"}`)
		}},
		{"pairing-code-wrong-kind", "Problem", func(t *testing.T, e *env) request {
			return post("/api/v1/pairings", `{"code":"`+e.createLinkCode(t, "ada")+`","manifest":`+notes+`}`)
		}},
		{"link-code-invalid", "Problem", func(_ *testing.T, _ *env) request {
			return post("/api/v1/links", `{"code":"KPL-AAA-AAA"}`)
		}},
		{"links", "LinkList", func(t *testing.T, e *env) request {
			ada := e.link(t, "ada")
			if rec := e.do(post("/api/v1/manifests", adaNotes).as(ada)); rec.Code != http.StatusCreated {
				t.Fatalf("publish as the link: %d %s", rec.Code, rec.Body)
			}
			e.link(t, "bo")
			return get("/api/v1/links").as(e.operator)
		}},
		{"links-empty", "LinkList", func(_ *testing.T, e *env) request {
			return get("/api/v1/links").as(e.operator)
		}},
		{"link-revoked", "", func(t *testing.T, e *env) request {
			e.link(t, "ada")
			return del("/api/v1/links/ada").as(e.operator)
		}},
		{"link-not-found", "Problem", func(_ *testing.T, e *env) request {
			return del("/api/v1/links/ada").as(e.operator)
		}},
		{"app-id-reserved", "Problem", func(t *testing.T, e *env) request {
			e.link(t, "ada")
			code, _ := e.createCode(t)
			return post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+adaNotes+`}`)
		}},
		{"link-transport-forbidden", "Problem", func(t *testing.T, e *env) request {
			ada := e.link(t, "ada")
			web := strings.Replace(adaNotes, `{"kind":"websocket"}`, `{"kind":"http","url":"https://notes.example.com/koopla"}`, 1)
			return post("/api/v1/manifests", web).as(ada)
		}},
		{"link-other-app-forbidden", "Problem", func(t *testing.T, e *env) request {
			ada := e.link(t, "ada")
			return post("/api/v1/manifests", strings.Replace(adaNotes, "ada-notes", "bo-notes", 1)).as(ada)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			checkGolden(t, tt.name, tt.def, e.do(tt.req(t, e)))
		})
	}
}

// TestRevokedLinkStopsWorking checks that revoking a link ends its token at
// once, and that the link may revoke itself, as unlinking does (ADR-0035 §9).
func TestRevokedLinkStopsWorking(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ada := e.link(t, "ada")
	publish := post("/api/v1/manifests", adaNotes).as(ada)
	if rec := e.do(publish); rec.Code != http.StatusCreated {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	if rec := e.do(del("/api/v1/links/bo").as(ada)); rec.Code != http.StatusForbidden {
		t.Errorf("revoking another link: %d %s, want 403", rec.Code, rec.Body)
	}
	if rec := e.do(del("/api/v1/links/ada").as(ada)); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke itself: %d %s", rec.Code, rec.Body)
	}
	if rec := e.do(publish); rec.Code != http.StatusUnauthorized {
		t.Errorf("publish after revoking: %d %s, want 401", rec.Code, rec.Body)
	}
	// The link's apps stay, and so does its name: a revoked link's ids
	// can't be paired by anyone else.
	code, _ := e.createCode(t)
	if rec := e.do(post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+adaNotes+`}`)); problemCode(t, rec) != "app_id_reserved" {
		t.Errorf("pairing ada-notes after revoking: %d %s, want app_id_reserved", rec.Code, rec.Body)
	}
	// A new code for the name replaces the link: its tokens before are
	// revoked.
	again := e.link(t, "ada")
	if rec := e.do(publish.as(again)); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Errorf("publish with the new token: %d %s", rec.Code, rec.Body)
	}
}

// TestGoldenIdempotencyKey pins the Idempotency-Key of an event (ADR-0035
// §6): the same key and body answers the first receipt, another body is a
// conflict.
func TestGoldenIdempotencyKey(t *testing.T) {
	t.Parallel()

	keyed := func(key, body string) request {
		r := post("/api/v1/apps/shop/events", body)
		r.header = http.Header{"Idempotency-Key": {key}}
		return r
	}
	other := strings.Replace(orderPaid, "ord_1", "ord_2", 1)
	tests := []struct {
		name, def string
		first     request
		req       request
	}{
		{"event-repeated", "EventReceipt", keyed("out_1", orderPaid), keyed("out_1", orderPaid)},
		{"event-key-reused", "", keyed("out_1", orderPaid), keyed("out_1", other)},
		{"event-key-invalid", "", request{}, keyed(strings.Repeat("k", 129), orderPaid)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newRulesEnv(t)
			e.applyRules(t, quickstart)
			if tt.first.method != "" {
				if rec := e.do(tt.first.as(e.operator)); rec.Code != http.StatusAccepted {
					t.Fatalf("first: %d %s", rec.Code, rec.Body)
				}
				e.clock.Advance(time.Minute)
			}
			checkGolden(t, tt.name, tt.def, e.do(tt.req.as(e.operator)))
		})
	}
}

// createLinkCode creates a link code for name as the operator.
func (e *env) createLinkCode(t *testing.T, name string) string {
	t.Helper()
	rec := e.do(post("/api/v1/pairing-codes", `{"link":"`+name+`"}`).as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create a link code: %d %s", rec.Code, rec.Body)
	}
	var created struct {
		Code string `json:"code"`
	}
	decode(t, rec, &created)
	return created.Code
}

// link links a local hub named name and returns its token's secret.
func (e *env) link(t *testing.T, name string) string {
	t.Helper()
	rec := e.do(post("/api/v1/links", `{"code":"`+e.createLinkCode(t, name)+`"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("link: %d %s", rec.Code, rec.Body)
	}
	var created struct {
		Secret string `json:"secret"`
	}
	decode(t, rec, &created)
	return created.Secret
}
