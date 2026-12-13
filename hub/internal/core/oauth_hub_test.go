package core_test

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The made-up secrets of the OAuth tests. No output may hold one: not a
// log, an audit entry, an error or a topic.
const (
	authCode     = "sentinel-authorization-code"
	accessOne    = "sentinel-access-1"
	accessTwo    = "sentinel-access-2"
	refreshOne   = "sentinel-refresh-1"
	refreshTwo   = "sentinel-refresh-2"
	clientSecret = "sentinel-client-secret"
	issuer       = "https://auth.example"
	publicURL    = "http://127.0.0.1:7400"
)

// sentinels are every secret an OAuth test may hand the hub.
var sentinels = []string{authCode, accessOne, accessTwo, refreshOne, refreshTwo, clientSecret}

// authServer is the authorization server the fake discovers for mailer.
var authServer = domain.AuthorizationServer{
	Issuer: issuer, AuthorizationEndpoint: issuer + "/authorize", TokenEndpoint: issuer + "/token",
	RegistrationEndpoint: issuer + "/register", RevocationEndpoint: issuer + "/revoke",
	Resource: mailerURL, Scope: []string{"mail.send", domain.OfflineAccess},
}

// fakeAuth is core.AuthorizationServers. Each of its operations answers
// with its func when set, and records what it was asked.
type fakeAuth struct {
	mu         sync.Mutex
	discover   func(url string) (domain.AuthorizationServer, error)
	register   func() error
	exchange   func(code domain.Secret) (domain.OAuthTokens, error)
	refresh    func(g domain.OAuthGrant) (domain.OAuthTokens, error)
	revoke     func(g domain.OAuthGrant) error
	challenges []domain.AuthChallenge
	registered int
	exchanged  []string // the verifier of each exchange
	refreshed  []string // the refresh token of each refresh
	revoked    []string // the access token of each revoke
}

func newFakeAuth() *fakeAuth {
	return &fakeAuth{
		discover: func(string) (domain.AuthorizationServer, error) { return authServer, nil },
		register: func() error { return nil },
		exchange: func(code domain.Secret) (domain.OAuthTokens, error) {
			if code.Reveal() != authCode {
				return domain.OAuthTokens{}, &domain.TokenRequestError{Refused: true, Code: "invalid_grant"}
			}
			return domain.OAuthTokens{Access: accessOne, Refresh: refreshOne, ExpiresIn: time.Hour, Scope: []string{"mail.send"}}, nil
		},
		refresh: func(domain.OAuthGrant) (domain.OAuthTokens, error) {
			return domain.OAuthTokens{Access: accessTwo, Refresh: refreshTwo, ExpiresIn: time.Hour}, nil
		},
		revoke: func(domain.OAuthGrant) error { return nil },
	}
}

func (f *fakeAuth) set(fn func(f *fakeAuth)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *fakeAuth) Discover(_ context.Context, url string, challenge domain.AuthChallenge) (domain.AuthorizationServer, error) {
	f.mu.Lock()
	f.challenges = append(f.challenges, challenge)
	discover := f.discover
	f.mu.Unlock()
	return discover(url)
}

func (f *fakeAuth) Register(_ context.Context, as domain.AuthorizationServer, client domain.ClientMetadata) (domain.ClientRegistration, error) {
	f.mu.Lock()
	register := f.register
	f.registered++
	n := f.registered
	f.mu.Unlock()
	if err := register(); err != nil {
		return domain.ClientRegistration{}, err
	}
	return domain.ClientRegistration{
		Issuer: as.Issuer, RedirectURI: client.RedirectURI.String(), ClientID: "client-" + strconv.Itoa(n),
		ClientSecret: clientSecret, AuthMethod: domain.AuthMethodBasic,
	}, nil
}

func (f *fakeAuth) Exchange(_ context.Context, c domain.Consent, code domain.Secret) (domain.OAuthTokens, error) {
	f.mu.Lock()
	f.exchanged = append(f.exchanged, c.Verifier.Reveal())
	exchange := f.exchange
	f.mu.Unlock()
	return exchange(code)
}

func (f *fakeAuth) Refresh(_ context.Context, g domain.OAuthGrant) (domain.OAuthTokens, error) {
	f.mu.Lock()
	f.refreshed = append(f.refreshed, g.Refresh.Reveal())
	refresh := f.refresh
	f.mu.Unlock()
	return refresh(g)
}

func (f *fakeAuth) Revoke(_ context.Context, g domain.OAuthGrant) error {
	f.mu.Lock()
	f.revoked = append(f.revoked, g.Access.Reveal())
	revoke := f.revoke
	f.mu.Unlock()
	return revoke(g)
}

// counts returns how many registrations and exchanges there were, and the
// refresh and access tokens refreshed and revoked.
func (f *fakeAuth) counts() (registered, exchanged int, refreshed, revoked []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.registered, len(f.exchanged), slices.Clone(f.refreshed), slices.Clone(f.revoked)
}

// oauthHub is an mcpHub whose MCP pairs with OAuth: an Access whose hooks
// revoke grants through the real Revoker and send 401s to the refresher,
// Consents on it, and a Refresher.
type oauthHub struct {
	*mcpHub
	auth      *fakeAuth
	oAccess   *core.Access
	oMCP      *core.MCP
	consents  *core.Consents
	refresher *core.Refresher
	oCalls    *core.Calls
	redirect  domain.RedirectURI

	mu        sync.Mutex
	refreshed []domain.AppID // the apps the refresher said refreshed
}

func newOAuthHub(t *testing.T) *oauthHub {
	t.Helper()
	h := &oauthHub{mcpHub: newMCPHub(t), auth: newFakeAuth()}
	redirect, err := domain.ParsePublicURL(publicURL)
	if err != nil {
		t.Fatal(err)
	}
	h.redirect = redirect
	h.build(redirect)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	return h
}

// build makes the hub's OAuth parts anew, as a restart does, with the
// redirect URI redirect.
func (h *oauthHub) build(redirect domain.RedirectURI) {
	var refresher *core.Refresher
	hooks := core.Hooks{
		Unauthorized: func(token domain.TokenID) { refresher.Trigger(token) },
		Revoke:       core.NewRevoker(h.auth, h.logger()).Revoke,
	}
	h.oAccess = core.NewAccess(h.store, h.feed, h.clock.Now, streamRandom(7), hooks, testSealingKey)
	h.oMCP = core.NewMCP(h.oAccess, h.servers)
	h.consents = core.NewConsents(h.oMCP, h.auth, redirect, "hub.local")
	refresher = core.NewRefresher(h.oAccess, h.auth, h.logger(), func(app domain.AppID) {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.refreshed = append(h.refreshed, app)
	})
	h.refresher = refresher
	h.oCalls = core.NewCalls(h.store, h.feed, map[domain.TransportKind]core.Caller{domain.TransportMCP: h.mcpCaller},
		h.clock.Now, &counterRandom{}, h.logger(), testSealingKey, hooks)
}

// appsRefreshed returns the apps the refresher said refreshed.
func (h *oauthHub) appsRefreshed() []domain.AppID {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.refreshed)
}

// mailerPairing is mailer at mailerURL with oauth, waiting for consent
// when it isn't "".
func mailerPairing(consent domain.ConsentID) domain.MCPPairing {
	return domain.MCPPairing{App: "mailer", URL: mailerURL, OAuth: &domain.OAuthPairing{Consent: consent}}
}

// startPairing starts a pairing's sign-in with code, and fails unless it
// is pending.
func (h *oauthHub) startPairing(t *testing.T, code string) domain.Consent {
	t.Helper()
	out, err := h.consents.Pair(t.Context(), code, mailerPairing(""))
	if err != nil || out.Pending == nil {
		t.Fatalf("Pair with oauth {} = %+v, %v; want a pending sign-in", out, err)
	}
	return *out.Pending
}

// callback answers c's callback with the code, and iss when the server
// asks for it.
func (h *oauthHub) callback(t *testing.T, c domain.Consent) core.CallbackResult {
	t.Helper()
	return h.answer(t, domain.CallbackAnswer{State: c.State, Code: authCode, Issuer: issuer, HasIssuer: true})
}

func (h *oauthHub) answer(t *testing.T, a domain.CallbackAnswer) core.CallbackResult {
	t.Helper()
	result, err := h.consents.Callback(t.Context(), a)
	if err != nil {
		t.Fatalf("Callback: %v", err)
	}
	return result
}

// pairWithOAuth pairs mailer through a sign-in, and returns the pairing.
func (h *oauthHub) pairWithOAuth(t *testing.T) core.Paired {
	t.Helper()
	h.servers.needBearer("mailer", accessOne)
	code := h.code(t)
	c := h.startPairing(t, code)
	if r := h.callback(t, c); r.Outcome.State != domain.ConsentDone {
		t.Fatalf("Callback = %+v, want done", r)
	}
	out, err := h.consents.Pair(t.Context(), code, mailerPairing(c.ID))
	if err != nil || out.Pending != nil {
		t.Fatalf("Pair with the consent = %+v, %v; want paired", out, err)
	}
	return out.Paired
}

// grant opens the grant stored for token.
func (h *oauthHub) grant(t *testing.T, token domain.TokenID) (domain.SealedCredential, domain.OAuthGrant) {
	t.Helper()
	c, ok := h.stored(t, token)
	if !ok {
		t.Fatal("no credential stored")
	}
	g, err := c.OpenGrant(testSealingKey)
	if err != nil {
		t.Fatalf("OpenGrant: %v", err)
	}
	return c, g
}

// noSentinels fails when any output so far holds a secret: the log or
// the audit log.
func (h *oauthHub) noSentinels(t *testing.T, also ...string) {
	t.Helper()
	outputs := append([]string{h.log.String(), strings.Join(h.auditLog(t, 0), "\n")}, also...)
	for _, out := range outputs {
		for _, s := range sentinels {
			if strings.Contains(out, s) {
				t.Errorf("an output holds %s: %q", s, out)
			}
		}
	}
}

// query returns the authorization URL's query.
func query(t *testing.T, c domain.Consent) url.Values {
	t.Helper()
	u, err := url.Parse(c.AuthorizationURL())
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

// failedAs reports whether err is consent_failed with reason.
func failedAs(err error, reason domain.ConsentReason) bool {
	var failed *domain.ConsentFailedError
	return errors.As(err, &failed) && failed.Reason == reason
}
