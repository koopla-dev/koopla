package domain_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The made-up secrets of a grant. No output may hold one.
const (
	sentinelAccess  = "sentinel-access-1c2d"
	sentinelRefresh = "sentinel-refresh-9e8f"
	sentinelClient  = "sentinel-client-secret-77"
)

var issued = time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)

func TestRefreshAt(t *testing.T) {
	t.Parallel()
	for name, tt := range map[string]struct {
		expiresIn  time.Duration
		hasRefresh bool
		want       time.Time
	}{
		"an hour":               {time.Hour, true, issued.Add(55 * time.Minute)},
		"just over 10 minutes":  {10*time.Minute + time.Second, true, issued.Add(5*time.Minute + time.Second)},
		"10 minutes":            {10 * time.Minute, true, issued.Add(5 * time.Minute)},
		"20 seconds":            {20 * time.Second, true, issued.Add(10 * time.Second)},
		"no expires_in":         {0, true, time.Time{}},
		"no refresh token":      {time.Hour, false, time.Time{}},
		"a negative expires_in": {-time.Second, true, time.Time{}},
		"neither":               {0, false, time.Time{}},
	} {
		if got := domain.RefreshAt(issued, tt.expiresIn, tt.hasRefresh); !got.Equal(tt.want) {
			t.Errorf("%s: RefreshAt = %s, want %s", name, got, tt.want)
		}
	}
}

// testGrant is the grant testConsent's sign-in got.
func testGrant() domain.OAuthGrant {
	c := testConsent()
	c.Client.ClientSecret, c.Client.AuthMethod = sentinelClient, domain.AuthMethodBasic
	return domain.NewOAuthGrant(c, domain.OAuthTokens{Access: sentinelAccess, Refresh: sentinelRefresh, ExpiresIn: time.Hour})
}

//nolint:gosec // G101: a made-up token id, not a credential
var grantLabel = domain.CredentialLabel{Token: "tok_5be27a10c9d3e865", Origin: "https://mailer.acme.internal"}

func TestNewOAuthGrant(t *testing.T) {
	t.Parallel()
	//nolint:gosec // G101: made-up tokens, not credentials
	want := domain.OAuthGrant{
		Access: sentinelAccess, Refresh: sentinelRefresh, Scope: []string{"mail.send", "offline_access"},
		Issuer: "https://auth.acme.internal", TokenEndpoint: "https://auth.acme.internal/token",
		RevocationEndpoint: "https://auth.acme.internal/revoke", ClientID: "client-1", ClientSecret: sentinelClient,
		AuthMethod: domain.AuthMethodBasic, Resource: "https://mailer.acme.internal/mcp",
		RedirectURI: "http://127.0.0.1:7400/api/v1/oauth/callback",
	}
	if diff := cmp.Diff(want, testGrant(), cmp.Comparer(sameSecret)); diff != "" {
		t.Errorf("NewOAuthGrant (-want +got):\n%s", diff)
	}
	narrowed := domain.NewOAuthGrant(testConsent(), domain.OAuthTokens{Access: sentinelAccess, Scope: []string{"mail.send"}})
	if diff := cmp.Diff([]string{"mail.send"}, narrowed.Scope); diff != "" {
		t.Errorf("the token endpoint's scope (-want +got):\n%s", diff)
	}
	reg := want.Registration()
	if reg.ClientID != "client-1" || reg.Issuer != want.Issuer || reg.RedirectURI != want.RedirectURI || reg.ClientSecret != sentinelClient || reg.AuthMethod != domain.AuthMethodBasic {
		t.Errorf("Registration = %+v", reg)
	}
}

func sameSecret(x, y domain.Secret) bool { return x.Reveal() == y.Reveal() }

func TestGrantRefreshed(t *testing.T) {
	t.Parallel()
	g := testGrant()
	rotated := g.Refreshed(domain.OAuthTokens{Access: "a2", Refresh: "r2", Scope: []string{"mail.send"}})
	if rotated.Access != "a2" || rotated.Refresh != "r2" || len(rotated.Scope) != 1 || rotated.TokenEndpoint != g.TokenEndpoint {
		t.Errorf("a rotated refresh = %+v", rotated)
	}
	kept := g.Refreshed(domain.OAuthTokens{Access: "a2"})
	if kept.Access != "a2" || kept.Refresh != sentinelRefresh || len(kept.Scope) != 2 {
		t.Errorf("a kept refresh token = %+v", kept)
	}
}

func TestSealGrantThenOpen(t *testing.T) {
	t.Parallel()
	g := testGrant()
	c := domain.SealGrant(testKey, [domain.NonceBytes]byte{3}, grantLabel, g, issued, time.Hour)
	if c.Kind != domain.CredentialOAuth || c.Token != grantLabel.Token || !c.SetAt.Equal(issued) {
		t.Errorf("sealed = %+v", c)
	}
	wantInfo := &domain.GrantInfo{Issuer: g.Issuer, ExpiresAt: issued.Add(time.Hour), RefreshAt: issued.Add(55 * time.Minute)}
	if diff := cmp.Diff(wantInfo, c.Grant); diff != "" {
		t.Errorf("the grant's columns (-want +got):\n%s", diff)
	}
	for _, s := range []string{sentinelAccess, sentinelRefresh, sentinelClient} {
		if bytes.Contains(c.Sealed, []byte(s)) {
			t.Errorf("the sealed bytes hold %s", s)
		}
	}
	got, err := c.OpenGrant(testKey)
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(g, got, cmp.Comparer(sameSecret)); diff != "" {
		t.Errorf("OpenGrant (-want +got):\n%s", diff)
	}
	presented, err := c.Presented(testKey)
	if err != nil || presented.Reveal() != sentinelAccess {
		t.Errorf("Presented = %q, %v; want the access token", presented.Reveal(), err)
	}

	unknown := domain.SealGrant(testKey, [domain.NonceBytes]byte{4}, grantLabel, domain.OAuthGrant{Access: "a", Issuer: g.Issuer}, issued, 0)
	if unknown.Grant.ExpiresAt != (time.Time{}) || unknown.Grant.RefreshAt != (time.Time{}) {
		t.Errorf("no expires_in and no refresh token gave %+v", unknown.Grant)
	}
}

// TestSealedGrantDocument opens the seal by hand: it is ADR-0034 §8's
// document, with its secrets in it and nothing redacted.
func TestSealedGrantDocument(t *testing.T) {
	t.Parallel()
	c := domain.SealGrant(testKey, [domain.NonceBytes]byte{3}, grantLabel, testGrant(), issued, time.Hour)
	plain, err := c.Open(testKey)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(plain.Reveal()), &doc); err != nil {
		t.Fatal(err)
	}
	//nolint:gosec // G101: made-up tokens, not credentials
	want := map[string]any{
		"v": float64(1), "access": sentinelAccess, "refresh": sentinelRefresh, "scope": "mail.send offline_access",
		"issuer": "https://auth.acme.internal", "tokenEndpoint": "https://auth.acme.internal/token",
		"revocationEndpoint": "https://auth.acme.internal/revoke", "clientId": "client-1", "clientSecret": sentinelClient,
		"authMethod": "client_secret_basic", "resource": "https://mailer.acme.internal/mcp",
		"redirectUri": "http://127.0.0.1:7400/api/v1/oauth/callback",
	}
	if diff := cmp.Diff(want, doc); diff != "" {
		t.Errorf("the sealed document (-want +got):\n%s", diff)
	}
}

// TestChangedGrantDoesNotOpen: an edit to the sealed document, such as a
// token endpoint pointed elsewhere, or to its label, fails to open
// (ADR-0034 §8).
func TestChangedGrantDoesNotOpen(t *testing.T) {
	t.Parallel()
	c := domain.SealGrant(testKey, [domain.NonceBytes]byte{3}, grantLabel, testGrant(), issued, time.Hour)
	plain, err := c.Open(testKey)
	if err != nil {
		t.Fatal(err)
	}
	// AES-GCM's ciphertext lines up with the plaintext, so flipping the
	// byte where the token endpoint's host starts is the edit an attacker
	// without the key could make.
	at := strings.Index(plain.Reveal(), `"tokenEndpoint":"https://auth`) + len(`"tokenEndpoint":"https://`)
	edited := c
	edited.Sealed = append([]byte(nil), c.Sealed...)
	edited.Sealed[domain.NonceBytes+at] ^= 'a' ^ 'e'
	asBearer := c
	asBearer.Kind = domain.CredentialBearer
	moved := c
	moved.Origin = "https://evil.example"
	bearer := domain.SealCredential(testKey, [domain.NonceBytes]byte{5}, domain.CredentialLabel{Token: grantLabel.Token, Kind: domain.CredentialBearer, Origin: grantLabel.Origin}, sentinel, issued)
	notJSON := domain.SealCredential(testKey, [domain.NonceBytes]byte{6}, domain.CredentialLabel{Token: grantLabel.Token, Kind: domain.CredentialOAuth, Origin: grantLabel.Origin}, "not json", issued)
	version2 := domain.SealCredential(testKey, [domain.NonceBytes]byte{7}, domain.CredentialLabel{Token: grantLabel.Token, Kind: domain.CredentialOAuth, Origin: grantLabel.Origin}, `{"v":2}`, issued)
	for name, tt := range map[string]struct {
		c   domain.SealedCredential
		key domain.SealingKey
	}{
		"a changed token endpoint":   {edited, testKey},
		"another key":                {c, otherKey},
		"another origin":             {moved, testKey},
		"labelled bearer":            {asBearer, testKey},
		"a bearer token":             {bearer, testKey},
		"a document that isn't JSON": {notJSON, testKey},
		"another version":            {version2, testKey},
	} {
		if _, err := tt.c.OpenGrant(tt.key); !errors.Is(err, domain.ErrCredentialUnreadable) {
			t.Errorf("%s: OpenGrant = %v, want ErrCredentialUnreadable", name, err)
		}
	}
	if _, err := edited.Presented(testKey); !errors.Is(err, domain.ErrCredentialUnreadable) {
		t.Errorf("Presented of a changed grant = %v", err)
	}
	if got, err := bearer.Presented(testKey); err != nil || got.Reveal() != sentinel {
		t.Errorf("Presented of a bearer = %q, %v", got.Reveal(), err)
	}
}

// TestGrantCredentialState covers the order of ADR-0034 §11: unreadable,
// other_origin, needs_consent, ok.
func TestGrantCredentialState(t *testing.T) {
	t.Parallel()
	here := domain.Transport{Kind: domain.TransportMCP, URL: "https://mailer.acme.internal/mcp"}
	there := domain.Transport{Kind: domain.TransportMCP, URL: "https://mailer.example/mcp"}
	c := domain.SealGrant(testKey, [domain.NonceBytes]byte{3}, grantLabel, testGrant(), issued, time.Hour)
	failing := func(kind domain.RefreshFailureKind) domain.SealedCredential {
		f := c
		info := *c.Grant
		info.Failure = &domain.RefreshFailure{At: issued, Failure: kind, Error: "invalid_grant"}
		f.Grant = &info
		return f
	}
	for _, tt := range []struct {
		name  string
		c     domain.SealedCredential
		keyID string
		to    domain.Transport
		want  domain.ServerCredentialState
	}{
		{"ok", c, testKey.ID(), here, domain.CredentialOK},
		{"retrying", failing(domain.RefreshUnreachable), testKey.ID(), here, domain.CredentialOK},
		{"refused", failing(domain.RefreshRefused), testKey.ID(), here, domain.CredentialNeedsConsent},
		{"no refresh token", failing(domain.RefreshNoToken), testKey.ID(), here, domain.CredentialNeedsConsent},
		{"refused, another origin", failing(domain.RefreshRefused), testKey.ID(), there, domain.CredentialOtherOrigin},
		{"refused, another origin and key", failing(domain.RefreshRefused), otherKey.ID(), there, domain.CredentialUnreadable},
		{"another origin and key", c, otherKey.ID(), there, domain.CredentialUnreadable},
	} {
		if got := tt.c.State(tt.keyID, tt.to); got != tt.want {
			t.Errorf("%s: State = %s, want %s", tt.name, got, tt.want)
		}
	}
	status := failing(domain.RefreshRefused).Status(testKey.ID(), here)
	want := domain.ServerCredentialStatus{
		Kind: domain.CredentialOAuth, Origin: grantLabel.Origin, SetAt: issued, State: domain.CredentialNeedsConsent,
		Grant: &domain.GrantInfo{
			Issuer: "https://auth.acme.internal", ExpiresAt: issued.Add(time.Hour), RefreshAt: issued.Add(55 * time.Minute),
			Failure: &domain.RefreshFailure{At: issued, Failure: domain.RefreshRefused, Error: "invalid_grant"},
		},
	}
	if diff := cmp.Diff(want, status); diff != "" {
		t.Errorf("Status (-want +got):\n%s", diff)
	}
}

func TestRefreshFailureOf(t *testing.T) {
	t.Parallel()
	refused := domain.RefreshFailureOf(&domain.TokenRequestError{Refused: true, Code: "invalid_grant"}, issued)
	if refused != (domain.RefreshFailure{At: issued, Failure: domain.RefreshRefused, Error: "invalid_grant"}) || !refused.NeedsConsent() {
		t.Errorf("refused = %+v", refused)
	}
	unreachable := domain.RefreshFailureOf(&domain.TokenRequestError{Code: "temporarily_unavailable"}, issued)
	if unreachable != (domain.RefreshFailure{At: issued, Failure: domain.RefreshUnreachable}) || unreachable.NeedsConsent() {
		t.Errorf("unreachable = %+v", unreachable)
	}
	if !(domain.RefreshFailure{Failure: domain.RefreshNoToken}).NeedsConsent() {
		t.Error("no refresh token doesn't need consent")
	}
}

func TestParsePairingRequestTakesOAuth(t *testing.T) {
	t.Parallel()
	const server = `"app": "mailer", "url": "https://mailer.acme.internal/mcp"`
	got, err := domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {` + server + `, "oauth": {}}}`))
	if err != nil || got.MCP == nil || got.MCP.OAuth == nil || got.MCP.OAuth.Consent != "" {
		t.Fatalf("oauth {} = %+v, %v", got.MCP, err)
	}
	got, err = domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {` + server + `, "oauth": {"consent": "cs_4f1c09a2e7b3d815"}}}`))
	if err != nil || got.MCP.OAuth == nil || got.MCP.OAuth.Consent != "cs_4f1c09a2e7b3d815" {
		t.Fatalf("oauth {consent} = %+v, %v", got.MCP, err)
	}
	got, err = domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {` + server + `}}`))
	if err != nil || got.MCP.OAuth != nil {
		t.Fatalf("no oauth = %+v, %v", got.MCP, err)
	}
	for name, doc := range map[string]string{
		"bearer and oauth":  `{"code": "KPL-7Q4-M2X", "mcp": {` + server + `, "bearer": "` + sentinel + `", "oauth": {}}}`,
		"a malformed id":    `{"code": "KPL-7Q4-M2X", "mcp": {` + server + `, "oauth": {"consent": "cs_1"}}}`,
		"an unknown member": `{"code": "KPL-7Q4-M2X", "mcp": {` + server + `, "oauth": {"x": 1}}}`,
	} {
		_, err := domain.ParsePairingRequest([]byte(doc))
		var invalid *domain.InvalidPairingRequestError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: err = %v, want an *InvalidPairingRequestError", name, err)
			continue
		}
		if strings.Contains(err.Error(), sentinel) || strings.Contains(fmtProblems(invalid), sentinel) {
			t.Errorf("%s: the error repeats the token", name)
		}
	}
}

func fmtProblems(e *domain.InvalidPairingRequestError) string {
	b, err := json.Marshal(e.Problems)
	if err != nil {
		return ""
	}
	return string(b)
}
