package domain_test

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// rfc7636Octets are RFC 7636 Appendix B's 32 random octets.
var rfc7636Octets = [domain.OAuthSecretBytes]byte{
	116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186,
	22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
}

// TestPKCEMatchesRFC7636 checks the verifier and S256 challenge of RFC 7636
// Appendix B.
func TestPKCEMatchesRFC7636(t *testing.T) {
	t.Parallel()
	verifier := domain.NewOAuthSecret(rfc7636Octets)
	if got := verifier.Reveal(); got != "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk" {
		t.Errorf("verifier = %q", got)
	}
	if got := domain.PKCEChallenge(verifier); got != "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" {
		t.Errorf("challenge = %q", got)
	}
}

func TestOAuthSecretAndConsentID(t *testing.T) {
	t.Parallel()
	var zeros, ones [domain.OAuthSecretBytes]byte
	for i := range ones {
		ones[i] = 0xff
	}
	for _, s := range []domain.Secret{domain.NewOAuthSecret(zeros), domain.NewOAuthSecret(ones)} {
		if n := len(s.Reveal()); n != 43 {
			t.Errorf("a state or verifier is %d characters, want 43", n)
		}
		if strings.ContainsAny(s.Reveal(), "+/=") {
			t.Errorf("%q isn't base64url without padding", s.Reveal())
		}
	}
	if got := domain.NewConsentID([domain.IDBytes]byte{0x4f, 0x1c, 0x09, 0xa2, 0xe7, 0xb3, 0xd8, 0x15}); got != "cs_4f1c09a2e7b3d815" {
		t.Errorf("NewConsentID = %q", got)
	}
}

func TestConsentExpiry(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	for name, tt := range map[string]struct{ code, want time.Time }{
		"no code":                     {time.Time{}, start.Add(10 * time.Minute)},
		"a code that expires later":   {start.Add(time.Hour), start.Add(10 * time.Minute)},
		"a code that expires first":   {start.Add(3 * time.Minute), start.Add(3 * time.Minute)},
		"a code that expires with it": {start.Add(10 * time.Minute), start.Add(10 * time.Minute)},
	} {
		if got := domain.ConsentExpiry(start, tt.code); !got.Equal(tt.want) {
			t.Errorf("%s: ConsentExpiry = %s, want %s", name, got, tt.want)
		}
	}
}

// testConsent is a pending sign-in for mailer at its authorization server.
func testConsent() domain.Consent {
	//nolint:gosec // G101: made-up endpoints, not credentials
	server := domain.AuthorizationServer{
		Issuer:                "https://auth.acme.internal",
		AuthorizationEndpoint: "https://auth.acme.internal/authorize?tenant=acme",
		TokenEndpoint:         "https://auth.acme.internal/token",
		RevocationEndpoint:    "https://auth.acme.internal/revoke",
		Resource:              "https://mailer.acme.internal/mcp",
		Scope:                 []string{"mail.send", "offline_access"},
	}
	client := domain.ClientRegistration{
		Issuer: server.Issuer, RedirectURI: "http://127.0.0.1:7400/api/v1/oauth/callback", ClientID: "client-1", AuthMethod: domain.AuthMethodNone,
	}
	target := domain.ConsentTarget{CodeHash: domain.HashSecret("7Q4M2X"), App: "mailer", URL: "https://mailer.acme.internal/mcp"}
	return domain.NewConsent("cs_4f1c09a2e7b3d815", target, server, client,
		domain.NewOAuthSecret([domain.OAuthSecretBytes]byte{1}), domain.NewOAuthSecret(rfc7636Octets), time.Unix(600, 0))
}

func TestConsentAuthorizationURL(t *testing.T) {
	t.Parallel()
	c := testConsent()
	if c.Outcome.State != domain.ConsentPending || !c.Pending(time.Unix(599, 0)) || c.Pending(time.Unix(600, 0)) {
		t.Errorf("a new consent's outcome = %+v", c.Outcome)
	}
	u, err := url.Parse(c.AuthorizationURL())
	if err != nil {
		t.Fatal(err)
	}
	if u.Scheme != "https" || u.Host != "auth.acme.internal" || u.Path != "/authorize" {
		t.Errorf("the URL = %s", u)
	}
	want := url.Values{
		"tenant":                {"acme"},
		"response_type":         {"code"},
		"client_id":             {"client-1"},
		"redirect_uri":          {"http://127.0.0.1:7400/api/v1/oauth/callback"},
		"scope":                 {"mail.send offline_access"},
		"state":                 {c.State.Reveal()},
		"code_challenge":        {"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"},
		"code_challenge_method": {"S256"},
		"resource":              {"https://mailer.acme.internal/mcp"},
	}
	if diff := cmp.Diff(want, u.Query()); diff != "" {
		t.Errorf("the query (-want +got):\n%s", diff)
	}
	if strings.Contains(c.AuthorizationURL(), c.Verifier.Reveal()) {
		t.Error("the URL holds the verifier")
	}
	c.Scope, c.Resource = nil, ""
	q, err := url.Parse(c.AuthorizationURL())
	if err != nil {
		t.Fatal(err)
	}
	if q.Query().Has("scope") || q.Query().Has("resource") {
		t.Errorf("no scope and resource gave %s", q.RawQuery)
	}
	// Every byte a value may hold reads back as it was.
	c.Server.AuthorizationEndpoint, c.Scope = "https://auth.acme.internal/authorize", []string{"a+b&c=d%e/é~_.-"}
	odd, err := url.Parse(c.AuthorizationURL())
	if err != nil {
		t.Fatal(err)
	}
	if got := odd.Query().Get("scope"); got != c.Scope[0] || !strings.HasPrefix(odd.RawQuery, "response_type=code&") {
		t.Errorf("the scope reads back as %q from %s", got, odd.RawQuery)
	}
}

// TestConsentAnswer covers ADR-0034 §5 step 2.
func TestConsentAnswer(t *testing.T) {
	t.Parallel()
	c := testConsent()
	withIss := c
	withIss.Server.IssParameter = true
	const code = domain.Secret("sentinel-code")
	for _, tt := range []struct {
		name    string
		consent domain.Consent
		answer  domain.CallbackAnswer
		want    domain.ConsentOutcome
	}{
		{"denied", c, domain.CallbackAnswer{Error: "access_denied"}, domain.ConsentFailure(domain.ConsentDenied, "")},
		{"another error", c, domain.CallbackAnswer{Error: "server_error"}, domain.ConsentFailure(domain.ConsentRefused, "server_error")},
		{"an error with a code too", c, domain.CallbackAnswer{Error: "invalid_scope", Code: code}, domain.ConsentFailure(domain.ConsentRefused, "invalid_scope")},
		{"an error too long to keep", c, domain.CallbackAnswer{Error: strings.Repeat("e", 65)}, domain.ConsentFailure(domain.ConsentRefused, "")},
		{"an error with a quote", c, domain.CallbackAnswer{Error: `bad"`}, domain.ConsentFailure(domain.ConsentRefused, "")},
		{"another iss", c, domain.CallbackAnswer{Code: code, Issuer: "https://evil.example", HasIssuer: true}, domain.ConsentFailure(domain.ConsentRefused, "")},
		{"an empty iss", c, domain.CallbackAnswer{Code: code, HasIssuer: true}, domain.ConsentFailure(domain.ConsentRefused, "")},
		{"no iss when the server sends it", withIss, domain.CallbackAnswer{Code: code}, domain.ConsentFailure(domain.ConsentRefused, "")},
		{"no code", c, domain.CallbackAnswer{}, domain.ConsentFailure(domain.ConsentRefused, "")},
	} {
		got, failure, ok := tt.consent.Answer(tt.answer)
		if ok || got != "" {
			t.Errorf("%s: Answer = %q, ok", tt.name, got.Reveal())
		}
		if diff := cmp.Diff(tt.want, failure); diff != "" {
			t.Errorf("%s: the failure (-want +got):\n%s", tt.name, diff)
		}
	}
	for name, tt := range map[string]struct {
		consent domain.Consent
		answer  domain.CallbackAnswer
	}{
		"a code":                           {c, domain.CallbackAnswer{Code: code}},
		"a code with its iss":              {c, domain.CallbackAnswer{Code: code, Issuer: c.Server.Issuer, HasIssuer: true}},
		"a code with the iss it must send": {withIss, domain.CallbackAnswer{Code: code, Issuer: c.Server.Issuer, HasIssuer: true}},
	} {
		got, _, ok := tt.consent.Answer(tt.answer)
		if !ok || got != code {
			t.Errorf("%s: Answer = %q, %v; want the code", name, got.Reveal(), ok)
		}
	}
	if got := domain.ConsentFailure(domain.ConsentDenied, "kept?"); got.Error != "" {
		t.Errorf("a denied consent kept the error code %q", got.Error)
	}
}

func TestConsentTargetForPairing(t *testing.T) {
	t.Parallel()
	target := testConsent().For
	hash := domain.HashSecret("7Q4M2X")
	if !target.ForPairing(hash, "mailer", "https://mailer.acme.internal/mcp") {
		t.Error("the same code, app and url don't match")
	}
	for name, tt := range map[string]struct {
		hash string
		app  domain.AppID
		url  string
	}{
		"another code": {domain.HashSecret("AAAAAA"), "mailer", "https://mailer.acme.internal/mcp"},
		"another app":  {hash, "billing", "https://mailer.acme.internal/mcp"},
		"another url":  {hash, "mailer", "https://mailer.example/mcp"},
	} {
		if target.ForPairing(tt.hash, tt.app, tt.url) {
			t.Errorf("%s matches", name)
		}
	}
	settings := domain.ConsentTarget{App: "mailer", URL: "https://mailer.acme.internal/mcp", Token: "tok_0000000000000001"}
	if settings.ForPairing("", "mailer", "https://mailer.acme.internal/mcp") {
		t.Error("a sign-in from Settings matches a pairing")
	}
}
