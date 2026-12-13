package core

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TopicConsents means an OAuth sign-in finished (ADR-0034 §7).
const TopicConsents Topic = "consents"

// errConsentOfAnotherCode reports a pairing that waits for a sign-in
// another pairing code started. It counts as a failed attempt, as a wrong
// code does (ADR-0034 §6).
var errConsentOfAnotherCode = errors.New("the sign-in was started with another pairing code")

// Consents runs the hub's OAuth sign-ins for MCP servers (ADR-0034 §5 to
// §7): it starts them for a pairing and from Settings, says how they
// stand, and finishes them at the callback. They live in memory only, on
// the table Access holds, for at most 10 minutes.
type Consents struct {
	mcp     *MCP
	servers AuthorizationServers
	// client is what the hub registers itself with: its name and its one
	// redirect URI (ADR-0034 §3, §4).
	client domain.ClientMetadata
	// timeout bounds each request to an authorization server:
	// oauthTimeout, which tests shorten.
	timeout time.Duration
}

// NewConsents returns Consents that pair and set credentials through mcp,
// sharing its Access's pairing attempts and sign-ins, and reach
// authorization servers through servers. The hub registers as the client
// domain.ClientName(hubName) with the one redirect URI redirect.
func NewConsents(mcp *MCP, servers AuthorizationServers, redirect domain.RedirectURI, hubName string) *Consents {
	return &Consents{
		mcp: mcp, servers: servers, timeout: oauthTimeout,
		client: domain.ClientMetadata{Name: domain.ClientName(hubName), RedirectURI: redirect},
	}
}

// RedirectURI is the hub's redirect URI: its public URL plus the callback's
// path.
func (c *Consents) RedirectURI() domain.RedirectURI { return c.client.RedirectURI }

// PairingOutcome answers the mcp form of a pairing request: Paired once the
// server is paired, or Pending, the sign-in the pairing waits for, which
// POST /api/v1/pairings answers with 202 (ADR-0034 §6).
type PairingOutcome struct {
	Paired  Paired
	Pending *domain.Consent
}

// Pair exchanges a pairing code for the MCP server server names
// (ADR-0025 §7, ADR-0034 §6). The code is the credential, so Pair takes no
// principal.
//
// Without server.OAuth it pairs as MCP.Pair does. When that fails with
// mcp_unreachable's reason authorization, it runs discovery from the
// server's challenge, within 10 seconds, and names the authorization
// server it found usable in the error's AuthorizationServer, so a client
// can offer to sign in.
//
// With server.OAuth and no consent, it checks the code as MCP.Pair does,
// then lists the tools without a credential: a server that needs none is
// paired at once. One that answers 401 gets a sign-in: Pair runs discovery
// and registration and returns it Pending, without spending the code. A
// sign-in already pending for the same code, app and url is returned again.
// A code starts at most 5 sign-ins; then it fails with a
// *domain.TooManyConsentsError. Discovery and registration fail with a
// *domain.OAuthUnavailableError.
//
// With server.OAuth.Consent, it says how that sign-in stands, from memory
// alone: Pending while it is, Paired once the callback paired the server,
// on every repeat, and a *domain.ConsentFailedError when it failed, expired
// or is unknown. A sign-in another code started fails as expired, and
// counts as a failed attempt.
func (c *Consents) Pair(ctx context.Context, code string, server domain.MCPPairing) (PairingOutcome, error) {
	if server.OAuth == nil {
		paired, err := c.mcp.Pair(ctx, code, server)
		if err != nil {
			c.nameAuthorizationServer(ctx, server.URL, err)
			return PairingOutcome{}, err
		}
		return PairingOutcome{Paired: paired}, nil
	}
	a := c.mcp.access
	if retryAfter, ok := a.attempts.take(a.now()); !ok {
		return PairingOutcome{}, &domain.TooManyAttemptsError{RetryAfter: retryAfter}
	}
	var (
		out PairingOutcome
		err error
	)
	if server.OAuth.Consent != "" {
		out, err = c.waitForPairing(code, server)
	} else {
		out, err = c.startForPairing(ctx, code, server)
	}
	if !spendsAttempt(err) {
		a.attempts.giveBack()
	}
	return out, err
}

// nameAuthorizationServer sets the AuthorizationServer of err, a pairing's
// mcp_unreachable with the reason authorization, when discovery from its
// challenge finds an authorization server the hub can sign in to
// (ADR-0034 §6). Any other error is left as it is.
func (c *Consents) nameAuthorizationServer(ctx context.Context, url string, err error) {
	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNeedsAuthorization {
		return
	}
	discoverCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	if as, err := c.servers.Discover(discoverCtx, url, unreachable.Challenge); err == nil {
		unreachable.AuthorizationServer = as.Issuer
	}
}

// startForPairing is Pair with oauth {}.
func (c *Consents) startForPairing(ctx context.Context, code string, server domain.MCPPairing) (PairingOutcome, error) {
	a := c.mcp.access
	pc, err := c.mcp.pairingCode(ctx, code, server.App)
	if err != nil {
		return PairingOutcome{}, err
	}
	target := domain.ConsentTarget{CodeHash: pc.Hash, App: server.App, URL: server.URL}
	if pending, ok := a.consents.pending(target, a.now()); ok {
		return PairingOutcome{Pending: &pending}, nil
	}
	to := domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: server.URL}}
	draft, err := c.mcp.draft(ctx, server.App, to)
	if err == nil {
		// The server didn't need a sign-in.
		paired, err := c.mcp.commitPairing(ctx, pc.Hash, domain.MCPPairing{App: server.App, URL: server.URL}, draft, a.bearerSealer(server.URL, ""))
		return PairingOutcome{Paired: paired}, err
	}
	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNeedsAuthorization {
		return PairingOutcome{}, err
	}
	if retry, full := a.consents.full(pc.Hash, a.now()); full {
		return PairingOutcome{}, &domain.TooManyConsentsError{RetryAfter: retry}
	}
	consent, err := c.start(ctx, target, domain.Principal{}, unreachable.Challenge, nil, pc.ExpiresAt)
	if err != nil {
		return PairingOutcome{}, err
	}
	return PairingOutcome{Pending: &consent}, nil
}

// waitForPairing is Pair with oauth { consent }.
func (c *Consents) waitForPairing(code string, server domain.MCPPairing) (PairingOutcome, error) {
	a := c.mcp.access
	normalized, err := domain.NormalizePairingCode(code)
	if err != nil {
		return PairingOutcome{}, err
	}
	expired := &domain.ConsentFailedError{Reason: domain.ConsentExpired}
	consent, paired, ok := a.consents.get(server.OAuth.Consent, a.now())
	switch {
	case !ok:
		return PairingOutcome{}, expired
	case !consent.For.ForPairing(domain.HashSecret(normalized), server.App, server.URL):
		return PairingOutcome{}, fmt.Errorf("%w: %w", expired, errConsentOfAnotherCode)
	}
	switch consent.Outcome.State {
	case domain.ConsentDone:
		return PairingOutcome{Paired: *paired}, nil
	case domain.ConsentFailed:
		return PairingOutcome{}, &domain.ConsentFailedError{Reason: consent.Outcome.Reason, Code: consent.Outcome.Error}
	case domain.ConsentPending:
	}
	return PairingOutcome{Pending: &consent}, nil
}

// Start starts a sign-in for the paired MCP server whose serving token is
// id, from Settings (ADR-0034 §7). Only the operator may.
//
// The token must be active and its app's serving token, and the app's
// current manifest mcp with a url: otherwise it fails as SetCredential
// does. A sign-in already pending for the token is returned again. Start
// lists the tools without a credential, within 10 seconds, to read the
// server's challenge: a 401 gives it, a server that can't be reached at
// all fails with a *domain.MCPUnreachableError, and any other answer gives
// none. Then it runs discovery, and registration unless the token's grant
// has a registration that fits, and fails with a
// *domain.OAuthUnavailableError when either does. The credential stored now
// keeps working while the sign-in is pending, and after it fails.
func (c *Consents) Start(ctx context.Context, who domain.Principal, id domain.TokenID) (domain.Consent, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.Consent{}, err
	}
	a := c.mcp.access
	var (
		token   domain.Token
		url     string
		current *domain.SealedCredential
	)
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		if token, url, err = servingTarget(ctx, tx, id, a.now()); err != nil {
			return err
		}
		current, err = storedCredential(ctx, tx, id)
		return err
	})
	if err != nil {
		return domain.Consent{}, err
	}
	target := domain.ConsentTarget{App: token.App, URL: url, Token: id}
	if pending, ok := a.consents.pending(target, a.now()); ok {
		return pending, nil
	}
	challenge, err := c.challenge(ctx, token.App, url)
	if err != nil {
		return domain.Consent{}, err
	}
	var reuse *domain.ClientRegistration
	if current != nil && current.Kind == domain.CredentialOAuth {
		if g, err := current.OpenGrant(a.key); err == nil {
			r := g.Registration()
			reuse = &r
		}
	}
	return c.start(ctx, target, who, challenge, reuse, time.Time{})
}

// challenge lists app's tools at url without a credential, and returns the
// challenge of a 401 (ADR-0034 §7 step 3). It fails only when the server
// can't be reached at all.
func (c *Consents) challenge(ctx context.Context, app domain.AppID, url string) (domain.AuthChallenge, error) {
	_, err := c.mcp.list(ctx, app, domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: url}})
	var unreachable *domain.MCPUnreachableError
	switch {
	case err == nil:
		return domain.AuthChallenge{}, nil
	case ctx.Err() != nil:
		return domain.AuthChallenge{}, ctx.Err()
	case !errors.As(err, &unreachable):
		return domain.AuthChallenge{}, err
	}
	switch unreachable.Reason {
	case domain.MCPNeedsAuthorization:
		return unreachable.Challenge, nil
	case domain.MCPNoConnection, domain.MCPTLS, domain.MCPTimeout, domain.MCPEgressRefused:
		return domain.AuthChallenge{}, err
	case domain.MCPHTTPStatus, domain.MCPAuthorizationRefused, domain.MCPNotServer, domain.MCPNotRunning, domain.MCPListTooLong:
	}
	// The server answered something else: discovery tries the well-known
	// URLs.
	return domain.AuthChallenge{}, nil
}

// start runs discovery from challenge, and registration unless reuse fits
// what it found, then keeps a new sign-in for target, started by who and
// lasting until ConsentExpiry with codeExpires (ADR-0034 §4, §5).
func (c *Consents) start(ctx context.Context, target domain.ConsentTarget, who domain.Principal,
	challenge domain.AuthChallenge, reuse *domain.ClientRegistration, codeExpires time.Time,
) (domain.Consent, error) {
	a := c.mcp.access
	discoverCtx, cancel := context.WithTimeout(ctx, c.timeout)
	as, err := c.servers.Discover(discoverCtx, target.URL, challenge)
	cancel()
	if err != nil {
		return domain.Consent{}, err
	}
	var client domain.ClientRegistration
	if reuse != nil && reuse.Fits(as, c.client.RedirectURI) {
		client = *reuse
	} else {
		registerCtx, cancel := context.WithTimeout(ctx, c.timeout)
		client, err = c.servers.Register(registerCtx, as, c.client)
		cancel()
		if err != nil {
			return domain.Consent{}, err
		}
	}
	var (
		id              [domain.IDBytes]byte
		state, verifier [domain.OAuthSecretBytes]byte
	)
	for _, b := range [][]byte{id[:], state[:], verifier[:]} {
		if err := a.read(b); err != nil {
			return domain.Consent{}, err
		}
	}
	now := a.now()
	consent := domain.NewConsent(domain.NewConsentID(id), target, as, client,
		domain.NewOAuthSecret(state), domain.NewOAuthSecret(verifier), domain.ConsentExpiry(now, codeExpires))
	if retryAfter, ok := a.consents.add(consent, who, now); !ok {
		return domain.Consent{}, &domain.TooManyConsentsError{RetryAfter: retryAfter}
	}
	return consent, nil
}

// Consent returns the sign-in id, of either kind (ADR-0034 §7). Only the
// operator may. It fails with a *domain.ConsentNotFoundError when the hub
// doesn't have it: it expired, or the hub restarted.
func (c *Consents) Consent(_ context.Context, who domain.Principal, id domain.ConsentID) (domain.Consent, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return domain.Consent{}, err
	}
	a := c.mcp.access
	consent, _, ok := a.consents.get(id, a.now())
	if !ok {
		return domain.Consent{}, &domain.ConsentNotFoundError{ID: id}
	}
	return consent, nil
}

// CallbackResult is how a callback ended, for the redirect to the
// dashboard's /oauth/result (ADR-0034 §5 step 5).
type CallbackResult struct {
	// App is the sign-in's app; "" for a state the hub doesn't know.
	App     domain.AppID
	Outcome domain.ConsentOutcome
}

// Callback finishes the sign-in whose state answer carries, when the
// authorization server sends the browser back (ADR-0034 §5). The state is
// the credential, so Callback takes no principal.
//
// A state the hub doesn't know is expired. A sign-in that already finished
// answers as it ended, and runs nothing again; one another callback is
// finishing answers once that one has. Otherwise Callback reads the answer
// (domain.Consent.Answer), exchanges the code within 10 seconds, lists the
// tools with the new access token, and stores the grant in one Update: it
// pairs for a pairing's sign-in, and replaces the token's credential for a
// sign-in from Settings. A list that fails is tools_unlisted. A pairing
// code or token that stopped working meanwhile is expired. Either way, the
// tokens it got are revoked, best effort. Every sign-in it finishes
// publishes TopicConsents.
//
// It returns an error only when the hub failed, as in its store: the
// sign-in is then failed as expired, and the result says so too.
func (c *Consents) Callback(ctx context.Context, answer domain.CallbackAnswer) (CallbackResult, error) {
	a := c.mcp.access
	// A browser that leaves doesn't stop a sign-in half done: each step
	// has its own limit.
	ctx = context.WithoutCancel(ctx)
	e, claimed, wait, ok := a.consents.claim(answer.State, a.now())
	switch {
	case !ok:
		return CallbackResult{Outcome: domain.ConsentFailure(domain.ConsentExpired, "")}, nil
	case !claimed && wait != nil:
		<-wait
		consent, _, found := a.consents.get(e.consent.ID, a.now())
		if !found {
			return CallbackResult{App: e.consent.For.App, Outcome: domain.ConsentFailure(domain.ConsentExpired, "")}, nil
		}
		return CallbackResult{App: consent.For.App, Outcome: consent.Outcome}, nil
	case !claimed:
		return CallbackResult{App: e.consent.For.App, Outcome: e.consent.Outcome}, nil
	}
	outcome, paired, err := c.finish(ctx, e, answer)
	consent := a.consents.finish(e.consent.ID, outcome, paired, a.now())
	a.feed.Publish(TopicConsents)
	return CallbackResult{App: e.consent.For.App, Outcome: consent.Outcome}, err
}

// finish runs a claimed sign-in's steps 2 to 4 (ADR-0034 §5) and returns
// its outcome, with what it paired for a pairing's.
func (c *Consents) finish(ctx context.Context, e consentEntry, answer domain.CallbackAnswer) (domain.ConsentOutcome, *Paired, error) {
	a := c.mcp.access
	consent, target := e.consent, e.consent.For
	code, failure, ok := consent.Answer(answer)
	if !ok {
		return failure, nil, nil
	}
	exchangeCtx, cancel := context.WithTimeout(ctx, c.timeout)
	tokens, err := c.servers.Exchange(exchangeCtx, consent, code)
	cancel()
	if err != nil {
		return domain.ConsentFailure(domain.ConsentTokenRequestFailed, ""), nil, nil //nolint:nilerr // a failed exchange is the sign-in's outcome, not the hub's failure
	}
	grant := domain.NewOAuthGrant(consent, tokens)
	to := domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: target.URL}, Bearer: tokens.Access}
	draft, err := c.mcp.draft(ctx, target.App, to)
	if err != nil {
		a.hooks.revoke(ctx, []domain.OAuthGrant{grant})
		return domain.ConsentFailure(domain.ConsentToolsUnlisted, ""), nil, nil //nolint:nilerr // a failed list is the sign-in's outcome, not the hub's failure
	}
	seal := a.grantSealer(target.URL, grant, tokens.ExpiresIn)
	var paired *Paired
	if target.Token == "" {
		var p Paired
		p, err = c.mcp.commitPairing(ctx, target.CodeHash, domain.MCPPairing{App: target.App, URL: target.URL}, draft, seal)
		paired = &p
	} else {
		_, err = c.mcp.storeCredential(ctx, e.who, target.Token, target.URL, draft, seal)
	}
	if err != nil {
		a.hooks.revoke(ctx, []domain.OAuthGrant{grant})
		if lapsed(err) {
			err = nil
		}
		return domain.ConsentFailure(domain.ConsentExpired, ""), nil, err
	}
	return domain.ConsentOutcome{State: domain.ConsentDone}, paired, nil
}

// lapsed reports whether a sign-in's store failed because what it was for
// stopped working meanwhile: the pairing code was spent or expired, or the
// token was revoked, replaced as the serving token, or its app moved.
func lapsed(err error) bool {
	var (
		noToken    *domain.TokenNotFoundError
		notServing *domain.NotServingTokenError
	)
	return spendsAttempt(err) || errors.Is(err, errTargetMoved) || errors.As(err, &noToken) || errors.As(err, &notServing)
}
