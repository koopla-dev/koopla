package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestGoldenSettings(t *testing.T) {
	t.Parallel()

	put := func(body string) request {
		r := post("/api/v1/settings", body)
		r.method = http.MethodPut
		return r
	}
	tests := []struct {
		name string
		def  string
		req  func(t *testing.T, e *env) request
	}{
		{"settings", "Settings", func(_ *testing.T, e *env) request { return get("/api/v1/settings").as(e.operator) }},
		{"settings-viewer-reads", "Settings", func(t *testing.T, e *env) request {
			return get("/api/v1/settings").as(e.member(t, "viewer").Secret)
		}},
		{"settings-changed", "Settings", func(_ *testing.T, e *env) request {
			return put(`{"name":"acme-hub","eventRetentionDays":90}`).as(e.operator)
		}},
		{"settings-name-only", "Settings", func(_ *testing.T, e *env) request { return put(`{"name":"Acme · Hub"}`).as(e.operator) }},
		{"settings-unchanged", "Settings", func(_ *testing.T, e *env) request { return put(`{"eventRetentionDays":7}`).as(e.operator) }},
		{"settings-empty", "Problem", func(_ *testing.T, e *env) request { return put(`{}`).as(e.operator) }},
		{"settings-retention-invalid", "Problem", func(_ *testing.T, e *env) request {
			return put(`{"eventRetentionDays":14}`).as(e.operator)
		}},
		{"settings-name-too-long", "Problem", func(_ *testing.T, e *env) request {
			return put(`{"name":"` + strings.Repeat("n", 65) + `"}`).as(e.operator)
		}},
		{"settings-name-control", "Problem", func(_ *testing.T, e *env) request {
			return put(`{"name":"two\nlines"}`).as(e.operator)
		}},
		{"settings-forbidden", "Problem", func(t *testing.T, e *env) request {
			return put(`{"name":"mine"}`).as(e.member(t, "editor").Secret)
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

// TestRenamingTheHubShowsEverywhere: the name an owner sets is the hub's
// name in GET /api/v1/hub and in the audit log, and it wins over --name.
func TestRenamingTheHubShowsEverywhere(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	owner := e.member(t, "owner")
	r := post("/api/v1/settings", `{"name":"acme-hub"}`).as(owner.Secret)
	r.method = http.MethodPut
	if rec := e.do(r); rec.Code != http.StatusOK {
		t.Fatalf("rename: %d %s", rec.Code, rec.Body)
	}
	var hub struct {
		Name string `json:"name"`
	}
	decode(t, e.do(get("/api/v1/hub").as(e.operator)), &hub)
	if hub.Name != "acme-hub" {
		t.Errorf("the hub's name = %q, want acme-hub", hub.Name)
	}
	rec := e.do(get("/api/v1/audit?kind=settings").as(e.operator))
	if body := rec.Body.String(); !strings.Contains(body, `"setting":"hub.name","before":"hub.local","after":"acme-hub"`) ||
		!strings.Contains(body, `"actor":"member"`) {
		t.Errorf("the audit log = %s, want the rename by the member", body)
	}
}
