package domain_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestClientName(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct{ name, want string }{
		{"hub.local", "Koopla hub (hub.local)"},
		{"acme-prod", "Koopla hub (acme-prod)"},
		{"koopla-hub", "Koopla hub"},
		{"", "Koopla hub"},
		{" \t\n", "Koopla hub"},
		{"  acme   prod\n", "Koopla hub (acme prod)"},
		{"ac\x00me\x1b[31m\u0085", "Koopla hub (ac me [31m)"},
		{strings.Repeat("a", 64), "Koopla hub (" + strings.Repeat("a", 64) + ")"},
		{strings.Repeat("a", 65), "Koopla hub (" + strings.Repeat("a", 63) + "…)"},
		{strings.Repeat("é", 70), "Koopla hub (" + strings.Repeat("é", 63) + "…)"},
		{strings.Repeat("a", 62) + " bc", "Koopla hub (" + strings.Repeat("a", 62) + "…)"},
	} {
		if got := domain.ClientName(tt.name); got != tt.want {
			t.Errorf("ClientName(%q) = %q, want %q", tt.name, got, tt.want)
		}
	}
}

// TestParsePublicURL covers each rule of ADR-0034 §3.
func TestParsePublicURL(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct{ url, want string }{
		{"https://hub.example.com", "https://hub.example.com/api/v1/oauth/callback"},
		{"https://hub.example.com/", "https://hub.example.com/api/v1/oauth/callback"},
		{"https://hub.example.com/koopla/", "https://hub.example.com/koopla/api/v1/oauth/callback"},
		{"https://hub.example.com/koopla", "https://hub.example.com/koopla/api/v1/oauth/callback"},
		{"HTTPS://Hub.Example.com:8443", "https://hub.example.com:8443/api/v1/oauth/callback"},
		{"http://127.0.0.1:7400", "http://127.0.0.1:7400/api/v1/oauth/callback"},
		{"http://127.1.2.3:7400", "http://127.1.2.3:7400/api/v1/oauth/callback"},
		{"http://[::1]:7400", "http://[::1]:7400/api/v1/oauth/callback"},
		{"http://localhost:7400", "http://localhost:7400/api/v1/oauth/callback"},
	} {
		got, err := domain.ParsePublicURL(tt.url)
		if err != nil || got.String() != tt.want {
			t.Errorf("ParsePublicURL(%q) = %q, %v; want %q", tt.url, got, err, tt.want)
		}
	}
	for _, bad := range []string{
		"", "hub.example.com", "/koopla", "https://", "ftp://hub.example.com",
		"http://hub.example.com", "http://10.0.0.1:7400", "http://0.0.0.0:7400",
		"https://user:pass@hub.example.com", "https://hub.example.com/?x=1", "https://hub.example.com/?",
		"https://hub.example.com/#top", "https://hub.example.com#", "mailto:ops@example.com",
		"https://hub example.com", "https://hub.example.com:port", "https://[::1", "http://[::1]x:7400",
	} {
		_, err := domain.ParsePublicURL(bad)
		var invalid *domain.InvalidPublicURLError
		if !errors.As(err, &invalid) || invalid.URL != bad || invalid.Reason == "" {
			t.Errorf("ParsePublicURL(%q) = %v, want an *InvalidPublicURLError", bad, err)
		}
	}
}

func TestDefaultPublicURL(t *testing.T) {
	t.Parallel()
	for listen, want := range map[string]string{
		"127.0.0.1:7400": "http://127.0.0.1:7400",
		"0.0.0.0:7400":   "http://127.0.0.1:7400",
		":7400":          "http://127.0.0.1:7400",
		"[::1]:7401":     "http://[::1]:7401",
		"[::]:7400":      "http://127.0.0.1:7400",
		"localhost:0":    "http://127.0.0.1:0",
	} {
		got, err := domain.DefaultPublicURL(listen)
		if err != nil || got != want {
			t.Errorf("DefaultPublicURL(%q) = %q, %v; want %q", listen, got, err, want)
		}
		if _, err := domain.ParsePublicURL(got); err != nil {
			t.Errorf("DefaultPublicURL(%q) = %q, which ParsePublicURL refuses: %v", listen, got, err)
		}
	}
	if _, err := domain.DefaultPublicURL("7400"); err == nil {
		t.Error("DefaultPublicURL without a port succeeded")
	}
}

func TestRedirectURILoopback(t *testing.T) {
	t.Parallel()
	for url, want := range map[string]bool{
		"http://127.0.0.1:7400":      true,
		"http://[::1]:7400":          true,
		"http://localhost:7400":      true,
		"https://127.0.0.1:7400":     false,
		"https://hub.example.com/hu": false,
	} {
		r, err := domain.ParsePublicURL(url)
		if err != nil {
			t.Fatal(err)
		}
		if got := r.Loopback(); got != want {
			t.Errorf("%s: Loopback = %v, want %v", url, got, want)
		}
	}
}

// TestLoopbackHost: localhost, 127.0.0.0/8 and ::1 in each spelling are
// loopback; anything else isn't.
func TestLoopbackHost(t *testing.T) {
	t.Parallel()
	for host, want := range map[string]bool{
		"localhost": true, "LocalHost": true, "127.0.0.1": true, "127.255.0.9": true,
		"::1": true, "[::1]": true, "0:0:0:0:0:0:0:1": true, "0000::0001": true, "::0:1": true,
		"": false, "128.0.0.1": false, "127.0.0": false, "127.0.0.256": false, "127.0.0.01": false,
		"127.0.0.1.": false, "localhost.example": false, "::": false, "::2": false, "1::": false,
		"1::1": false, "[::1": false, "::1::": false, "0:0:0:0:0:0:0:0:1": false, "::00001": false,
		"0.0.0.0": false, "10.0.0.1": false, "hub.example.com": false,
	} {
		if got := domain.LoopbackHost(host); got != want {
			t.Errorf("LoopbackHost(%q) = %v, want %v", host, got, want)
		}
	}
}

func TestClientRegistrationFits(t *testing.T) {
	t.Parallel()
	redirect, err := domain.ParsePublicURL("http://127.0.0.1:7400")
	if err != nil {
		t.Fatal(err)
	}
	moved, err := domain.ParsePublicURL("https://hub.example.com")
	if err != nil {
		t.Fatal(err)
	}
	as := domain.AuthorizationServer{Issuer: "https://auth.acme.internal"}
	reg := domain.ClientRegistration{Issuer: as.Issuer, RedirectURI: redirect.String(), ClientID: "client-1"}
	if !reg.Fits(as, redirect) {
		t.Error("the same issuer and redirect URI don't fit")
	}
	if reg.Fits(as, moved) {
		t.Error("another redirect URI fits")
	}
	if reg.Fits(domain.AuthorizationServer{Issuer: "https://auth.example"}, redirect) {
		t.Error("another issuer fits")
	}
	if (domain.ClientRegistration{}).Fits(domain.AuthorizationServer{}, domain.RedirectURI{}) {
		t.Error("no registration fits")
	}
}

func TestCleanOAuthError(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"invalid_grant":           "invalid_grant",
		"temporarily_unavailable": "temporarily_unavailable",
		"with space !#[]~":        "with space !#[]~",
		strings.Repeat("e", 64):   strings.Repeat("e", 64),
		strings.Repeat("e", 65):   "",
		"":                        "",
		`a"b`:                     "",
		`a\b`:                     "",
		"a\nb":                    "",
		"é":                       "",
	} {
		if got := domain.CleanOAuthError(in); got != want {
			t.Errorf("CleanOAuthError(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestOAuthErrorsHoldNoSecret(t *testing.T) {
	t.Parallel()
	cause := errors.New("dial tcp: refused")
	for _, err := range []error{
		&domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata, Err: cause},
		&domain.OAuthUnavailableError{Reason: domain.OAuthMetadataInvalid, Detail: "resource doesn't match"},
		&domain.OAuthUnavailableError{Reason: domain.OAuthNoPKCE},
		&domain.OAuthUnavailableError{Reason: domain.OAuthNoRegistration},
		&domain.OAuthUnavailableError{Reason: domain.OAuthRegistrationRefused},
		&domain.OAuthUnavailableError{Reason: domain.OAuthUnreachable, Err: cause},
		&domain.TokenRequestError{Refused: true, Code: "invalid_grant"},
		&domain.TokenRequestError{Err: cause},
		&domain.ConsentFailedError{Reason: domain.ConsentRefused, Code: "server_error"},
		&domain.ConsentFailedError{Reason: domain.ConsentExpired},
		&domain.ConsentNotFoundError{ID: "cs_0000000000000001"},
	} {
		if msg := err.Error(); msg == "" || strings.Contains(msg, "refused:") {
			t.Errorf("%T: Error() = %q", err, msg)
		}
	}
	if !errors.Is(&domain.OAuthUnavailableError{Reason: domain.OAuthUnreachable, Err: cause}, cause) {
		t.Error("OAuthUnavailableError doesn't unwrap")
	}
	if !errors.Is(&domain.TokenRequestError{Err: cause}, cause) {
		t.Error("TokenRequestError doesn't unwrap")
	}
}
