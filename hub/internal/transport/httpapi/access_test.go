package httpapi_test

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// TestGoldenAccess pins the endpoints and problems of ADR-0007 §8 and §9 to
// testdata/<name>.golden. Each case prepares the hub, then returns the
// request whose response is pinned. Every body but the session's is checked
// against hub-api.schema.json too (ADR-0007 §12).
func TestGoldenAccess(t *testing.T) {
	t.Parallel()

	invoicer := string(fixture(t, "manifests/valid/invoicer.json"))
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	pairing := func(code, manifest string) request {
		return post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+manifest+`}`)
	}

	tests := []struct {
		name, def string
		req       func(t *testing.T, e *env) request
	}{
		{"pairing-code-created", "PairingCode", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{}`).as(e.operator)
		}},
		{"pairing-code-created-scopes", "PairingCode", func(t *testing.T, e *env) request {
			e.publish(t, notes)
			return post("/api/v1/pairing-codes", `{"scopes":["events:publish","actions:call:notes","events:publish"]}`).as(e.operator)
		}},
		{"pairing-code-scope-invalid", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"scopes":["actions:serve","events:subscribe:shop"]}`).as(e.operator)
		}},
		{"pairing-code-scope-unknown-app", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"scopes":["actions:call:nope"]}`).as(e.operator)
		}},
		{"pairing-code-not-json", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/pairing-codes", `{"scopes":"all"}`).as(e.operator)
		}},
		{"pairing-code-active", "PairingCode", func(t *testing.T, e *env) request {
			_, id := e.createCode(t)
			e.clock.Advance(time.Minute)
			return get("/api/v1/pairing-codes/" + id).as(e.operator)
		}},
		{"pairing-code-used", "PairingCode", func(t *testing.T, e *env) request {
			code, id := e.createCode(t)
			e.clock.Advance(time.Minute)
			e.pair(t, code, notes)
			return get("/api/v1/pairing-codes/" + id).as(e.operator)
		}},
		{"pairing-code-expired", "PairingCode", func(t *testing.T, e *env) request {
			_, id := e.createCode(t)
			e.clock.Advance(10 * time.Minute)
			return get("/api/v1/pairing-codes/" + id).as(e.operator)
		}},
		{"pairing-code-not-found", "Problem", func(_ *testing.T, e *env) request {
			return get("/api/v1/pairing-codes/pc_0000000000000000").as(e.operator)
		}},
		{"pairing-created", "Pairing", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			e.clock.Advance(time.Minute)
			return pairing(code, invoicer)
		}},
		{"pairing-code-invalid", "Problem", func(_ *testing.T, _ *env) request {
			return pairing("KPL-AAA-AAA", invoicer)
		}},
		{"pairing-code-expired-exchange", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			e.clock.Advance(10 * time.Minute)
			return pairing(code, invoicer)
		}},
		{"pairing-code-used-exchange", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			e.pair(t, code, notes)
			return pairing(code, notes)
		}},
		{"pairing-too-many-attempts", "Problem", func(t *testing.T, e *env) request {
			for range 10 {
				if rec := e.do(pairing("KPL-AAA-AAA", notes)); rec.Code != http.StatusBadRequest {
					t.Fatalf("wrong code: %d %s", rec.Code, rec.Body)
				}
			}
			e.clock.Advance(1500 * time.Millisecond)
			code, _ := e.createCode(t)
			return pairing(code, notes)
		}},
		{"pairing-forbidden", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t, "contracts:publish", "events:publish")
			return pairing(code, invoicer)
		}},
		{"pairing-manifest-invalid", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return pairing(code, invalidDocument(t, "manifests/invalid/action-unknown-field.json"))
		}},
		{"pairing-not-json", "Problem", func(_ *testing.T, _ *env) request {
			return post("/api/v1/pairings", `{"code":`)
		}},
		{"tokens", "TokenList", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			e.clock.Advance(time.Minute)
			shop := e.pair(t, code, notes)
			e.clock.Advance(time.Minute)
			code, _ = e.createCode(t)
			e.pair(t, code, invoicer)
			e.clock.Advance(time.Minute)
			if rec := e.do(post("/api/v1/apps/notes/heartbeat", "").as(shop.Secret)); rec.Code != http.StatusNoContent {
				t.Fatalf("heartbeat: %d %s", rec.Code, rec.Body)
			}
			e.clock.Advance(time.Minute)
			e.createCIToken(t, "invoicer")
			return get("/api/v1/tokens").as(e.operator)
		}},
		{"tokens-empty", "TokenList", func(_ *testing.T, e *env) request {
			return get("/api/v1/tokens").as(e.operator)
		}},
		{"token-revoked", "", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			paired := e.pair(t, code, notes)
			return del("/api/v1/tokens/" + paired.Token.ID).as(e.operator)
		}},
		{"token-not-found", "Problem", func(_ *testing.T, e *env) request {
			return del("/api/v1/tokens/tok_0000000000000000").as(e.operator)
		}},
		{"session-created", notInSpec, func(_ *testing.T, e *env) request {
			return request{method: http.MethodPost, path: "/api/v1/session", bearer: e.operator}
		}},
		{"session-deleted", notInSpec, func(t *testing.T, e *env) request {
			return request{method: http.MethodDelete, path: "/api/v1/session", cookie: e.signIn(t)}
		}},
		{"sign-in-link-created", "SignInLink", func(_ *testing.T, e *env) request {
			return post("/api/v1/sign-in-links", "").as(e.operator)
		}},
		{"session-created-with-link", notInSpec, func(t *testing.T, e *env) request {
			return request{method: http.MethodPost, path: "/api/v1/session", bearer: e.signInLink(t)}
		}},
		{"session-link-used", "Problem", func(t *testing.T, e *env) request {
			link := e.signInLink(t)
			if rec := e.do(request{method: http.MethodPost, path: "/api/v1/session", bearer: link}); rec.Code != http.StatusNoContent {
				t.Fatalf("the first sign-in with the link: %d %s", rec.Code, rec.Body)
			}
			return request{method: http.MethodPost, path: "/api/v1/session", bearer: link}
		}},
		{"unauthenticated", "Problem", func(_ *testing.T, _ *env) request {
			return get("/api/v1/apps")
		}},
		{"forbidden-operator", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t)
			return get("/api/v1/apps").as(e.pair(t, code, notes).Secret)
		}},
		{"forbidden-scope", "Problem", func(t *testing.T, e *env) request {
			code, _ := e.createCode(t, "contracts:publish")
			paired := e.pair(t, code, notes)
			withEvents := `{"koopla":"0.1","app":"notes","version":"0.2.0","transport":{"kind":"websocket"},` +
				`"events":{"note.created":{"payload":{"type":"object"}}}}`
			return post("/api/v1/manifests", withEvents).as(paired.Secret)
		}},
		{"forbidden-app", "Problem", func(t *testing.T, e *env) request {
			e.publish(t, invoicer)
			code, _ := e.createCode(t)
			return post("/api/v1/apps/invoicer/heartbeat", "").as(e.pair(t, code, notes).Secret)
		}},
		{"cross-origin", "Problem", func(_ *testing.T, e *env) request {
			r := post("/api/v1/pairing-codes", `{}`).as(e.operator)
			r.header = http.Header{"Sec-Fetch-Site": {"cross-site"}}
			return r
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

// TestEveryEndpointNeedsACredential checks that every route but the pairing
// and link exchanges answers 401 without a credential, and that app tokens can't use
// the operator's routes.
func TestEveryEndpointNeedsACredential(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	code, codeID := e.createCode(t)
	app := e.pair(t, code, notes).Secret
	if _, err := e.access.EnsureCallKey(t.Context()); err != nil {
		t.Fatal(err)
	}

	operatorOnly := []request{
		get("/api/v1/apps"),
		get("/api/v1/apps/notes"),
		get("/api/v1/apps/notes/manifests"),
		get("/api/v1/apps/notes/manifests/0.1.0"),
		post("/api/v1/pairing-codes", `{}`),
		get("/api/v1/pairing-codes/" + codeID),
		get("/api/v1/tokens"),
		post("/api/v1/tokens", `{"kind":"ci","app":"notes"}`),
		get("/api/v1/links"),
		del("/api/v1/links/ada"),
		del("/api/v1/tokens/tok_0000000000000000"),
		post("/api/v1/tokens/tok_0000000000000000/consents", ""),
		get("/api/v1/consents/cs_0000000000000000"),
		{method: http.MethodPost, path: "/api/v1/session"},
		{method: http.MethodPost, path: "/api/v1/sign-in-links"},
	}
	others := []request{
		post("/api/v1/manifests", notes),
		post("/api/v1/manifests/check", notes),
		post("/api/v1/apps/notes/heartbeat", ""),
		get("/api/v1/call-keys"),
		{method: http.MethodDelete, path: "/api/v1/session"},
		get("/api/v1/nope"),
	}
	for _, r := range append(operatorOnly, others...) {
		for name, anonymous := range map[string]request{
			"no credential":        r,
			"Basic authentication": {method: r.method, path: r.path, contentType: r.contentType, body: r.body, header: http.Header{"Authorization": {"Basic b3A6b3A="}}},
			"an unknown token":     r.as("kpl_live_" + strings.Repeat("0", 64)),
			"an unknown link":      r.as("kpl_link_" + strings.Repeat("0", 64)),
			"an unknown cookie":    {method: r.method, path: r.path, contentType: r.contentType, body: r.body, cookie: "kpl_sess_nope"},
		} {
			rec := e.do(anonymous)
			if rec.Code != http.StatusUnauthorized || problemCode(t, rec) != "unauthenticated" || rec.Header().Get("WWW-Authenticate") != "Bearer" {
				t.Errorf("%s %s with %s: %d %s, want 401 unauthenticated with WWW-Authenticate: Bearer", r.method, r.path, name, rec.Code, rec.Body)
			}
		}
	}
	for _, r := range operatorOnly {
		rec := e.do(r.as(app))
		if rec.Code != http.StatusForbidden || problemCode(t, rec) != "forbidden" {
			t.Errorf("%s %s with an app token: %d %s, want 403 forbidden", r.method, r.path, rec.Code, rec.Body)
		}
	}
	// The app's own writes, its check, and reading the hub's call keys,
	// work with its token.
	for _, r := range others[:4] {
		if rec := e.do(r.as(app)); rec.Code >= 300 {
			t.Errorf("%s %s with the app's token: %d %s", r.method, r.path, rec.Code, rec.Body)
		}
	}
}

// TestRevokedTokenStopsWorkingImmediately is the first "done when" of
// BORG-394.
func TestRevokedTokenStopsWorkingImmediately(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	paired := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	heartbeat := post("/api/v1/apps/notes/heartbeat", "").as(paired.Secret)

	if rec := e.do(heartbeat); rec.Code != http.StatusNoContent {
		t.Fatalf("heartbeat before revoking: %d %s", rec.Code, rec.Body)
	}
	if rec := e.do(del("/api/v1/tokens/" + paired.Token.ID).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
	}
	rec := e.do(heartbeat)
	if rec.Code != http.StatusUnauthorized || problemCode(t, rec) != "unauthenticated" {
		t.Errorf("heartbeat right after revoking: %d %s, want 401 unauthenticated", rec.Code, rec.Body)
	}
	// Revoking again is not an error, and the token is no longer listed.
	if rec := e.do(del("/api/v1/tokens/" + paired.Token.ID).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Errorf("revoking again: %d %s, want 204", rec.Code, rec.Body)
	}
	if rec := e.do(get("/api/v1/tokens").as(e.operator)); !strings.Contains(rec.Body.String(), `"tokens":[]`) {
		t.Errorf("tokens after revoking: %s", rec.Body)
	}
}

// TestExpiredOrReusedCodesAreRejected is the second "done when" of
// BORG-394, end to end.
func TestExpiredOrReusedCodesAreRejected(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	exchange := func(code string) *httptest.ResponseRecorder {
		return e.do(post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+notes+`}`))
	}

	used, _ := e.createCode(t)
	e.pair(t, used, notes)
	if rec := exchange(used); rec.Code != http.StatusGone || problemCode(t, rec) != "pairing_code_used" {
		t.Errorf("reused code: %d %s, want 410 pairing_code_used", rec.Code, rec.Body)
	}

	expired, _ := e.createCode(t)
	e.clock.Advance(10 * time.Minute)
	if rec := exchange(expired); rec.Code != http.StatusGone || problemCode(t, rec) != "pairing_code_expired" {
		t.Errorf("expired code: %d %s, want 410 pairing_code_expired", rec.Code, rec.Body)
	}
}

func TestSessionCookie(t *testing.T) {
	t.Parallel()
	e := newEnv(t)

	signIn := request{method: http.MethodPost, path: "/api/v1/session", bearer: e.operator}
	rec := e.do(signIn)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("sign in: %d %s", rec.Code, rec.Body)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("sign in set %d cookies, want 1", len(cookies))
	}
	c := cookies[0]
	if c.Name != "koopla_session" || !strings.HasPrefix(c.Value, "kpl_sess_") || c.Path != "/" ||
		!c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.MaxAge != 2592000 || c.Secure {
		t.Errorf("cookie = %+v, want koopla_session=kpl_sess_…; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000, not Secure over HTTP", c)
	}

	// The cookie authenticates as the operator.
	if rec := e.do(request{method: http.MethodGet, path: "/api/v1/apps", cookie: c.Value}); rec.Code != http.StatusOK {
		t.Errorf("GET /apps with the cookie: %d %s", rec.Code, rec.Body)
	}
	// A session can't make another session.
	if rec := e.do(request{method: http.MethodPost, path: "/api/v1/session", cookie: c.Value}); rec.Code != http.StatusForbidden {
		t.Errorf("sign in with a session: %d %s, want 403", rec.Code, rec.Body)
	}
	// Over TLS the cookie is Secure.
	tlsReq := newRequest(signIn)
	tlsReq.TLS = &tls.ConnectionState{}
	tlsRec := serve(e.handler, tlsReq)
	if got := tlsRec.Result().Cookies(); len(got) != 1 || !got[0].Secure {
		t.Errorf("sign in over TLS: cookies %+v, want one Secure cookie", got)
	}

	// Signing out with a bearer token changes nothing.
	if rec := e.do(request{method: http.MethodDelete, path: "/api/v1/session", bearer: e.operator}); rec.Code != http.StatusNoContent || rec.Header().Get("Set-Cookie") != "" {
		t.Errorf("sign out with a bearer token: %d, Set-Cookie %q; want 204 and no cookie", rec.Code, rec.Header().Get("Set-Cookie"))
	}
	if rec := e.do(get("/api/v1/apps").as(e.operator)); rec.Code != http.StatusOK {
		t.Errorf("the operator token after a bearer sign-out: %d", rec.Code)
	}

	// Signing out with the cookie revokes the session and clears the cookie.
	rec = e.do(request{method: http.MethodDelete, path: "/api/v1/session", cookie: c.Value})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", rec.Code, rec.Body)
	}
	if cleared := rec.Result().Cookies(); len(cleared) != 1 || cleared[0].MaxAge >= 0 || cleared[0].Value != "" {
		t.Errorf("sign out cookies = %+v, want koopla_session cleared", cleared)
	}
	if rec := e.do(request{method: http.MethodGet, path: "/api/v1/apps", cookie: c.Value}); rec.Code != http.StatusUnauthorized {
		t.Errorf("GET /apps with a signed-out cookie: %d, want 401", rec.Code)
	}
}

func TestCrossOriginWrites(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	session := e.signIn(t)

	tests := []struct {
		name   string
		header http.Header
		method string
		want   int
	}{
		{"another site", http.Header{"Sec-Fetch-Site": {"cross-site"}}, http.MethodPost, http.StatusForbidden},
		{"another port on localhost", http.Header{"Origin": {"http://localhost:5173"}}, http.MethodPost, http.StatusForbidden},
		{"a delete from another site", http.Header{"Sec-Fetch-Site": {"same-site"}}, http.MethodDelete, http.StatusForbidden},
		{"the same origin", http.Header{"Sec-Fetch-Site": {"same-origin"}}, http.MethodPost, http.StatusCreated},
		{"a non-browser client", nil, http.MethodPost, http.StatusCreated},
		{"a read from another site", http.Header{"Sec-Fetch-Site": {"cross-site"}}, http.MethodGet, http.StatusOK},
	}
	for _, tt := range tests {
		r := request{method: tt.method, cookie: session, header: tt.header}
		switch tt.method {
		case http.MethodPost:
			r.path, r.contentType, r.body = "/api/v1/pairing-codes", "application/json", `{}`
		case http.MethodDelete:
			r.path = "/api/v1/tokens/tok_0000000000000000"
		default:
			r.path = "/api/v1/tokens"
		}
		req := newRequest(r)
		req.Host = "localhost:7400"
		rec := serve(e.handler, req)
		if rec.Code != tt.want {
			t.Errorf("%s: %d %s, want %d", tt.name, rec.Code, rec.Body, tt.want)
			continue
		}
		if tt.want == http.StatusForbidden && problemCode(t, rec) != "cross_origin" {
			t.Errorf("%s: %s, want the cross_origin problem", tt.name, rec.Body)
		}
	}
}

// TestSecretsNeverLogged runs every credential through the API, including
// failures, and checks that none reaches the log.
func TestSecretsNeverLogged(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	c := &clock{now: t0}
	feed := core.NewFeed()
	access := core.NewAccess(store, feed, c.Now, &counterRandom{}, core.Hooks{}, testSealingKey)
	operator, _, err := access.EnsureOperator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	e := &env{handler: httpapi.New(httpapi.Config{
		Registry: core.NewRegistry(store, feed, c.Now, streamRandom(1), core.Hooks{}),
		Access:   access,
		Feed:     feed,
		Monitor:  core.NewMonitor(store, feed, c.Now, log),
		Settings: testSettings(t),
		Version:  "0.1.0",
		Log:      log,
	}), clock: c, operator: operator}

	notes := string(fixture(t, "manifests/valid/minimal.json"))
	code, _ := e.createCode(t)
	app := e.pair(t, code, notes).Secret
	session := e.signIn(t)
	link := e.signInLink(t)
	e.do(post("/api/v1/apps/notes/heartbeat", "").as(app))
	e.do(get("/api/v1/apps").as(app))
	e.do(request{method: http.MethodGet, path: "/api/v1/apps", cookie: session})

	// Close the store, so the next requests fail inside and are logged.
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, r := range []request{
		get("/api/v1/apps").as(operator),
		{method: http.MethodGet, path: "/api/v1/apps", cookie: session},
		post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+notes+`}`),
		{method: http.MethodPost, path: "/api/v1/session", bearer: link},
	} {
		if rec := e.do(r); rec.Code != http.StatusInternalServerError {
			t.Errorf("%s %s on a closed store: %d, want 500", r.method, r.path, rec.Code)
		}
	}
	if !strings.Contains(logs.String(), "request failed") {
		t.Fatalf("nothing was logged: %q", logs.String())
	}
	normalized := strings.ReplaceAll(strings.TrimPrefix(code, "KPL-"), "-", "")
	for name, secret := range map[string]string{
		"the operator token": operator, "the app token": app, "the session": session, "the pairing code": normalized,
		"the sign-in link": link,
	} {
		if strings.Contains(logs.String(), secret) {
			t.Errorf("the log holds %s:\n%s", name, logs.String())
		}
	}
}

// createCode creates a pairing code as the operator and returns its text
// and id.
func (e *env) createCode(t *testing.T, scopes ...string) (code, id string) {
	t.Helper()
	body := `{}`
	if len(scopes) > 0 {
		raw, err := json.Marshal(map[string][]string{"scopes": scopes})
		if err != nil {
			t.Fatal(err)
		}
		body = string(raw)
	}
	rec := e.do(post("/api/v1/pairing-codes", body).as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create a pairing code: %d %s", rec.Code, rec.Body)
	}
	var created struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	}
	decode(t, rec, &created)
	return created.Code, created.ID
}

type paired struct {
	Secret string `json:"secret"`
	Token  struct {
		ID string `json:"id"`
	} `json:"token"`
}

// pair exchanges a code with a manifest.
func (e *env) pair(t *testing.T, code, manifest string) paired {
	t.Helper()
	rec := e.do(post("/api/v1/pairings", `{"code":"`+code+`","manifest":`+manifest+`}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("pair: %d %s", rec.Code, rec.Body)
	}
	var out paired
	decode(t, rec, &out)
	return out
}

// signInLink creates a sign-in link as the operator and returns its secret.
func (e *env) signInLink(t *testing.T) string {
	t.Helper()
	rec := e.do(post("/api/v1/sign-in-links", "").as(e.operator))
	var body struct {
		Secret string `json:"secret"`
	}
	if rec.Code != http.StatusCreated {
		t.Fatalf("create a sign-in link: %d %s", rec.Code, rec.Body)
	}
	decode(t, rec, &body)
	return body.Secret
}

// signIn signs the dashboard in and returns the session cookie's value.
func (e *env) signIn(t *testing.T) string {
	t.Helper()
	rec := e.do(request{method: http.MethodPost, path: "/api/v1/session", bearer: e.operator})
	cookies := rec.Result().Cookies()
	if rec.Code != http.StatusNoContent || len(cookies) != 1 {
		t.Fatalf("sign in: %d %s", rec.Code, rec.Body)
	}
	return cookies[0].Value
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("decode %s: %v", rec.Body, err)
	}
}

func problemCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var p struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Errorf("the body is not a problem: %s", rec.Body)
	}
	return p.Code
}
