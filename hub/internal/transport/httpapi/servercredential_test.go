package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// sentinel is a bearer token no response, problem or log line may hold
// (ADR-0030 §11).
const sentinel = "kpl-sentinel-9f2b7c41d0e8"

// putCredential is PUT /api/v1/tokens/{id}/server-credential.
func putCredential(id, body string) request {
	return request{
		method: http.MethodPut, path: "/api/v1/tokens/" + id + "/server-credential",
		contentType: "application/json", body: body,
	}
}

// pairMCP pairs mailer at https://mailer.example/mcp with body's extra
// members after its url, and returns its token's id.
func (e *env) pairMCP(t *testing.T, extra string) string {
	t.Helper()
	code, _ := e.createCode(t)
	rec := e.do(post("/api/v1/pairings",
		`{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp"`+extra+`}}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("pair: %d %s", rec.Code, rec.Body)
	}
	var p paired
	decode(t, rec, &p)
	return p.Token.ID
}

// TestGoldenServerCredential pins the route of ADR-0030 §7, its problems,
// and a token's serverCredential in GET /api/v1/tokens.
func TestGoldenServerCredential(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"pairing-mcp-bearer", "Pairing", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinel)
			code, _ := e.createCode(t)
			e.clock.Advance(time.Minute)
			return post("/api/v1/pairings",
				`{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp","bearer":"`+sentinel+`"}}`)
		}},
		{"pairing-mcp-authorization", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinel)
			code, _ := e.createCode(t)
			return post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp"}}`)
		}},
		{"pairing-mcp-bearer-invalid", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return post("/api/v1/pairings",
				`{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp","bearer":"`+sentinel+` x"}}`)
		}},
		{"tokens-server-credential", "TokenList", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinel)
			e.pairMCP(t, `,"bearer":"`+sentinel+`"`)
			return get("/api/v1/tokens").as(e.operator)
		}},
		{"server-credential-set", "McpSync", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			e.servers.mailerNeeds(sentinel)
			e.clock.Advance(time.Minute)
			return putCredential(id, `{"bearer":"`+sentinel+`"}`).as(e.operator)
		}},
		{"server-credential-invalid", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			return putCredential(id, `{"bearer":"`+sentinel+"\\r\\n"+`"}`).as(e.operator)
		}},
		{"server-credential-not-json", "Problem", func(_ *testing.T, e *env) request {
			return putCredential("tok_0000000000000000", `{"bearer":`).as(e.operator)
		}},
		{"server-credential-token-not-found", "Problem", func(_ *testing.T, e *env) request {
			return putCredential("tok_0000000000000000", `{"bearer":"`+sentinel+`"}`).as(e.operator)
		}},
		{"server-credential-not-serving-token", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			notes := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
			return putCredential(notes.Token.ID, `{"bearer":"`+sentinel+`"}`).as(e.operator)
		}},
		{"server-credential-refused", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			e.servers.mailerNeeds("another-token")
			return putCredential(id, `{"bearer":"`+sentinel+`"}`).as(e.operator)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			req := tt.req(t, e)
			rec := e.do(req)
			if strings.Contains(rec.Body.String(), sentinel) {
				t.Errorf("the answer holds the bearer token: %s", rec.Body)
			}
			checkGolden(t, tt.name, tt.def, rec)
		})
	}
}

// TestServerCredentialNeedsTheOperator: neither the app's own token nor a
// request without one may set it.
func TestServerCredentialNeedsTheOperator(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	notes := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	body := `{"bearer":"` + sentinel + `"}`
	if rec := e.do(putCredential(notes.Token.ID, body).as(notes.Secret)); rec.Code != http.StatusForbidden {
		t.Errorf("as the app: %d %s, want 403", rec.Code, rec.Body)
	}
	if rec := e.do(putCredential(notes.Token.ID, body)); rec.Code != http.StatusUnauthorized {
		t.Errorf("without a token: %d, want 401", rec.Code)
	}
}

// TestServerCredentialIsUsedAndNeverShown sets, replaces and is refused a
// bearer token through every route, then checks the hub calls the server
// with the stored one and that no answer, problem or log line ever holds
// it (ADR-0030 §11).
func TestServerCredentialIsUsedAndNeverShown(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.servers.serve("mailer")
	e.servers.mailerNeeds(sentinel)
	var answers strings.Builder
	do := func(r request, want int) {
		t.Helper()
		rec := e.do(r)
		answers.WriteString(rec.Body.String())
		if rec.Code != want {
			t.Fatalf("%s %s: %d %s, want %d", r.method, r.path, rec.Code, rec.Body, want)
		}
	}

	id := e.pairMCP(t, `,"bearer":"`+sentinel+`"`)
	do(post("/api/v1/apps/mailer/sync", "").as(e.operator), http.StatusOK)
	do(get("/api/v1/tokens").as(e.operator), http.StatusOK)
	do(putCredential(id, `{"bearer":"`+sentinel+`"}`).as(e.operator), http.StatusOK)
	do(putCredential(id, `{"bearer":"`+sentinel+` "}`).as(e.operator), http.StatusUnprocessableEntity)
	do(putCredential(id, `{"bearer":"`+sentinel+`","extra":1}`).as(e.operator), http.StatusUnprocessableEntity)
	do(putCredential(id, `{"bearer":"`+sentinel+`"`).as(e.operator), http.StatusBadRequest)

	// The server now wants another token: the stored one is refused, and
	// stays stored.
	e.servers.mailerNeeds("rotated-" + sentinel)
	do(putCredential(id, `{"bearer":"`+sentinel+`"}`).as(e.operator), http.StatusBadGateway)
	do(post("/api/v1/apps/mailer/sync", "").as(e.operator), http.StatusBadGateway)
	do(putCredential(id, `{"bearer":"rotated-`+sentinel+`"}`).as(e.operator), http.StatusOK)
	do(post("/api/v1/apps/mailer/sync", "").as(e.operator), http.StatusOK)
	do(get("/api/v1/audit").as(e.operator), http.StatusOK)
	do(get("/api/v1/audit/export").as(e.operator), http.StatusOK)

	if strings.Contains(answers.String(), sentinel) {
		t.Errorf("an answer holds the bearer token:\n%s", answers.String())
	}
	if logs := e.logs.String(); strings.Contains(logs, sentinel) {
		t.Errorf("the log holds the bearer token:\n%s", logs)
	}
}

// TestRevokeDeletesTheServerCredential: revoking the serving token deletes
// its credential, so the token list shows none, and the token can't take
// another: it is token_not_found, as for any revoked token.
func TestRevokeDeletesTheServerCredential(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.servers.serve("mailer")
	e.servers.mailerNeeds(sentinel)
	id := e.pairMCP(t, `,"bearer":"`+sentinel+`"`)
	if rec := e.do(del("/api/v1/tokens/" + id).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
	}
	if rec := e.do(putCredential(id, `{"bearer":"`+sentinel+`"}`).as(e.operator)); rec.Code != http.StatusNotFound {
		t.Errorf("set on a revoked token: %d %s, want 404", rec.Code, rec.Body)
	}
	var list struct {
		Tokens []struct {
			ID               string          `json:"id"`
			ServerCredential *map[string]any `json:"serverCredential"`
		} `json:"tokens"`
	}
	decode(t, e.do(get("/api/v1/tokens").as(e.operator)), &list)
	for _, tok := range list.Tokens {
		if tok.ID == id && tok.ServerCredential != nil {
			t.Errorf("the revoked token still has a credential: %v", *tok.ServerCredential)
		}
	}
}

// TestUnreachableReasonIsInTheProblem: mcp_unreachable names its reason, as
// the CLI and dashboard branch on it, never on the detail.
func TestUnreachableReasonIsInTheProblem(t *testing.T) {
	t.Parallel()
	for _, reason := range []domain.MCPUnreachableReason{
		domain.MCPNoConnection, domain.MCPNeedsAuthorization, domain.MCPAuthorizationRefused,
	} {
		e := newEnv(t)
		e.servers.fail("mailer", &domain.MCPUnreachableError{Reason: reason, HTTPStatus: http.StatusUnauthorized})
		code, _ := e.createCode(t)
		rec := e.do(post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp"}}`))
		var p struct {
			Code   string `json:"code"`
			Reason string `json:"reason"`
		}
		decode(t, rec, &p)
		if p.Code != "mcp_unreachable" || p.Reason != string(reason) {
			t.Errorf("%s: code %q reason %q", reason, p.Code, p.Reason)
		}
	}
}
