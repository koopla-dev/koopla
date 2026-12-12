package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// testPublicURL is the hub's --public-url in these tests.
const testPublicURL = "http://127.0.0.1:7400"

// The made-up secrets of a sign-in. No answer, problem, stream message or
// log line may hold one (ADR-0034 §14).
const (
	sentinelCode   = "kpl-sentinel-code-5d1e"
	sentinelAccess = "kpl-sentinel-access-77a0"
	sentinelClient = "kpl-sentinel-client-secret-c3"
)

const testIssuer = "https://auth.example"

// fakeAuth is core.AuthorizationServers. It finds no authorization server
// until on is called, and trades only sentinelCode, for sentinelAccess.
type fakeAuth struct {
	mu  sync.Mutex
	as  *domain.AuthorizationServer
	err error // what Discover fails with while as is nil
}

// on makes discovery find the authorization server at testIssuer.
func (f *fakeAuth) on() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.as = &domain.AuthorizationServer{
		Issuer: testIssuer, AuthorizationEndpoint: testIssuer + "/authorize", TokenEndpoint: testIssuer + "/token",
		RegistrationEndpoint: testIssuer + "/register", Resource: "https://mailer.example/mcp", Scope: []string{"mail.send"},
	}
}

// failWith makes discovery fail with err.
func (f *fakeAuth) failWith(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.as, f.err = nil, err
}

func (f *fakeAuth) Discover(context.Context, string, domain.AuthChallenge) (domain.AuthorizationServer, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case f.as != nil:
		return *f.as, nil
	case f.err != nil:
		return domain.AuthorizationServer{}, f.err
	default:
		return domain.AuthorizationServer{}, &domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata}
	}
}

func (f *fakeAuth) Register(_ context.Context, as domain.AuthorizationServer, client domain.ClientMetadata) (domain.ClientRegistration, error) {
	return domain.ClientRegistration{
		Issuer: as.Issuer, RedirectURI: client.RedirectURI.String(), ClientID: "client-1",
		ClientSecret: sentinelClient, AuthMethod: domain.AuthMethodBasic,
	}, nil
}

func (f *fakeAuth) Exchange(_ context.Context, _ domain.Consent, code domain.Secret) (domain.OAuthTokens, error) {
	if code.Reveal() != sentinelCode {
		return domain.OAuthTokens{}, &domain.TokenRequestError{Refused: true, Code: "invalid_grant"}
	}
	return domain.OAuthTokens{Access: sentinelAccess, ExpiresIn: time.Hour}, nil
}

func (f *fakeAuth) Refresh(context.Context, domain.OAuthGrant) (domain.OAuthTokens, error) {
	return domain.OAuthTokens{}, &domain.TokenRequestError{Refused: true, Code: "invalid_grant"}
}

func (f *fakeAuth) Revoke(context.Context, domain.OAuthGrant) error { return nil }

// oauthPairing is the pairing request for mailer with oauth, waiting for
// consent when it isn't "".
func oauthPairing(code, consent string) request {
	oauth := `{}`
	if consent != "" {
		oauth = `{"consent":"` + consent + `"}`
	}
	return post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp","oauth":`+oauth+`}}`)
}

// consentOf is the parts of a Consent these tests read.
type consentOf struct {
	ID               string `json:"id"`
	AuthorizationURL string `json:"authorizationUrl"`
}

// startOAuthPairing makes mailer need the sign-in's access token, starts
// its pairing's sign-in with a new code, and returns the code and the
// sign-in.
func (e *env) startOAuthPairing(t *testing.T) (string, consentOf) {
	t.Helper()
	e.auth.on()
	e.servers.serve("mailer")
	e.servers.mailerNeeds(sentinelAccess)
	code, _ := e.createCode(t)
	rec := e.do(oauthPairing(code, ""))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("pair with oauth: %d %s", rec.Code, rec.Body)
	}
	var pending struct {
		Consent consentOf `json:"consent"`
	}
	decode(t, rec, &pending)
	return code, pending.Consent
}

// callback sends the browser back with query, as the authorization server
// does.
func (e *env) callback(query string) *httptest.ResponseRecorder {
	return e.do(get("/api/v1/oauth/callback?" + query))
}

// stateOf returns the state the sign-in's authorization URL carries.
func stateOf(t *testing.T, c consentOf) string {
	t.Helper()
	u, err := url.Parse(c.AuthorizationURL)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query().Get("state")
}

// signedIn answers c's callback with sentinelCode.
func (e *env) signedIn(t *testing.T, c consentOf) {
	t.Helper()
	rec := e.callback("code=" + sentinelCode + "&state=" + url.QueryEscape(stateOf(t, c)) + "&iss=" + url.QueryEscape(testIssuer))
	if loc := rec.Header().Get("Location"); !strings.Contains(loc, "outcome=connected") {
		t.Fatalf("the callback went to %s", loc)
	}
}

// TestGoldenConsents pins the sign-in routes of ADR-0034 §11, the pairing's
// 202 and its problems, and a grant's serverCredential.
func TestGoldenConsents(t *testing.T) {
	t.Parallel()
	pairOAuth := func(t *testing.T, e *env) string {
		t.Helper()
		code, c := e.startOAuthPairing(t)
		e.signedIn(t, c)
		var p paired
		decode(t, e.do(oauthPairing(code, c.ID)), &p)
		return p.Token.ID
	}
	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"pairing-mcp-oauth-pending", "PairingPending", func(t *testing.T, e *env) request {
			e.auth.on()
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinelAccess)
			code, _ := e.createCode(t)
			return oauthPairing(code, "")
		}},
		{"pairing-mcp-oauth-created", "Pairing", func(t *testing.T, e *env) request {
			code, c := e.startOAuthPairing(t)
			e.signedIn(t, c)
			return oauthPairing(code, c.ID)
		}},
		{"pairing-mcp-oauth-needs-none", "Pairing", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			code, _ := e.createCode(t)
			return oauthPairing(code, "")
		}},
		{"pairing-mcp-consent-failed", "Problem", func(t *testing.T, e *env) request {
			code, c := e.startOAuthPairing(t)
			e.callback("error=invalid_scope&error_description=" + sentinelCode + "&state=" + url.QueryEscape(stateOf(t, c)))
			return oauthPairing(code, c.ID)
		}},
		{"pairing-mcp-consent-expired", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return oauthPairing(code, "cs_0123456789abcdef")
		}},
		{"pairing-mcp-oauth-unavailable", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinelAccess)
			e.auth.failWith(&domain.OAuthUnavailableError{Reason: domain.OAuthNoRegistration, Issuer: testIssuer})
			code, _ := e.createCode(t)
			return oauthPairing(code, "")
		}},
		{"pairing-mcp-authorization-server", "Problem", func(t *testing.T, e *env) request {
			e.auth.on()
			e.servers.serve("mailer")
			e.servers.mailerNeeds(sentinelAccess)
			code, _ := e.createCode(t)
			return post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp"}}`)
		}},
		{"pairing-mcp-bearer-and-oauth", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return post("/api/v1/pairings",
				`{"code":"`+code+`","mcp":{"app":"mailer","url":"https://mailer.example/mcp","bearer":"`+sentinel+`","oauth":{}}}`)
		}},
		{"pairing-mcp-too-many-consents", "Problem", func(t *testing.T, e *env) request {
			e.auth.on()
			code, _ := e.createCode(t)
			for _, app := range []string{"mailer", "mailer1", "mailer2", "mailer3", "mailer4", "mailer5"} {
				e.servers.serve(domain.AppID(app))
				e.servers.fail(domain.AppID(app), &domain.MCPUnreachableError{Reason: domain.MCPNeedsAuthorization, HTTPStatus: http.StatusUnauthorized})
			}
			for _, app := range []string{"mailer1", "mailer2", "mailer3", "mailer4", "mailer5"} {
				rec := e.do(post("/api/v1/pairings", `{"code":"`+code+`","mcp":{"app":"`+app+`","url":"https://mailer.example/mcp","oauth":{}}}`))
				if rec.Code != http.StatusAccepted {
					t.Fatalf("sign-in for %s: %d %s", app, rec.Code, rec.Body)
				}
			}
			e.clock.Advance(time.Minute)
			return oauthPairing(code, "")
		}},
		{"consent-created", "Consent", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			e.auth.on()
			e.servers.mailerNeeds(sentinelAccess)
			return post("/api/v1/tokens/"+id+"/consents", "").as(e.operator)
		}},
		{"consent", "Consent", func(t *testing.T, e *env) request {
			_, c := e.startOAuthPairing(t)
			e.callback("error=access_denied&state=" + url.QueryEscape(stateOf(t, c)))
			return get("/api/v1/consents/" + c.ID).as(e.operator)
		}},
		{"consent-not-found", "Problem", func(*testing.T, *env) request {
			return get("/api/v1/consents/cs_0123456789abcdef")
		}},
		{"consent-mcp-unreachable", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			e.servers.fail("mailer", &domain.MCPUnreachableError{Reason: domain.MCPNoConnection})
			return post("/api/v1/tokens/"+id+"/consents", "").as(e.operator)
		}},
		{"consent-oauth-unavailable", "Problem", func(t *testing.T, e *env) request {
			e.servers.serve("mailer")
			id := e.pairMCP(t, "")
			return post("/api/v1/tokens/"+id+"/consents", "").as(e.operator)
		}},
		{"tokens-server-credential-oauth", "TokenList", func(t *testing.T, e *env) request {
			pairOAuth(t, e)
			return get("/api/v1/tokens")
		}},
		{"tokens-server-credential-needs-consent", "TokenList", func(t *testing.T, e *env) request {
			id := pairOAuth(t, e)
			e.clock.Advance(time.Minute)
			e.failRefresh(t, id, domain.RefreshFailure{At: e.clock.Now(), Failure: domain.RefreshRefused, Error: "invalid_grant"})
			return get("/api/v1/tokens")
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			req := tt.req(t, e)
			if req.bearer == "" && strings.HasPrefix(req.path, "/api/v1/") && req.path != "/api/v1/pairings" {
				req = req.as(e.operator)
			}
			rec := e.do(req)
			checkGolden(t, tt.name, tt.def, rec)
			for _, s := range []string{sentinelCode, sentinelAccess, sentinelClient, sentinel} {
				if strings.Contains(rec.Body.String(), s) || strings.Contains(e.logs.String(), s) {
					t.Errorf("the answer or the log holds %s", s)
				}
			}
		})
	}
}

// failRefresh records failure on token's grant, as the refresher does.
func (e *env) failRefresh(t *testing.T, token string, failure domain.RefreshFailure) {
	t.Helper()
	err := e.store.Update(t.Context(), func(tx core.Tx) error {
		c, err := tx.ServerCredential(t.Context(), domain.TokenID(token))
		if err != nil {
			return err
		}
		info := *c.Grant
		info.Failure, info.RefreshAt = &failure, time.Time{}
		c.Grant = &info
		return tx.PutServerCredential(t.Context(), c)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestOAuthCallback: whatever happens, the callback answers 303 to the
// dashboard's /oauth/result on the public URL, with the outcome, the app
// and the reason only, no-store and no-referrer; it needs no credential and
// answers GET only (ADR-0034 §5).
func TestOAuthCallback(t *testing.T) {
	t.Parallel()
	const result = testPublicURL + "/oauth/result?"
	tests := []struct {
		name  string
		query func(state string) string
		want  string
	}{
		{"connected", func(state string) string {
			return "code=" + sentinelCode + "&state=" + state + "&iss=" + url.QueryEscape(testIssuer)
		}, result + "outcome=connected&app=mailer"},
		{"denied", func(state string) string { return "error=access_denied&state=" + state }, result + "outcome=failed&app=mailer&reason=denied"},
		{"refused", func(state string) string { return "error=server_error&state=" + state }, result + "outcome=failed&app=mailer&reason=refused"},
		{"another issuer", func(state string) string {
			return "code=" + sentinelCode + "&state=" + state + "&iss=https%3A%2F%2Fevil.example"
		}, result + "outcome=failed&app=mailer&reason=refused"},
		{"token request failed", func(state string) string { return "code=wrong&state=" + state }, result + "outcome=failed&app=mailer&reason=token_request_failed"},
		{"unknown state", func(string) string { return "code=" + sentinelCode + "&state=" + sentinelCode }, result + "outcome=failed&reason=expired"},
		{"no query", func(string) string { return "" }, result + "outcome=failed&reason=expired"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			_, c := e.startOAuthPairing(t)
			rec := e.callback(tt.query(url.QueryEscape(stateOf(t, c))))
			if rec.Code != http.StatusSeeOther {
				t.Errorf("status %d, want 303", rec.Code)
			}
			want := http.Header{
				"Location": {tt.want}, "Cache-Control": {"no-store"}, "Referrer-Policy": {"no-referrer"},
			}
			for name := range want {
				if diff := cmp.Diff(want[name], rec.Header().Values(name)); diff != "" {
					t.Errorf("%s (-want +got):\n%s", name, diff)
				}
			}
		})
	}
	t.Run("tools unlisted", func(t *testing.T) {
		t.Parallel()
		e := newEnv(t)
		_, c := e.startOAuthPairing(t)
		e.servers.mailerNeeds("another")
		rec := e.callback("code=" + sentinelCode + "&state=" + url.QueryEscape(stateOf(t, c)))
		if got := rec.Header().Get("Location"); got != result+"outcome=failed&app=mailer&reason=tools_unlisted" {
			t.Errorf("Location = %s", got)
		}
	})
	t.Run("GET only", func(t *testing.T) {
		t.Parallel()
		e := newEnv(t)
		_, c := e.startOAuthPairing(t)
		query := "code=" + sentinelCode + "&state=" + url.QueryEscape(stateOf(t, c))
		if rec := e.do(request{method: http.MethodHead, path: "/api/v1/oauth/callback?" + query}); rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("HEAD: %d, want 405", rec.Code)
		}
		if rec := e.do(post("/api/v1/oauth/callback?"+query, "")); rec.Code != http.StatusUnauthorized {
			t.Errorf("POST: %d, want 401", rec.Code)
		}
		// Neither finished the sign-in: GET still does.
		if loc := e.callback(query).Header().Get("Location"); loc != result+"outcome=connected&app=mailer" {
			t.Errorf("GET after HEAD and POST went to %s", loc)
		}
	})
}

// TestOAuthSecretsNeverShown runs a sign-in from the pairing and from
// Settings through every route, then searches every answer, problem,
// stream message and log line for the code, the access token and the
// client secret, and the stream and the log for the state (ADR-0034 §14).
func TestOAuthSecretsNeverShown(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := openStream(t, e.handler, e.operator)
	s.data() // the hub
	var answers strings.Builder
	do := func(r request, want int) *httptest.ResponseRecorder {
		t.Helper()
		rec := e.do(r)
		answers.WriteString(rec.Body.String())
		answers.WriteString(rec.Header().Get("Location"))
		if rec.Code != want {
			t.Fatalf("%s %s: %d %s, want %d", r.method, r.path, rec.Code, rec.Body, want)
		}
		return rec
	}

	code, c := e.startOAuthPairing(t)
	state := stateOf(t, c)
	do(oauthPairing(code, c.ID), http.StatusAccepted)
	do(get("/api/v1/oauth/callback?code="+sentinelCode+"&state="+url.QueryEscape(state)), http.StatusSeeOther)
	do(get("/api/v1/oauth/callback?code="+sentinelCode+"&state="+url.QueryEscape(state)), http.StatusSeeOther)
	do(get("/api/v1/oauth/callback?code="+sentinelCode+"&state="+sentinelAccess), http.StatusSeeOther)
	var p paired
	decode(t, do(oauthPairing(code, c.ID), http.StatusCreated), &p)
	do(get("/api/v1/consents/"+c.ID).as(e.operator), http.StatusOK)
	created := do(post("/api/v1/tokens/"+p.Token.ID+"/consents", "").as(e.operator), http.StatusCreated)
	do(get(created.Header().Get("Location")).as(e.operator), http.StatusOK)
	do(get("/api/v1/tokens").as(e.operator), http.StatusOK)
	do(post("/api/v1/apps/mailer/sync", "").as(e.operator), http.StatusOK)
	do(get("/api/v1/audit").as(e.operator), http.StatusOK)
	do(get("/api/v1/audit/export").as(e.operator), http.StatusOK)

	var stream strings.Builder
	for msg := s.next(); !strings.Contains(stream.String(), `"consents"`); msg = s.next() {
		stream.WriteString(msg)
	}
	// The state is in the authorization URL, which the answers that start
	// or wait for a sign-in carry, and nowhere else.
	outputs := map[string]string{"an answer": answers.String(), "the stream": stream.String(), "the log": e.logs.String()}
	for name, out := range outputs {
		for _, secret := range []string{sentinelCode, sentinelAccess, sentinelClient, state} {
			if strings.Contains(out, secret) && (secret != state || name != "an answer") {
				t.Errorf("%s holds %s", name, secret)
			}
		}
	}
}
