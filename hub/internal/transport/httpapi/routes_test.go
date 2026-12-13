package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

var routeParam = regexp.MustCompile(`\{[a-z]+\}`)

// TestRouteTable: every entry of the route table is a route the handler
// serves, and none is declared twice. The role test of ADR-0038 §12 runs the
// same table, so a route that isn't in it can't be answered at all.
func TestRouteTable(t *testing.T) {
	t.Parallel()

	e := newEnv(t)
	seen := map[string]bool{}
	for _, route := range httpapi.Routes() {
		if seen[route.Pattern] {
			t.Errorf("%s is declared twice", route.Pattern)
		}
		seen[route.Pattern] = true
		if route.Access == 0 {
			t.Errorf("%s has no access class", route.Pattern)
		}
		if strings.Contains(route.Pattern, "/api/v1/upstream") {
			continue // only a --home hub serves it: elsewhere it answers not_found
		}
		method, path, ok := strings.Cut(route.Pattern, " ")
		if !ok {
			t.Errorf("%q is not a method and a path", route.Pattern)
			continue
		}
		path = routeParam.ReplaceAllString(strings.ReplaceAll(strings.ReplaceAll(path, "{revision}", "1"), "{channel}", "email"), "x")

		// An unknown route falls through to the catch-all, which answers
		// not_found. The live stream never ends by itself.
		req := newRequest(request{method: method, path: path, bearer: e.operator})
		if route.Pattern == "GET /api/v1/stream" {
			ctx, cancel := context.WithTimeout(req.Context(), 300*time.Millisecond)
			defer cancel()
			req = req.WithContext(ctx)
		}
		rec := serve(e.handler, req)
		var body struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if rec.Code == http.StatusNotFound && body.Code == "not_found" {
			t.Errorf("%s is in the route table, but the handler answers not_found", route.Pattern)
		}
	}
}

// TestUnknownRoutesAreNotFound: a path outside the table answers not_found
// once authenticated.
func TestUnknownRoutesAreNotFound(t *testing.T) {
	t.Parallel()

	e := newEnv(t)
	rec := e.do(get("/api/v1/nothing-here").as(e.operator))
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", rec.Code)
	}
}
