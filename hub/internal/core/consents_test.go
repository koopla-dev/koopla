package core_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestPairWithOAuth: oauth {} on a server that answers 401 starts a
// sign-in without spending the code, and starting again returns it; the
// pairing waits while it is pending; the callback pairs, seals the grant on
// the new token and writes the pairing's entries with the issuer; every
// wait after answers the same pairing (ADR-0034 §5, §6). No secret reaches
// an output.
func TestPairWithOAuth(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.servers.needBearer("mailer", accessOne)
	code := h.code(t)
	before := h.auditHead(t)
	sub := h.feed.Subscribe(t.Context())

	c := h.startPairing(t, code)
	if again := h.startPairing(t, code); again.ID != c.ID {
		t.Errorf("starting again = %s, want the pending %s", again.ID, c.ID)
	}
	if c.For.App != "mailer" || c.For.Token != "" || c.Server.Issuer != issuer || c.Outcome.State != domain.ConsentPending ||
		!c.ExpiresAt.Equal(h.clock.Now().Add(domain.ConsentLifetime)) || c.Client.RedirectURI != publicURL+domain.CallbackPath {
		t.Errorf("the sign-in = %+v", c)
	}
	q := query(t, c)
	if q.Get("client_id") != "client-1" || q.Get("redirect_uri") != publicURL+domain.CallbackPath ||
		q.Get("state") != c.State.Reveal() || q.Get("code_challenge") != domain.PKCEChallenge(c.Verifier) ||
		q.Get("resource") != mailerURL || q.Get("scope") != "mail.send offline_access" {
		t.Errorf("the authorization URL's query = %v", q)
	}
	out, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID))
	if err != nil || out.Pending == nil || out.Pending.ID != c.ID {
		t.Fatalf("waiting = %+v, %v; want pending", out, err)
	}
	if registered, _, _, _ := h.auth.counts(); registered != 1 {
		t.Errorf("registered %d times, want once", registered)
	}
	if got := h.auditHead(t); got != before {
		t.Errorf("the log has %d entries after starting, want %d", got, before)
	}

	result := h.callback(t, c)
	if result.App != "mailer" || result.Outcome.State != domain.ConsentDone {
		t.Errorf("Callback = %+v, want mailer done", result)
	}
	var paired core.Paired
	for range 2 {
		out, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID))
		if err != nil || out.Pending != nil {
			t.Fatalf("waiting after the callback = %+v, %v; want paired", out, err)
		}
		if paired.Token.ID != "" && out.Paired.Token.ID != paired.Token.ID {
			t.Errorf("a repeat answers %s, want %s", out.Paired.Token.ID, paired.Token.ID)
		}
		paired = out.Paired
	}
	cred := paired.Token.Credential
	if cred == nil || cred.Kind != domain.CredentialOAuth || cred.State != domain.CredentialOK || cred.Grant == nil ||
		cred.Grant.Issuer != issuer || !cred.Grant.ExpiresAt.Equal(h.clock.Now().Add(time.Hour)) {
		t.Errorf("the pairing's credential = %+v", cred)
	}
	_, g := h.grant(t, paired.Token.ID)
	if g.Access.Reveal() != accessOne || g.Refresh.Reveal() != refreshOne || g.ClientID != "client-1" ||
		g.ClientSecret.Reveal() != clientSecret || g.TokenEndpoint != authServer.TokenEndpoint {
		t.Errorf("the grant = %+v", g)
	}
	log := h.auditLog(t, before)
	if len(log) != 3 || !strings.HasPrefix(log[0], "contract.published app [mailer]") || !strings.HasPrefix(log[1], "app.paired app [mailer]") ||
		log[2] != `token.credential_set app [mailer] {"token":"`+string(paired.Token.ID)+`","prefix":"`+paired.Token.Prefix+
			`","kind":"oauth","origin":"https://mailer.example","issuer":"`+issuer+`"}` {
		t.Errorf("audit = %q", log)
	}
	if topics := topicNames(sub.Take()); !strings.Contains(strings.Join(topics, " "), "consents") {
		t.Errorf("topics = %q, want consents among them", topics)
	}
	if _, err := h.consents.Pair(t.Context(), code, mailerPairing("")); !errors.Is(err, domain.ErrPairingCodeUsed) {
		t.Errorf("a new sign-in on the spent code = %v, want pairing_code_used", err)
	}
	h.noSentinels(t, fmt.Sprintf("%+v %+v", c, paired))
}

// TestPairWithOAuthNeedsNone: oauth {} on a server that answers the list
// without a credential pairs at once, with no sign-in (ADR-0034 §6).
func TestPairWithOAuthNeedsNone(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)

	out, err := h.consents.Pair(t.Context(), h.code(t), mailerPairing(""))
	if err != nil || out.Pending != nil || out.Paired.Token.ID == "" || out.Paired.Token.Credential != nil {
		t.Fatalf("Pair = %+v, %v; want paired with no credential", out, err)
	}
	if registered, _, _, _ := h.auth.counts(); registered != 0 || len(h.auth.challenges) != 0 {
		t.Errorf("registered %d times and discovered %d, want neither", registered, len(h.auth.challenges))
	}
}

// TestPairWithoutOAuthNamesTheAuthorizationServer: a pairing with neither
// bearer nor oauth on a server that answers 401 fails as before, and names
// the authorization server discovery found from the challenge; none when
// discovery fails (ADR-0034 §6).
func TestPairWithoutOAuthNamesTheAuthorizationServer(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.servers.needBearer("mailer", accessOne)
	code := h.code(t)

	_, err := h.consents.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL})
	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNeedsAuthorization || unreachable.AuthorizationServer != issuer {
		t.Fatalf("Pair = %v, want authorization naming %s", err, issuer)
	}
	h.auth.set(func(f *fakeAuth) {
		f.discover = func(string) (domain.AuthorizationServer, error) {
			return domain.AuthorizationServer{}, &domain.OAuthUnavailableError{Reason: domain.OAuthNoPKCE, Issuer: issuer}
		}
	})
	_, err = h.consents.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL})
	if !errors.As(err, &unreachable) || unreachable.AuthorizationServer != "" {
		t.Errorf("Pair = %v, want authorization naming no server", err)
	}
	_, err = h.consents.Pair(t.Context(), code, mailerPairing(""))
	var unavailable *domain.OAuthUnavailableError
	if !errors.As(err, &unavailable) || unavailable.Reason != domain.OAuthNoPKCE {
		t.Errorf("Pair with oauth {} = %v, want oauth_unavailable no_pkce", err)
	}
}

// TestCallbackFailures: each way a callback fails fails the sign-in with
// its reason, which the pairing's wait then answers as consent_failed,
// without spending the code; a list with the new access token that fails
// revokes it (ADR-0034 §5).
func TestCallbackFailures(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		setup    func(h *oauthHub)
		answer   func(c domain.Consent) domain.CallbackAnswer
		reason   domain.ConsentReason
		code     string
		revoked  []string
		exchange int
	}{
		{name: "denied", answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Error: "access_denied"}
		}, reason: domain.ConsentDenied},
		{name: "refused", answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Error: "invalid_scope"}
		}, reason: domain.ConsentRefused, code: "invalid_scope"},
		{name: "another issuer", answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Code: authCode, Issuer: "https://evil.example", HasIssuer: true}
		}, reason: domain.ConsentRefused},
		{name: "no iss where the server sends it", setup: func(h *oauthHub) {
			h.auth.set(func(f *fakeAuth) {
				f.discover = func(string) (domain.AuthorizationServer, error) {
					as := authServer
					as.IssParameter = true
					return as, nil
				}
			})
		}, answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Code: authCode}
		}, reason: domain.ConsentRefused},
		{name: "no iss is fine otherwise", answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Code: authCode}
		}, exchange: 1},
		{name: "token request failed", answer: func(c domain.Consent) domain.CallbackAnswer {
			return domain.CallbackAnswer{State: c.State, Code: "sentinel-wrong-code", Issuer: issuer, HasIssuer: true}
		}, reason: domain.ConsentTokenRequestFailed, exchange: 1},
		{
			name: "tools unlisted", setup: func(h *oauthHub) { h.servers.needBearer("mailer", "sentinel-another-token") },
			answer: func(c domain.Consent) domain.CallbackAnswer {
				return domain.CallbackAnswer{State: c.State, Code: authCode, Issuer: issuer, HasIssuer: true}
			}, reason: domain.ConsentToolsUnlisted, revoked: []string{accessOne}, exchange: 1,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newOAuthHub(t)
			h.servers.needBearer("mailer", accessOne)
			if tt.setup != nil {
				tt.setup(h)
			}
			code := h.code(t)
			c := h.startPairing(t, code)
			before := h.auditHead(t)

			result := h.answer(t, tt.answer(c))
			want := domain.ConsentOutcome{State: domain.ConsentFailed, Reason: tt.reason, Error: tt.code}
			if tt.reason == "" {
				want = domain.ConsentOutcome{State: domain.ConsentDone}
			}
			if diff := cmp.Diff(core.CallbackResult{App: "mailer", Outcome: want}, result); diff != "" {
				t.Errorf("Callback (-want +got):\n%s", diff)
			}
			_, exchanged, _, revoked := h.auth.counts()
			if exchanged != tt.exchange || !cmp.Equal(tt.revoked, revoked) {
				t.Errorf("exchanged %d and revoked %q, want %d and %q", exchanged, revoked, tt.exchange, tt.revoked)
			}
			_, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID))
			if tt.reason == "" {
				return
			}
			var failed *domain.ConsentFailedError
			if !errors.As(err, &failed) || failed.Reason != tt.reason || failed.Code != tt.code {
				t.Errorf("waiting = %v, want consent_failed %s %q", err, tt.reason, tt.code)
			}
			if got := h.auditHead(t); got != before {
				t.Errorf("a failed sign-in wrote %d entries", got-before)
			}
			// The code still pairs: a new sign-in starts.
			if again := h.startPairing(t, code); again.ID == c.ID {
				t.Error("a new sign-in returned the failed one")
			}
			h.noSentinels(t, err.Error())
		})
	}
}

// TestCallbackRunsOnce: a state already used answers as its sign-in ended,
// exchanging nothing again; a state the hub doesn't know is expired with no
// app (ADR-0034 §5 step 1).
func TestCallbackRunsOnce(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.servers.needBearer("mailer", accessOne)
	c := h.startPairing(t, h.code(t))

	first := h.callback(t, c)
	second := h.callback(t, c)
	if first.Outcome.State != domain.ConsentDone || second != first {
		t.Errorf("callbacks = %+v then %+v, want done twice", first, second)
	}
	if _, exchanged, _, _ := h.auth.counts(); exchanged != 1 {
		t.Errorf("exchanged %d times, want once", exchanged)
	}
	unknown := h.answer(t, domain.CallbackAnswer{State: "sentinel-unknown-state", Code: authCode})
	if diff := cmp.Diff(core.CallbackResult{Outcome: domain.ConsentOutcome{State: domain.ConsentFailed, Reason: domain.ConsentExpired}}, unknown); diff != "" {
		t.Errorf("an unknown state (-want +got):\n%s", diff)
	}
	empty := h.answer(t, domain.CallbackAnswer{Error: "access_denied"})
	if empty.Outcome.Reason != domain.ConsentExpired || empty.App != "" {
		t.Errorf("no state = %+v, want expired with no app", empty)
	}
}

// TestWaitForAnotherCodesSignIn: a wait with a code other than the one
// that started the sign-in, or for another app or url, is expired, and
// counts as a failed attempt; a wait for an unknown sign-in is expired too,
// as after a restart, whose callback is then expired (ADR-0034 §6).
func TestWaitForAnotherCodesSignIn(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.servers.needBearer("mailer", accessOne)
	code, other := h.code(t), h.code(t)
	c := h.startPairing(t, code)

	for _, wait := range []struct {
		code   string
		server domain.MCPPairing
	}{
		{other, mailerPairing(c.ID)},
		{code, domain.MCPPairing{App: "mailer", URL: "https://elsewhere.example/mcp", OAuth: &domain.OAuthPairing{Consent: c.ID}}},
		{code, domain.MCPPairing{App: "notes", URL: mailerURL, OAuth: &domain.OAuthPairing{Consent: c.ID}}},
		{code, mailerPairing("cs_0000000000000000")},
	} {
		if _, err := h.consents.Pair(t.Context(), wait.code, wait.server); !failedAs(err, domain.ConsentExpired) {
			t.Errorf("waiting with %+v = %v, want consent_failed expired", wait, err)
		}
	}
	// Each wait for another code's sign-in spent an attempt: ten fail.
	for range 8 {
		_, _ = h.consents.Pair(t.Context(), other, mailerPairing(c.ID))
	}
	if _, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID)); !errors.As(err, new(*domain.TooManyAttemptsError)) {
		t.Errorf("after ten failed attempts = %v, want too_many_attempts", err)
	}

	h.build(h.redirect)
	if _, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID)); !failedAs(err, domain.ConsentExpired) {
		t.Errorf("waiting after a restart = %v, want consent_failed expired", err)
	}
	if r := h.callback(t, c); r.Outcome.Reason != domain.ConsentExpired {
		t.Errorf("the callback after a restart = %+v, want expired", r)
	}
}

// TestSignInEndsWithItsCode: a sign-in never outlasts its pairing code, and
// once expired it is unknown to both the wait and Consent (ADR-0034 §5).
func TestSignInEndsWithItsCode(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.servers.needBearer("mailer", accessOne)
	code := h.code(t)
	h.clock.Advance(6 * time.Minute)

	c := h.startPairing(t, code)
	if want := h.clock.Now().Add(4 * time.Minute); !c.ExpiresAt.Equal(want) {
		t.Errorf("the sign-in expires at %s, want the code's %s", c.ExpiresAt, want)
	}
	if got, err := h.consents.Consent(t.Context(), h.operator, c.ID); err != nil || got.ID != c.ID {
		t.Errorf("Consent = %+v, %v", got, err)
	}
	h.clock.Advance(4*time.Minute + time.Millisecond)
	if _, err := h.consents.Consent(t.Context(), h.operator, c.ID); !errors.As(err, new(*domain.ConsentNotFoundError)) {
		t.Errorf("Consent after it expired = %v, want consent_not_found", err)
	}
	if r := h.callback(t, c); r.Outcome.Reason != domain.ConsentExpired {
		t.Errorf("the callback after it expired = %+v, want expired", r)
	}
	if _, err := h.consents.Consent(t.Context(), h.shop, c.ID); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("Consent as an app = %v, want forbidden", err)
	}
}

// TestCallbackPastExpiry: a callback that claims a sign-in just before it
// expires and finishes just after keeps it, through a read that prunes
// meanwhile, and the next read gets what the callback did, not
// consent_not_found. A minute after it finished, it is forgotten.
func TestCallbackPastExpiry(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	paired, err := h.oMCP.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerA})
	if err != nil {
		t.Fatal(err)
	}
	h.servers.needBearer("mailer", bearerA)
	c, err := h.consents.Start(t.Context(), h.operator, paired.Token.ID)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	h.servers.needBearer("mailer", accessOne)
	h.clock.Advance(domain.ConsentLifetime - time.Second)
	var during error
	h.auth.set(func(f *fakeAuth) {
		exchange := f.exchange
		f.exchange = func(code domain.Secret) (domain.OAuthTokens, error) {
			h.clock.Advance(5 * time.Second)
			_, during = h.consents.Consent(t.Context(), h.operator, c.ID)
			return exchange(code)
		}
	})

	if r := h.callback(t, c); r.Outcome.State != domain.ConsentDone {
		t.Fatalf("Callback = %+v, want done", r)
	}
	if during != nil {
		t.Errorf("Consent while the callback ran past the expiry = %v, want the sign-in", during)
	}
	got, err := h.consents.Consent(t.Context(), h.operator, c.ID)
	if err != nil || got.Outcome.State != domain.ConsentDone {
		t.Errorf("Consent after the callback = %+v, %v; want done", got.Outcome, err)
	}
	h.clock.Advance(time.Minute)
	if _, err := h.consents.Consent(t.Context(), h.operator, c.ID); !errors.As(err, new(*domain.ConsentNotFoundError)) {
		t.Errorf("Consent a minute later = %v, want consent_not_found", err)
	}
}

// TestAtMostFiveSignInsPerCode: a code starts at most 5 sign-ins, one per
// app and url; the sixth fails with too many (ADR-0034 §5).
func TestAtMostFiveSignInsPerCode(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	code := h.code(t)
	for i := range 6 {
		app := domain.AppID(fmt.Sprintf("mailer%d", i))
		h.servers.serve(app, tools(t, sendReceiptTool))
		h.servers.needBearer(app, accessOne)
		out, err := h.consents.Pair(t.Context(), code, domain.MCPPairing{App: app, URL: mailerURL, OAuth: &domain.OAuthPairing{}})
		switch {
		case i < 5 && (err != nil || out.Pending == nil):
			t.Fatalf("sign-in %d = %+v, %v; want pending", i+1, out, err)
		case i == 5 && !errors.As(err, new(*domain.TooManyConsentsError)):
			t.Errorf("the sixth sign-in = %v, want too many", err)
		}
	}
	if registered, _, _, _ := h.auth.counts(); registered != 5 {
		t.Errorf("registered %d times, want 5", registered)
	}
}

// TestStartFromSettings: the operator signs a bearer server's token in:
// the bearer keeps working while the sign-in is pending, and the callback
// replaces it with the grant. A second sign-in reuses the registration,
// replaces the grant and revokes the old one after the commit; one under
// another redirect URI registers again (ADR-0034 §4, §7, §10).
func TestStartFromSettings(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	paired, err := h.oMCP.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerA})
	if err != nil {
		t.Fatal(err)
	}
	token := paired.Token.ID
	h.servers.needBearer("mailer", bearerA)

	c, err := h.consents.Start(t.Context(), h.operator, token)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if again, err := h.consents.Start(t.Context(), h.operator, token); err != nil || again.ID != c.ID {
		t.Errorf("starting again = %s, %v; want the pending %s", again.ID, err, c.ID)
	}
	if c.For.Token != token || !c.ExpiresAt.Equal(h.clock.Now().Add(domain.ConsentLifetime)) {
		t.Errorf("the sign-in = %+v", c)
	}
	if stored, _ := h.stored(t, token); stored.Kind != domain.CredentialBearer {
		t.Errorf("while pending the credential is %s, want the bearer", stored.Kind)
	}
	h.servers.needBearer("mailer", accessOne)
	if r := h.callback(t, c); r.Outcome.State != domain.ConsentDone {
		t.Fatalf("Callback = %+v", r)
	}
	if _, g := h.grant(t, token); g.Access.Reveal() != accessOne {
		t.Errorf("the grant's access = %q", g.Access.Reveal())
	}
	if done, err := h.consents.Consent(t.Context(), h.operator, c.ID); err != nil || done.Outcome.State != domain.ConsentDone {
		t.Errorf("Consent = %+v, %v; want done", done, err)
	}

	h.auth.set(func(f *fakeAuth) {
		f.exchange = func(domain.Secret) (domain.OAuthTokens, error) {
			return domain.OAuthTokens{Access: accessTwo, Refresh: refreshTwo}, nil
		}
	})
	h.servers.needBearer("mailer", accessTwo)
	second, err := h.consents.Start(t.Context(), h.operator, token)
	if err != nil {
		t.Fatal(err)
	}
	if query(t, second).Get("client_id") != "client-1" {
		t.Errorf("the second sign-in's client = %s, want the reused client-1", query(t, second).Get("client_id"))
	}
	if r := h.callback(t, second); r.Outcome.State != domain.ConsentDone {
		t.Fatalf("Callback = %+v", r)
	}
	if registered, _, _, revoked := h.auth.counts(); registered != 1 || !cmp.Equal([]string{accessOne}, revoked) {
		t.Errorf("registered %d times and revoked %q, want once and the first grant", registered, revoked)
	}

	redirect, err := domain.ParsePublicURL("https://hub.example")
	if err != nil {
		t.Fatal(err)
	}
	h.build(redirect)
	third, err := h.consents.Start(t.Context(), h.operator, token)
	if err != nil {
		t.Fatal(err)
	}
	if registered, _, _, _ := h.auth.counts(); registered != 2 || third.Client.RedirectURI != "https://hub.example"+domain.CallbackPath {
		t.Errorf("registered %d times with %s, want a new registration", registered, third.Client.RedirectURI)
	}
	h.noSentinels(t)
}

// TestStartRefusals: only the operator starts a sign-in, for an active
// serving token; a server the hub can't reach at all and an authorization
// server it can't sign in to fail it (ADR-0034 §7).
func TestStartRefusals(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	paired, err := h.oMCP.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL})
	if err != nil {
		t.Fatal(err)
	}
	token := paired.Token.ID

	if _, err := h.consents.Start(t.Context(), h.shop, token); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("Start as an app = %v, want forbidden", err)
	}
	if _, err := h.consents.Start(t.Context(), h.operator, "tok_0000000000000000"); !errors.As(err, new(*domain.TokenNotFoundError)) {
		t.Errorf("Start for no token = %v, want token_not_found", err)
	}
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPNoConnection})
	if _, err := h.consents.Start(t.Context(), h.operator, token); !errors.As(err, new(*domain.MCPUnreachableError)) {
		t.Errorf("Start on a server that can't be reached = %v, want mcp_unreachable", err)
	}
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPHTTPStatus, HTTPStatus: 500})
	h.auth.set(func(f *fakeAuth) {
		f.register = func() error {
			return &domain.OAuthUnavailableError{Reason: domain.OAuthRegistrationRefused, Issuer: issuer}
		}
	})
	var unavailable *domain.OAuthUnavailableError
	if _, err := h.consents.Start(t.Context(), h.operator, token); !errors.As(err, &unavailable) || unavailable.Reason != domain.OAuthRegistrationRefused {
		t.Errorf("Start with a refused registration = %v, want oauth_unavailable registration_refused", err)
	}
	if got := h.auth.challenges[len(h.auth.challenges)-1]; !cmp.Equal(domain.AuthChallenge{}, got) {
		t.Errorf("a 500 gave the challenge %+v, want none", got)
	}
}

// TestRevokeDropsTheGrant: revoking a token, setting a bearer token in
// place of a grant and re-pairing each revoke the grant at its
// authorization server after the commit; a revoke that fails there changes
// nothing; a revoked token's pending sign-ins are dropped (ADR-0034 §10).
func TestRevokeDropsTheGrant(t *testing.T) {
	t.Parallel()
	t.Run("revoke", func(t *testing.T) {
		t.Parallel()
		h := newOAuthHub(t)
		token := h.pairWithOAuth(t).Token.ID
		pending, err := h.consents.Start(t.Context(), h.operator, token)
		if err != nil {
			t.Fatal(err)
		}
		h.auth.set(func(f *fakeAuth) {
			f.revoke = func(domain.OAuthGrant) error { return errors.New("the revocation endpoint is down") }
		})

		if err := h.oAccess.RevokeToken(t.Context(), h.operator, token); err != nil {
			t.Fatalf("RevokeToken with a failing revoke = %v", err)
		}
		if _, _, _, revoked := h.auth.counts(); !cmp.Equal([]string{accessOne}, revoked) {
			t.Errorf("revoked %q, want the grant's access", revoked)
		}
		if _, ok := h.stored(t, token); ok {
			t.Error("the grant is still stored")
		}
		if r := h.callback(t, pending); r.Outcome.Reason != domain.ConsentExpired {
			t.Errorf("the revoked token's sign-in = %+v, want expired", r)
		}
		if !strings.Contains(h.log.String(), "the revocation endpoint is down") {
			t.Errorf("the failed revoke isn't logged: %q", h.log.String())
		}
		h.noSentinels(t)
	})
	t.Run("bearer", func(t *testing.T) {
		t.Parallel()
		h := newOAuthHub(t)
		token := h.pairWithOAuth(t).Token.ID
		h.servers.needBearer("mailer", bearerA)
		if _, err := h.oMCP.SetCredential(t.Context(), h.operator, token, bearerA); err != nil {
			t.Fatal(err)
		}
		if _, _, _, revoked := h.auth.counts(); !cmp.Equal([]string{accessOne}, revoked) {
			t.Errorf("revoked %q, want the grant's access", revoked)
		}
	})
	t.Run("re-pair", func(t *testing.T) {
		t.Parallel()
		h := newOAuthHub(t)
		h.pairWithOAuth(t)
		h.servers.needBearer("mailer", bearerA)
		if _, err := h.oMCP.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerA}); err != nil {
			t.Fatal(err)
		}
		if _, _, _, revoked := h.auth.counts(); !cmp.Equal([]string{accessOne}, revoked) {
			t.Errorf("revoked %q, want the superseded grant's access", revoked)
		}
	})
}
