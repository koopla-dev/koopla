package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The mailer's tools: send_receipt, send_email with a pattern the checker
// refuses, which is dropped, and a tool whose name isn't an action's, which
// is skipped (ADR-0025 §3).
const mailerTools = `[
	{"name": "send_receipt", "description": "Send a receipt for an order", "inputSchema": {"type": "object",
		"required": ["to", "order"], "properties": {"to": {"type": "string"}, "order": {"type": "string"}}}},
	{"name": "send_email", "description": "Send an email", "inputSchema": {"type": "object",
		"required": ["to"], "properties": {"to": {"type": "string", "pattern": "^(?!\\.)[^@]+@[^@]+$"}}}},
	{"name": "9lives", "inputSchema": {"type": "object"}}
]`

// TestGoldenMCP pins the routes and problems of ADR-0025 §8: both pairing
// forms' problems, an MCP pairing's 201, and the operator's sync.
func TestGoldenMCP(t *testing.T) {
	t.Parallel()

	invoicer := string(fixture(t, "manifests/valid/invoicer.json"))
	mcpPairing := func(code, app string) request {
		return post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"`+app+`","url":"https://mailer.example/mcp"}}`)
	}
	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"pairing-mcp-created", "Pairing", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			code, _ := e.createCode(t)
			e.clock.Advance(time.Minute)
			return mcpPairing(code, "mailer")
		}},
		{"pairing-request-invalid", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"Mailer","url":"ftp://mailer.example/mcp"}}`)
		}},
		{"pairing-request-neither", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return post("/api/v1/pairings", `{"code":"`+code+`"}`)
		}},
		{"pairing-app-managed", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return mcpPairing(code, "mailer-local")
		}},
		{"pairing-mcp-unreachable", "Problem", func(t *testing.T, e *env) request {
			e.servers.fail("mailer", &domain.MCPUnreachableError{Reason: domain.MCPNeedsAuthorization, HTTPStatus: 401})
			code, _ := e.createCode(t)
			return mcpPairing(code, "mailer")
		}},
		{"pairing-mcp-code-invalid", "Problem", func(_ *testing.T, _ *env) request {
			return mcpPairing("KPL-AAA-AAA", "mailer")
		}},
		{"sync-published", "McpSync", func(_ *testing.T, e *env) request {
			e.servers.serve("mailer-local")
			return post("/api/v1/apps/mailer-local/sync", "").as(e.operator)
		}},
		{"sync-unchanged", "McpSync", func(t *testing.T, e *env) request {
			e.servers.serve("mailer-local")
			e.sync(t, "mailer-local")
			e.clock.Advance(time.Minute)
			return post("/api/v1/apps/mailer-local/sync", "").as(e.operator)
		}},
		{"sync-app-not-found", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/apps/nope/sync", "").as(e.operator)
		}},
		{"sync-not-mcp", "Problem", func(t *testing.T, e *env) request {
			e.publish(t, invoicer)
			return post("/api/v1/apps/invoicer/sync", "").as(e.operator)
		}},
		{"sync-mcp-unreachable", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer-local")
			e.sync(t, "mailer-local")
			e.servers.fail("mailer-local", &domain.MCPUnreachableError{Reason: domain.MCPNotRunning})
			return post("/api/v1/apps/mailer-local/sync", "").as(e.operator)
		}},
		{"sync-not-serving", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			code, _ := e.createCode(t)
			rec := e.do(mcpPairing(code, "mailer"))
			if rec.Code != http.StatusCreated {
				t.Fatalf("pair: %d %s", rec.Code, rec.Body)
			}
			var p paired
			decode(t, rec, &p)
			if rec := e.do(del("/api/v1/tokens/" + p.Token.ID).as(e.operator)); rec.Code != http.StatusNoContent {
				t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
			}
			return post("/api/v1/apps/mailer/sync", "").as(e.operator)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			req := tt.req(t, e)
			checkGolden(t, tt.name, tt.def, e.do(req))
		})
	}
}

// TestMCPPairingRequestIsAPairingRequest: the mcp form the tests send is
// the schema's.
func TestMCPPairingRequestIsAPairingRequest(t *testing.T) {
	t.Parallel()
	body := `{"code":"KPL-7Q4-M2X","mcp":{"app":"mailer","url":"https://mailer.example/mcp"}}`
	if err := validate.HubAPI("PairingRequest", []byte(body)); err != nil {
		t.Errorf("the mcp form is not a PairingRequest: %v", err)
	}
}

// TestSyncNeedsTheOperator: an app's own token can't sync, even its own.
func TestSyncNeedsTheOperator(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	notes := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	if rec := e.do(post("/api/v1/apps/notes/sync", "").as(notes.Secret)); rec.Code != http.StatusForbidden {
		t.Errorf("sync as the app: %d %s, want 403", rec.Code, rec.Body)
	}
	if rec := e.do(post("/api/v1/apps/notes/sync", "")); rec.Code != http.StatusUnauthorized {
		t.Errorf("sync without a token: %d, want 401", rec.Code)
	}
}

// sync syncs app as the operator.
func (e *env) sync(t *testing.T, app string) {
	t.Helper()
	if rec := e.do(post("/api/v1/apps/"+app+"/sync", "").as(e.operator)); rec.Code != http.StatusOK {
		t.Fatalf("sync %s: %d %s", app, rec.Code, rec.Body)
	}
}

// fakeServers is core.MCPServers with a tool list or a failure per app,
// some apps it runs as stdio servers, and the bearer token an app needs.
type fakeServers struct {
	configured []domain.AppID

	mu    sync.Mutex
	tools map[domain.AppID][]domain.MCPTool
	errs  map[domain.AppID]error
	need  map[domain.AppID]domain.Secret
}

func newFakeServers(configured ...domain.AppID) *fakeServers {
	return &fakeServers{
		configured: configured, tools: map[domain.AppID][]domain.MCPTool{}, errs: map[domain.AppID]error{},
		need: map[domain.AppID]domain.Secret{},
	}
}

// mailerNeeds makes mailer answer 401 to a list without bearer, and 403 to
// one with another.
func (f *fakeServers) mailerNeeds(bearer domain.Secret) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.need["mailer"] = bearer
}

// serve makes app list mailerTools.
func (f *fakeServers) serve(app domain.AppID) {
	tools, err := domain.ParseMCPTools([]byte(mailerTools))
	if err != nil {
		panic(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tools[app], f.errs[app] = tools, nil
}

func (f *fakeServers) fail(app domain.AppID, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.errs[app] = err
}

func (f *fakeServers) ListTools(_ context.Context, app domain.AppID, to domain.Endpoint) ([]domain.MCPTool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if to.Transport.Stdio() && !f.Runs(app) {
		return nil, fmt.Errorf("no stdio server %s: %w", app, domain.ErrNotServing)
	}
	if err := f.errs[app]; err != nil {
		return nil, err
	}
	switch need, ok := f.need[app]; {
	case ok && to.Bearer == "":
		return nil, &domain.MCPUnreachableError{Reason: domain.MCPNeedsAuthorization, HTTPStatus: http.StatusUnauthorized}
	case ok && to.Bearer != need:
		return nil, &domain.MCPUnreachableError{Reason: domain.MCPAuthorizationRefused, HTTPStatus: http.StatusForbidden}
	}
	return slices.Clone(f.tools[app]), nil
}

func (f *fakeServers) Runs(app domain.AppID) bool { return slices.Contains(f.configured, app) }

func (f *fakeServers) Configured() []domain.AppID {
	out := slices.Clone(f.configured)
	slices.SortFunc(out, func(a, b domain.AppID) int { return strings.Compare(string(a), string(b)) })
	return out
}
