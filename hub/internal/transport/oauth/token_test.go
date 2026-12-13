package oauth_test

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/oauth"
)

const (
	tokenPath  = "/token"
	revokePath = "/revoke"
	// The sentinels are what no error may ever say.
	sentinelCode     = "sentinel-code-4f1a"
	sentinelVerifier = "sentinel-verifier-9c2e"
	sentinelAccess   = "sentinel-access-77d0"
	sentinelRefresh  = "sentinel-refresh-3b8a"
	sentinelSecret   = "sentinel secret:/+"
	clientID         = "hub client"
)

var sentinels = []string{sentinelCode, sentinelVerifier, sentinelAccess, sentinelRefresh, sentinelSecret, url.QueryEscape(sentinelSecret)}

// tokenAnswer is a token endpoint's successful answer.
var tokenAnswer = map[string]any{
	"access_token":  "new-access",
	"token_type":    "bearer",
	"refresh_token": "new-refresh",
	"expires_in":    3600,
	"scope":         "mail.send offline_access",
}

var wantTokens = domain.OAuthTokens{
	Access:    "new-access",
	Refresh:   "new-refresh",
	ExpiresIn: time.Hour,
	Scope:     []string{"mail.send", "offline_access"},
}

// authMethods are the ways the hub authenticates, with what each puts in
// the body and in HTTP Basic.
var authMethods = []struct {
	method   string
	body     url.Values
	user     string
	password string
}{
	{method: domain.AuthMethodNone, body: url.Values{"client_id": {clientID}}},
	{method: domain.AuthMethodBasic, user: url.QueryEscape(clientID), password: url.QueryEscape(sentinelSecret)},
	{method: domain.AuthMethodPost, body: url.Values{"client_id": {clientID}, "client_secret": {sentinelSecret}}},
}

func consent(origin, method string) domain.Consent {
	return domain.Consent{
		Server: usable(origin, origin+mcpPath, nil),
		Client: domain.ClientRegistration{
			Issuer:       origin,
			RedirectURI:  "http://127.0.0.1:7400/api/v1/oauth/callback",
			ClientID:     clientID,
			ClientSecret: sentinelSecret,
			AuthMethod:   method,
		},
		State:    "sentinel-state",
		Verifier: sentinelVerifier,
		Resource: origin + mcpPath,
	}
}

func grant(origin, method string) domain.OAuthGrant {
	return domain.OAuthGrant{
		Access:             sentinelAccess,
		Refresh:            sentinelRefresh,
		Issuer:             origin,
		TokenEndpoint:      origin + tokenPath,
		RevocationEndpoint: origin + revokePath,
		ClientID:           clientID,
		ClientSecret:       sentinelSecret,
		AuthMethod:         method,
		Resource:           origin + mcpPath,
		RedirectURI:        "http://127.0.0.1:7400/api/v1/oauth/callback",
	}
}

// merge returns a and b's values together.
func merge(a, b url.Values) url.Values {
	out := url.Values{}
	for _, v := range []url.Values{a, b} {
		for k, vs := range v {
			out[k] = append(out[k], vs...)
		}
	}
	return out
}

func TestExchangeSends(t *testing.T) {
	for _, m := range authMethods {
		t.Run(m.method, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(tokenPath, http.StatusOK, tokenAnswer)

			got, err := newServers().Exchange(t.Context(), consent(a.URL(), m.method), sentinelCode)
			if err != nil {
				t.Fatalf("Exchange: %v", err)
			}
			if diff := cmp.Diff(wantTokens, got); diff != "" {
				t.Errorf("Exchange (-want +got):\n%s", diff)
			}
			reqs := a.requests(tokenPath)
			if len(reqs) != 1 {
				t.Fatalf("sent %d token requests, want 1", len(reqs))
			}
			want := seenRequest{
				Method:    http.MethodPost,
				Path:      tokenPath,
				UserAgent: "koopla-hub/test",
				Form: merge(url.Values{
					"grant_type":    {"authorization_code"},
					"code":          {sentinelCode},
					"redirect_uri":  {"http://127.0.0.1:7400/api/v1/oauth/callback"},
					"code_verifier": {sentinelVerifier},
					"resource":      {a.URL() + mcpPath},
				}, m.body),
				User:     m.user,
				Password: m.password,
			}
			if diff := cmp.Diff(want, reqs[0]); diff != "" {
				t.Errorf("the request (-want +got):\n%s", diff)
			}
		})
	}
}

func TestRefreshSends(t *testing.T) {
	for _, m := range authMethods {
		t.Run(m.method, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(tokenPath, http.StatusOK, tokenAnswer)

			got, err := newServers().Refresh(t.Context(), grant(a.URL(), m.method))
			if err != nil {
				t.Fatalf("Refresh: %v", err)
			}
			if diff := cmp.Diff(wantTokens, got); diff != "" {
				t.Errorf("Refresh (-want +got):\n%s", diff)
			}
			reqs := a.requests(tokenPath)
			if len(reqs) != 1 {
				t.Fatalf("sent %d token requests, want 1", len(reqs))
			}
			want := seenRequest{
				Method:    http.MethodPost,
				Path:      tokenPath,
				UserAgent: "koopla-hub/test",
				Form: merge(url.Values{
					"grant_type":    {"refresh_token"},
					"refresh_token": {sentinelRefresh},
					"resource":      {a.URL() + mcpPath},
				}, m.body),
				User:     m.user,
				Password: m.password,
			}
			if diff := cmp.Diff(want, reqs[0]); diff != "" {
				t.Errorf("the request (-want +got):\n%s", diff)
			}
		})
	}
}

func TestTokenAnswers(t *testing.T) {
	cases := []struct {
		name   string
		answer map[string]any
		want   domain.OAuthTokens
		ok     bool
	}{
		{
			name:   "only an access token",
			answer: map[string]any{"access_token": "at", "token_type": "Bearer"},
			want:   domain.OAuthTokens{Access: "at"},
			ok:     true,
		},
		{
			name:   "expires_in as a string, token_type in capitals",
			answer: map[string]any{"access_token": "at", "token_type": "BEARER", "expires_in": "60"},
			want:   domain.OAuthTokens{Access: "at", ExpiresIn: time.Minute},
			ok:     true,
		},
		{name: "no access_token", answer: map[string]any{"token_type": "Bearer", "refresh_token": sentinelRefresh}},
		{name: "another token_type", answer: map[string]any{"access_token": sentinelAccess, "token_type": "DPoP"}},
		{name: "no token_type", answer: map[string]any{"access_token": sentinelAccess}},
		{name: "a bad expires_in", answer: map[string]any{"access_token": sentinelAccess, "token_type": "Bearer", "expires_in": sentinelAccess}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(tokenPath, http.StatusOK, tc.answer)

			got, err := newServers().Refresh(t.Context(), grant(a.URL(), domain.AuthMethodNone))
			if tc.ok {
				if err != nil {
					t.Fatalf("Refresh: %v", err)
				}
				if diff := cmp.Diff(tc.want, got); diff != "" {
					t.Errorf("Refresh (-want +got):\n%s", diff)
				}
				return
			}
			if e := asError[*domain.TokenRequestError](t, err); e.Refused || e.Code != "" {
				t.Errorf("Refused, Code = %v, %q, want false, none", e.Refused, e.Code)
			}
			assertNoSecret(t, err, sentinels...)
		})
	}
}

func TestRefreshFails(t *testing.T) {
	cases := []struct {
		name    string
		status  int
		answer  map[string]any
		closed  bool
		refused bool
		code    string
	}{
		{name: "invalid_grant", status: http.StatusBadRequest, answer: map[string]any{"error": "invalid_grant"}, refused: true, code: "invalid_grant"},
		{name: "invalid_client on 401", status: http.StatusUnauthorized, answer: map[string]any{"error": "invalid_client"}, refused: true, code: "invalid_client"},
		{name: "unauthorized_client", status: http.StatusBadRequest, answer: map[string]any{"error": "unauthorized_client"}, refused: true, code: "unauthorized_client"},
		{name: "invalid_scope", status: http.StatusBadRequest, answer: map[string]any{"error": "invalid_scope"}, refused: true, code: "invalid_scope"},
		{name: "invalid_request", status: http.StatusBadRequest, answer: map[string]any{"error": "invalid_request"}, code: "invalid_request"},
		{name: "invalid_grant on 403", status: http.StatusForbidden, answer: map[string]any{"error": "invalid_grant"}, code: "invalid_grant"},
		{name: "a 400 without an error", status: http.StatusBadRequest, answer: map[string]any{}},
		{name: "a 5xx", status: http.StatusBadGateway, answer: map[string]any{"error": "invalid_grant"}, code: "invalid_grant"},
		{name: "an error code that isn't one", status: http.StatusBadRequest, answer: map[string]any{"error": "bad\"code"}},
		{name: "nothing listening", closed: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			g := grant(a.URL(), domain.AuthMethodPost)
			if tc.closed {
				g.TokenEndpoint = closedURL(t) + tokenPath
			} else {
				a.serveJSON(tokenPath, tc.status, with(tc.answer, map[string]any{"error_description": sentinelRefresh + " " + sentinelSecret}))
			}

			_, err := newServers().Refresh(t.Context(), g)
			got := asError[*domain.TokenRequestError](t, err)
			if got.Refused != tc.refused || got.Code != tc.code {
				t.Errorf("Refused, Code = %v, %q, want %v, %q", got.Refused, got.Code, tc.refused, tc.code)
			}
			assertNoSecret(t, err, sentinels...)
		})
	}
}

func TestRefreshWithoutARefreshToken(t *testing.T) {
	a := newAuthServer(t)
	g := grant(a.URL(), domain.AuthMethodNone)
	g.Refresh = ""

	_, err := newServers().Refresh(t.Context(), g)
	if got := asError[*domain.TokenRequestError](t, err); got.Refused {
		t.Error("Refused = true, want false: core decides no_refresh_token")
	}
	if n := len(a.requests(tokenPath)); n != 0 {
		t.Errorf("sent %d token requests, want none", n)
	}
}

func TestExchangeFails(t *testing.T) {
	a := newAuthServer(t)
	a.serveJSON(tokenPath, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": sentinelCode + " " + sentinelVerifier})

	_, err := newServers().Exchange(t.Context(), consent(a.URL(), domain.AuthMethodBasic), sentinelCode)
	if got := asError[*domain.TokenRequestError](t, err); got.Code != "invalid_grant" {
		t.Errorf("Code = %q, want invalid_grant", got.Code)
	}
	assertNoSecret(t, err, sentinels...)
}

func TestTokenRequestsFollowNoRedirect(t *testing.T) {
	a := newAuthServer(t)
	a.serveRedirect(tokenPath, a.URL()+"/elsewhere")
	a.serveJSON("/elsewhere", http.StatusOK, tokenAnswer)

	_, err := newServers().Exchange(t.Context(), consent(a.URL(), domain.AuthMethodPost), sentinelCode)
	if got := asError[*domain.TokenRequestError](t, err); got.Refused {
		t.Error("Refused = true, want false")
	}
	if n := len(a.requests("/elsewhere")); n != 0 {
		t.Errorf("followed %d redirects, want none", n)
	}
}

func TestTokenRequestsTimeOut(t *testing.T) {
	a := newAuthServer(t)
	a.serveBlocked(tokenPath)
	servers := oauth.NewWithTimeout(oauth.Options{}, 50*time.Millisecond)

	start := time.Now()
	_, exchangeErr := servers.Exchange(t.Context(), consent(a.URL(), domain.AuthMethodNone), sentinelCode)
	_, refreshErr := servers.Refresh(t.Context(), grant(a.URL(), domain.AuthMethodNone))
	for _, err := range []error{exchangeErr, refreshErr} {
		if got := asError[*domain.TokenRequestError](t, err); got.Refused {
			t.Error("Refused = true, want false")
		}
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("error = %v, want it to wrap context.DeadlineExceeded", err)
		}
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("took %v, want the limit to stop it", elapsed)
	}
}

func TestRevokeSendsRefreshThenAccess(t *testing.T) {
	for _, m := range authMethods {
		t.Run(m.method, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(revokePath, http.StatusOK, map[string]any{})

			if err := newServers().Revoke(t.Context(), grant(a.URL(), m.method)); err != nil {
				t.Fatalf("Revoke: %v", err)
			}
			want := []seenRequest{
				{
					Method: http.MethodPost, Path: revokePath, UserAgent: "koopla-hub/test",
					Form: merge(url.Values{"token": {sentinelRefresh}, "token_type_hint": {"refresh_token"}}, m.body),
					User: m.user, Password: m.password,
				},
				{
					Method: http.MethodPost, Path: revokePath, UserAgent: "koopla-hub/test",
					Form: merge(url.Values{"token": {sentinelAccess}, "token_type_hint": {"access_token"}}, m.body),
					User: m.user, Password: m.password,
				},
			}
			if diff := cmp.Diff(want, a.requests(revokePath)); diff != "" {
				t.Errorf("the requests (-want +got):\n%s", diff)
			}
		})
	}
}

func TestRevokeWithoutAnEndpoint(t *testing.T) {
	a := newAuthServer(t)
	g := grant(a.URL(), domain.AuthMethodNone)
	g.RevocationEndpoint = ""

	if err := newServers().Revoke(t.Context(), g); err != nil {
		t.Fatalf("Revoke: %v", err)
	}
	if n := len(a.requests(revokePath)); n != 0 {
		t.Errorf("sent %d revocations, want none", n)
	}
}

func TestRevokeWithoutARefreshToken(t *testing.T) {
	a := newAuthServer(t)
	a.serveJSON(revokePath, http.StatusOK, map[string]any{})
	g := grant(a.URL(), domain.AuthMethodNone)
	g.Refresh = ""

	if err := newServers().Revoke(t.Context(), g); err != nil {
		t.Fatalf("Revoke: %v", err)
	}
	reqs := a.requests(revokePath)
	if len(reqs) != 1 || reqs[0].Form.Get("token_type_hint") != "access_token" {
		t.Errorf("sent %+v, want the access token's revocation alone", reqs)
	}
}

func TestRevokeReturnsTheFirstFailure(t *testing.T) {
	a := newAuthServer(t)
	a.serveJSON(revokePath, http.StatusBadRequest, map[string]any{"error": "unsupported_token_type", "error_description": sentinelRefresh})

	err := newServers().Revoke(t.Context(), grant(a.URL(), domain.AuthMethodBasic))
	if got := asError[*oauth.RevocationError](t, err); got.TokenType != "refresh_token" {
		t.Errorf("TokenType = %q, want refresh_token", got.TokenType)
	}
	if n := len(a.requests(revokePath)); n != 2 {
		t.Errorf("sent %d revocations, want both", n)
	}
	assertNoSecret(t, err, sentinels...)
}

func TestRevokeTimesOut(t *testing.T) {
	a := newAuthServer(t)
	a.serveBlocked(revokePath)
	servers := oauth.NewWithTimeout(oauth.Options{}, 50*time.Millisecond)

	start := time.Now()
	err := servers.Revoke(t.Context(), grant(a.URL(), domain.AuthMethodNone))
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error = %v, want it to wrap context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("took %v, want one limit for both requests", elapsed)
	}
	assertNoSecret(t, err, sentinels...)
}
