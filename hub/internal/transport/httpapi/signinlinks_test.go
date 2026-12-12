package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// signInWith is POST /api/v1/session with a sign-in link as the bearer.
func signInWith(link string) request {
	return request{method: http.MethodPost, path: "/api/v1/session", bearer: link}
}

// TestSignInLinks is a link's life through the API (ADR-0033 §9): it signs
// in once, within 60 seconds, as the operator.
func TestSignInLinks(t *testing.T) {
	t.Parallel()
	e := newEnv(t)

	link := e.signInLink(t)
	e.clock.Advance(59 * time.Second)
	rec := e.do(signInWith(link))
	cookies := rec.Result().Cookies()
	if rec.Code != http.StatusNoContent || len(cookies) != 1 || !strings.HasPrefix(cookies[0].Value, "kpl_sess_") {
		t.Fatalf("sign in with a link: %d, cookies %+v; want 204 and a session cookie", rec.Code, cookies)
	}
	if rec := e.do(request{method: http.MethodGet, path: "/api/v1/apps", cookie: cookies[0].Value}); rec.Code != http.StatusOK {
		t.Errorf("GET /apps with the link's session: %d %s", rec.Code, rec.Body)
	}

	wantUnauthenticated := func(what string, r request) {
		t.Helper()
		rec := e.do(r)
		if rec.Code != http.StatusUnauthorized || problemCode(t, rec) != "unauthenticated" || rec.Header().Get("Set-Cookie") != "" {
			t.Errorf("%s: %d %s, want 401 unauthenticated and no cookie", what, rec.Code, rec.Body)
		}
	}
	wantUnauthenticated("the link a second time", signInWith(link))

	expired := e.signInLink(t)
	e.clock.Advance(60 * time.Second)
	wantUnauthenticated("a link at 60 s", signInWith(expired))
	wantUnauthenticated("an unknown link", signInWith("kpl_link_"+strings.Repeat("0", 64)))
}

// TestSignInLinkWorksNowhereElse presents a live link to every other route,
// and in the cookie: each refuses it without spending it.
func TestSignInLinkWorksNowhereElse(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	link := e.signInLink(t)

	for _, r := range []request{
		get("/api/v1/apps"),
		get("/api/v1/hub"),
		get("/api/v1/stream"),
		get("/api/v1/tokens"),
		post("/api/v1/pairing-codes", `{}`),
		post("/api/v1/sign-in-links", ""),
		del("/api/v1/session"),
		get("/api/v1/nope"),
	} {
		rec := e.do(r.as(link))
		if rec.Code != http.StatusUnauthorized || problemCode(t, rec) != "unauthenticated" {
			t.Errorf("%s %s with a link: %d %s, want 401 unauthenticated", r.method, r.path, rec.Code, rec.Body)
		}
	}
	// A link is never read from the cookie, even on the session route.
	cookie := request{method: http.MethodPost, path: "/api/v1/session", cookie: link}
	if rec := e.do(cookie); rec.Code != http.StatusUnauthorized || rec.Header().Get("Set-Cookie") != "" {
		t.Errorf("POST /session with the link as the cookie: %d %s, want 401 and no cookie", rec.Code, rec.Body)
	}

	if rec := e.do(signInWith(link)); rec.Code != http.StatusNoContent {
		t.Errorf("the link after every refusal: %d %s, want 204: a refusal doesn't spend it", rec.Code, rec.Body)
	}
}

// TestSignInLinkNeedsTheOperatorToken: a session can't create a link, so it
// can't extend itself, and an app can't either.
func TestSignInLinkNeedsTheOperatorToken(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	app := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret

	for name, r := range map[string]request{
		"a session": {method: http.MethodPost, path: "/api/v1/sign-in-links", cookie: e.signIn(t)},
		"an app":    post("/api/v1/sign-in-links", "").as(app),
	} {
		if rec := e.do(r); rec.Code != http.StatusForbidden || problemCode(t, rec) != "forbidden" {
			t.Errorf("create a link as %s: %d %s, want 403 forbidden", name, rec.Code, rec.Body)
		}
	}
}
