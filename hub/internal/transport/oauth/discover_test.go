package oauth_test

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/oauth"
)

const (
	prmPath    = "/.well-known/oauth-protected-resource/mcp"
	prmRoot    = "/.well-known/oauth-protected-resource"
	rfc8414    = "/.well-known/oauth-authorization-server"
	oidc       = "/.well-known/openid-configuration"
	mcpPath    = "/mcp"
	customMeta = "/meta/mailer"
)

// usable is the AuthorizationServer serverMeta describes, for a resource
// and a scope.
func usable(origin, resource string, scope []string) domain.AuthorizationServer {
	return domain.AuthorizationServer{
		Issuer:                origin,
		AuthorizationEndpoint: origin + "/authorize",
		TokenEndpoint:         origin + "/token",
		RegistrationEndpoint:  origin + "/register",
		RevocationEndpoint:    origin + "/revoke",
		IssParameter:          true,
		AuthMethods:           []string{"none", "client_secret_basic"},
		Resource:              resource,
		Scope:                 scope,
	}
}

func TestDiscoverFromTheChallenge(t *testing.T) {
	a := newAuthServer(t)
	server := a.URL() + mcpPath
	a.serveJSON(customMeta, http.StatusOK, with(resourceMeta(server, a.URL()), map[string]any{"scopes_supported": []string{"ignored"}}))
	a.serveJSON(rfc8414, http.StatusOK, serverMeta(a.URL()))

	got, err := newServers().Discover(t.Context(), server, domain.AuthChallenge{
		ResourceMetadata: a.URL() + customMeta,
		Scope:            []string{"mail.send", "mail.read"},
	})
	if err != nil {
		t.Fatalf("Discover: %v", err)
	}
	want := usable(a.URL(), server, []string{"mail.send", "mail.read", "offline_access"})
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Discover (-want +got):\n%s", diff)
	}
	if n := len(a.requests(prmPath)) + len(a.requests(prmRoot)); n != 0 {
		t.Errorf("fetched %d well-known URLs, want none once the challenge's URL answered", n)
	}
	if ua := a.requests(customMeta)[0].UserAgent; ua != "koopla-hub/test" {
		t.Errorf("User-Agent = %q, want koopla-hub/test", ua)
	}
}

func TestDiscoverFromTheWellKnownURLs(t *testing.T) {
	cases := []struct {
		name string
		// at is where the resource metadata is; atRoot names the origin as
		// the resource.
		at     string
		atRoot bool
		// asAt is where the authorization server's metadata is.
		asAt      string
		challenge domain.AuthChallenge
	}{
		{name: "the path's URL", at: prmPath, asAt: rfc8414},
		{name: "the root's URL", at: prmRoot, atRoot: true, asAt: rfc8414},
		{name: "OpenID Connect discovery", at: prmPath, asAt: oidc},
		{name: "a challenge without resource_metadata", at: prmPath, asAt: rfc8414, challenge: domain.AuthChallenge{Scope: []string{"mail.read"}}},
		{name: "a challenge whose URL answers 404", at: prmPath, asAt: rfc8414, challenge: domain.AuthChallenge{ResourceMetadata: "/nowhere"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			server := a.URL() + mcpPath
			resource := server
			if tc.atRoot {
				resource = a.URL()
			}
			a.serveJSON(tc.at, http.StatusOK, with(resourceMeta(resource, a.URL()), map[string]any{"scopes_supported": []string{"mail.send"}}))
			a.serveJSON(tc.asAt, http.StatusOK, serverMeta(a.URL()))
			challenge := tc.challenge
			if challenge.ResourceMetadata != "" {
				challenge.ResourceMetadata = a.URL() + challenge.ResourceMetadata
			}

			got, err := newServers().Discover(t.Context(), server, challenge)
			if err != nil {
				t.Fatalf("Discover: %v", err)
			}
			scope := []string{"mail.send", "offline_access"}
			if len(challenge.Scope) > 0 {
				scope = []string{"mail.read", "offline_access"}
			}
			if diff := cmp.Diff(usable(a.URL(), resource, scope), got); diff != "" {
				t.Errorf("Discover (-want +got):\n%s", diff)
			}
		})
	}
}

func TestDiscoverScopes(t *testing.T) {
	cases := []struct {
		name      string
		challenge []string
		resource  []string
		server    []string
		want      []string
	}{
		{name: "the challenge's", challenge: []string{"a"}, resource: []string{"b"}, server: []string{"a"}, want: []string{"a"}},
		{name: "the resource's", resource: []string{"b", "c"}, want: []string{"b", "c"}},
		{name: "none", want: nil},
		{name: "only offline_access", server: []string{"offline_access"}, want: []string{"offline_access"}},
		{name: "offline_access once", challenge: []string{"offline_access", "a"}, server: []string{"offline_access"}, want: []string{"offline_access", "a"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			server := a.URL() + mcpPath
			prm := resourceMeta(server, a.URL())
			if tc.resource != nil {
				prm["scopes_supported"] = tc.resource
			}
			meta := with(serverMeta(a.URL()), map[string]any{"scopes_supported": nil})
			if tc.server != nil {
				meta["scopes_supported"] = tc.server
			}
			a.serveJSON(prmPath, http.StatusOK, prm)
			a.serveJSON(rfc8414, http.StatusOK, meta)

			got, err := newServers().Discover(t.Context(), server, domain.AuthChallenge{Scope: tc.challenge})
			if err != nil {
				t.Fatalf("Discover: %v", err)
			}
			if diff := cmp.Diff(tc.want, got.Scope); diff != "" {
				t.Errorf("Scope (-want +got):\n%s", diff)
			}
		})
	}
}

func TestDiscoverFails(t *testing.T) {
	cases := []struct {
		name string
		// setup serves what the case needs on a and returns the MCP server's
		// URL.
		setup      func(a *authServer) string
		want       domain.OAuthUnavailableReason
		wantIssuer bool
		// detail is a part of Detail, for metadata_invalid.
		detail string
	}{
		{
			name: "no metadata anywhere",
			setup: func(a *authServer) string {
				return a.URL() + mcpPath
			},
			want: domain.OAuthNoMetadata,
		},
		{
			name: "a resource that doesn't match",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta("http://127.0.0.1:1/other", a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, serverMeta(a.URL()))
				return a.URL() + mcpPath
			},
			want:   domain.OAuthMetadataInvalid,
			detail: "names another resource",
		},
		{
			name: "the root's metadata naming the path as its resource",
			setup: func(a *authServer) string {
				a.serveJSON(prmRoot, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, serverMeta(a.URL()))
				return a.URL() + mcpPath
			},
			want: domain.OAuthMetadataInvalid,
		},
		{
			name: "no authorization_servers",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath))
				a.serveJSON(prmRoot, http.StatusOK, resourceMeta(a.URL(), a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, serverMeta(a.URL()))
				return a.URL() + mcpPath
			},
			want: domain.OAuthNoMetadata,
		},
		{
			name: "no authorization server metadata",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthNoMetadata,
			wantIssuer: true,
		},
		{
			name: "an issuer that doesn't match",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"issuer": "https://auth.example.com"}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthMetadataInvalid,
			wantIssuer: true,
			detail:     "names another issuer",
		},
		{
			name: "no S256",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"code_challenge_methods_supported": []string{"plain"}}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthNoPKCE,
			wantIssuer: true,
		},
		{
			name: "no code_challenge_methods_supported",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"code_challenge_methods_supported": nil}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthNoPKCE,
			wantIssuer: true,
		},
		{
			name: "no registration endpoint",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"registration_endpoint": nil}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthNoRegistration,
			wantIssuer: true,
		},
		{
			name: "an http:// revocation endpoint on another host",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"revocation_endpoint": "http://auth.example.com/revoke"}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthMetadataInvalid,
			wantIssuer: true,
			detail:     "revocation_endpoint must be https://, or http:// on loopback",
		},
		{
			name: "an http:// token endpoint on another host",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				//nolint:gosec // G101: a made-up endpoint URL, not a credential
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"token_endpoint": "http://auth.example.com/token"}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthMetadataInvalid,
			wantIssuer: true,
		},
		{
			name: "no token endpoint",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusOK, with(serverMeta(a.URL()), map[string]any{"token_endpoint": nil}))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthMetadataInvalid,
			wantIssuer: true,
			detail:     "has no token_endpoint",
		},
		{
			name: "an http:// MCP server on another host",
			setup: func(*authServer) string {
				return "http://mcp.example.com/mcp"
			},
			want:   domain.OAuthMetadataInvalid,
			detail: "MCP server's URL",
		},
		{
			name: "resource metadata answering 5xx",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusBadGateway, map[string]any{})
				return a.URL() + mcpPath
			},
			want: domain.OAuthUnreachable,
		},
		{
			name: "authorization server metadata answering 5xx",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, a.URL()))
				a.serveJSON(rfc8414, http.StatusServiceUnavailable, map[string]any{})
				return a.URL() + mcpPath
			},
			want:       domain.OAuthUnreachable,
			wantIssuer: true,
		},
		{
			name: "an MCP server nothing listens at",
			setup: func(*authServer) string {
				return closedURL(t) + mcpPath
			},
			want: domain.OAuthUnreachable,
		},
		{
			name: "an authorization server nothing listens at",
			setup: func(a *authServer) string {
				a.serveJSON(prmPath, http.StatusOK, resourceMeta(a.URL()+mcpPath, closedURL(t)))
				return a.URL() + mcpPath
			},
			want:       domain.OAuthUnreachable,
			wantIssuer: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a := newAuthServer(t)
			server := tc.setup(a)

			_, err := newServers().Discover(t.Context(), server, domain.AuthChallenge{})
			got := asError[*domain.OAuthUnavailableError](t, err)
			if got.Reason != tc.want {
				t.Errorf("Reason = %q, want %q (%v)", got.Reason, tc.want, got.Err)
			}
			if (got.Issuer != "") != tc.wantIssuer {
				t.Errorf("Issuer = %q, want one: %v", got.Issuer, tc.wantIssuer)
			}
			if !strings.Contains(got.Detail, tc.detail) || (tc.want == domain.OAuthMetadataInvalid) != (got.Detail != "") {
				t.Errorf("Detail = %q, want one holding %q only for metadata_invalid", got.Detail, tc.detail)
			}
		})
	}
}

// A redirect is the answer, never followed: the metadata it points at is
// never fetched.
func TestDiscoverFollowsNoRedirect(t *testing.T) {
	a := newAuthServer(t)
	server := a.URL() + mcpPath
	a.serveRedirect(prmPath, a.URL()+"/elsewhere")
	a.serveRedirect(prmRoot, a.URL()+"/elsewhere")
	a.serveJSON("/elsewhere", http.StatusOK, resourceMeta(server, a.URL()))
	a.serveJSON(rfc8414, http.StatusOK, serverMeta(a.URL()))

	_, err := newServers().Discover(t.Context(), server, domain.AuthChallenge{})
	if got := asError[*domain.OAuthUnavailableError](t, err); got.Reason != domain.OAuthNoMetadata {
		t.Errorf("Reason = %q, want no_metadata", got.Reason)
	}
	if n := len(a.requests("/elsewhere")); n != 0 {
		t.Errorf("followed %d redirects, want none", n)
	}
}

func TestDiscoverTimesOut(t *testing.T) {
	a := newAuthServer(t)
	a.serveBlocked(prmPath)
	servers := oauth.NewWithTimeout(oauth.Options{}, 50*time.Millisecond)

	start := time.Now()
	_, err := servers.Discover(t.Context(), a.URL()+mcpPath, domain.AuthChallenge{})
	if got := asError[*domain.OAuthUnavailableError](t, err); got.Reason != domain.OAuthUnreachable {
		t.Errorf("Reason = %q, want unreachable", got.Reason)
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("error = %v, want it to wrap context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("took %v, want the limit to stop it", elapsed)
	}
	if oauth.Timeout != 10*time.Second {
		t.Errorf("Timeout = %v, want 10s (ADR-0034 §4)", oauth.Timeout)
	}
}
