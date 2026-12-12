package oauth_test

import (
	"net/http"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

const registerPath = "/register"

func redirectURI(t *testing.T, publicURL string) domain.RedirectURI {
	t.Helper()
	r, err := domain.ParsePublicURL(publicURL)
	if err != nil {
		t.Fatalf("ParsePublicURL(%q): %v", publicURL, err)
	}
	return r
}

func TestRegisterSends(t *testing.T) {
	cases := []struct {
		name      string
		publicURL string
		appType   string
	}{
		{"a loopback redirect URI", "http://127.0.0.1:7400", "native"},
		{"an HTTPS redirect URI", "https://hub.example.com/koopla", "web"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(registerPath, http.StatusCreated, map[string]any{"client_id": "client-1"})
			redirect := redirectURI(t, tc.publicURL)

			got, err := newServers().Register(t.Context(), usable(a.URL(), "", nil),
				domain.ClientMetadata{Name: "Koopla hub (acme)", RedirectURI: redirect})
			if err != nil {
				t.Fatalf("Register: %v", err)
			}
			want := domain.ClientRegistration{
				Issuer:      a.URL(),
				RedirectURI: redirect.String(),
				ClientID:    "client-1",
				AuthMethod:  domain.AuthMethodNone,
			}
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("Register (-want +got):\n%s", diff)
			}
			reqs := a.requests(registerPath)
			if len(reqs) != 1 {
				t.Fatalf("sent %d registrations, want 1", len(reqs))
			}
			wantBody := map[string]any{
				"client_name":                "Koopla hub (acme)",
				"client_uri":                 "https://koopla.dev",
				"redirect_uris":              []any{redirect.String()},
				"grant_types":                []any{"authorization_code", "refresh_token"},
				"response_types":             []any{"code"},
				"token_endpoint_auth_method": "none",
				"application_type":           tc.appType,
			}
			if diff := cmp.Diff(wantBody, reqs[0].JSON); diff != "" {
				t.Errorf("the registration's body (-want +got):\n%s", diff)
			}
		})
	}
}

func TestRegisterKeepsAReturnedSecret(t *testing.T) {
	cases := []struct {
		name   string
		answer map[string]any
		want   string
	}{
		{"with no method", map[string]any{"client_id": "c", "client_secret": "s3cret"}, domain.AuthMethodBasic},
		{"with client_secret_post", map[string]any{"client_id": "c", "client_secret": "s3cret", "token_endpoint_auth_method": "client_secret_post"}, domain.AuthMethodPost},
		{"with client_secret_basic", map[string]any{"client_id": "c", "client_secret": "s3cret", "token_endpoint_auth_method": "client_secret_basic"}, domain.AuthMethodBasic},
		{"with none", map[string]any{"client_id": "c", "client_secret": "s3cret", "token_endpoint_auth_method": "none"}, domain.AuthMethodNone},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			a.serveJSON(registerPath, http.StatusOK, tc.answer)

			got, err := newServers().Register(t.Context(), usable(a.URL(), "", nil),
				domain.ClientMetadata{Name: "Koopla hub", RedirectURI: redirectURI(t, "http://127.0.0.1:7400")})
			if err != nil {
				t.Fatalf("Register: %v", err)
			}
			if got.ClientSecret.Reveal() != "s3cret" || got.AuthMethod != tc.want {
				t.Errorf("ClientSecret, AuthMethod = %q, %q, want s3cret, %q", got.ClientSecret.Reveal(), got.AuthMethod, tc.want)
			}
		})
	}
}

func TestRegisterFails(t *testing.T) {
	const secret = "sentinel-client-secret"
	cases := []struct {
		name   string
		status int
		answer map[string]any
		closed bool
		want   domain.OAuthUnavailableReason
	}{
		{name: "a 400", status: http.StatusBadRequest, answer: map[string]any{"error": "invalid_redirect_uri", "error_description": secret}, want: domain.OAuthRegistrationRefused},
		{name: "a 403", status: http.StatusForbidden, answer: map[string]any{}, want: domain.OAuthRegistrationRefused},
		{name: "no client_id", status: http.StatusCreated, answer: map[string]any{"client_secret": secret}, want: domain.OAuthRegistrationRefused},
		//nolint:gosec // G101: a made-up registration answer, not a credential
		{name: "a method the hub can't use", status: http.StatusCreated, answer: map[string]any{"client_id": "c", "client_secret": secret, "token_endpoint_auth_method": "private_key_jwt"}, want: domain.OAuthRegistrationRefused},
		{name: "a secret method with no secret", status: http.StatusCreated, answer: map[string]any{"client_id": "c", "token_endpoint_auth_method": "client_secret_post"}, want: domain.OAuthRegistrationRefused},
		{name: "a 503", status: http.StatusServiceUnavailable, answer: map[string]any{"error": secret}, want: domain.OAuthUnreachable},
		{name: "nothing listening", closed: true, want: domain.OAuthUnreachable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			as := usable(a.URL(), "", nil)
			if tc.closed {
				as.RegistrationEndpoint = closedURL(t) + registerPath
			} else {
				a.serveJSON(registerPath, tc.status, tc.answer)
			}

			_, err := newServers().Register(t.Context(), as,
				domain.ClientMetadata{Name: "Koopla hub", RedirectURI: redirectURI(t, "http://127.0.0.1:7400")})
			got := asError[*domain.OAuthUnavailableError](t, err)
			if got.Reason != tc.want || got.Issuer != a.URL() {
				t.Errorf("Reason, Issuer = %q, %q, want %q, %q", got.Reason, got.Issuer, tc.want, a.URL())
			}
			assertNoSecret(t, err, secret)
		})
	}
}

func TestRegisterFollowsNoRedirect(t *testing.T) {
	a := newAuthServer(t)
	a.serveRedirect(registerPath, a.URL()+"/elsewhere")
	a.serveJSON("/elsewhere", http.StatusCreated, map[string]any{"client_id": "c"})

	_, err := newServers().Register(t.Context(), usable(a.URL(), "", nil),
		domain.ClientMetadata{Name: "Koopla hub", RedirectURI: redirectURI(t, "http://127.0.0.1:7400")})
	if got := asError[*domain.OAuthUnavailableError](t, err); got.Reason != domain.OAuthRegistrationRefused {
		t.Errorf("Reason = %q, want registration_refused", got.Reason)
	}
	if n := len(a.requests("/elsewhere")); n != 0 {
		t.Errorf("followed %d redirects, want none", n)
	}
}
