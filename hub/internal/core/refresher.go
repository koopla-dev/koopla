package core

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The refresher's timing (ADR-0034 §9).
const (
	// refreshMinWait and refreshMaxWait bound how long the refresher
	// sleeps between rounds.
	refreshMinWait = time.Second
	refreshMaxWait = 30 * time.Second
	// TriggerInterval is how often a token's 401s may each trigger a
	// refresh.
	TriggerInterval = 30 * time.Second
	// refreshBackoffFirst and refreshBackoffMax are the first and the
	// longest wait after a refresh that couldn't reach the authorization
	// server: 1, 2, 4 … 30 minutes.
	refreshBackoffFirst = time.Minute
	refreshBackoffMax   = 30 * time.Minute
)

// Refresher refreshes the hub's OAuth grants before their access tokens
// expire, with nobody present (ADR-0034 §9). cmd runs it beside MCPWatch.
// It wakes at the earliest scheduled refresh, between 1 and 30 seconds
// after it last woke, and whenever Trigger names a token whose access
// token a server refused.
//
// It refreshes one token at a time under a per-token lock, so a rotated
// refresh token is never used twice. A refresh that a revoke, a replace or
// a new sign-in overtook is dropped, and its tokens revoked. A refusal
// stops refreshing the grant and marks it needs_consent, with a
// token.consent_lapsed entry; an authorization server it can't reach is
// tried again after 1, 2, 4 … 30 minutes, a backoff it keeps in memory.
type Refresher struct {
	access  *Access
	servers AuthorizationServers
	log     *slog.Logger
	// refreshed is told the app of a grant whose refresh worked after a
	// 401 or a failure, so its tools are listed and its held calls go out;
	// cmd passes MCPWatch.Trigger.
	refreshed func(domain.AppID)
	wake      chan struct{}
	// timeout bounds each refresh: oauthTimeout, which tests shorten.
	timeout time.Duration

	mu sync.Mutex
	// locks holds each token's lock, which one refresh holds at a time.
	locks map[domain.TokenID]*sync.Mutex
	// triggered holds when each token last triggered a refresh, and asked
	// the tokens a trigger asks to refresh in the next round.
	triggered map[domain.TokenID]time.Time
	asked     map[domain.TokenID]bool
	// backoff holds the tokens whose authorization server couldn't be
	// reached, and when to try again.
	backoff map[domain.TokenID]refreshBackoff
}

// refreshBackoff is a token's run of refreshes that couldn't reach its
// authorization server.
type refreshBackoff struct {
	until time.Time
	tries int
}

// NewRefresher returns a Refresher on access's store, clock, random source,
// sealing key, feed and logger-free hooks, reaching authorization servers
// through servers and logging to log. refreshed may be nil.
func NewRefresher(access *Access, servers AuthorizationServers, log *slog.Logger, refreshed func(domain.AppID)) *Refresher {
	return &Refresher{
		access: access, servers: servers, log: log, refreshed: refreshed, timeout: oauthTimeout,
		wake: make(chan struct{}, 1), locks: map[domain.TokenID]*sync.Mutex{},
		triggered: map[domain.TokenID]time.Time{}, asked: map[domain.TokenID]bool{},
		backoff: map[domain.TokenID]refreshBackoff{},
	}
}

// Run refreshes due grants until ctx ends: now, then whenever the next is
// due or a Trigger comes. It returns once the refresh in flight has ended.
func (r *Refresher) Run(ctx context.Context) {
	for {
		timer := time.NewTimer(r.round(ctx))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		case <-r.wake:
			timer.Stop()
		}
	}
}

// Trigger asks for a refresh of token's grant, because a server refused
// its access token with 401 (ADR-0034 §9). A token triggers at most once
// every TriggerInterval; more triggers are dropped. It never blocks.
func (r *Refresher) Trigger(token domain.TokenID) {
	now := r.access.now()
	r.mu.Lock()
	if last, ok := r.triggered[token]; ok && now.Sub(last) < TriggerInterval {
		r.mu.Unlock()
		return
	}
	r.triggered[token], r.asked[token] = now, true
	r.mu.Unlock()
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

// round refreshes every grant due now and every token a trigger asked
// for, then returns how long to wait before the next round.
func (r *Refresher) round(ctx context.Context) time.Duration {
	now := r.access.now()
	var due []domain.SealedCredential
	err := r.access.store.View(ctx, func(tx ReadTx) error {
		var err error
		due, err = tx.DueGrants(ctx, now)
		return err
	})
	if err != nil {
		if ctx.Err() == nil {
			r.log.Error("the hub could not read which OAuth grants to refresh", "error", err)
		}
		return refreshMaxWait
	}
	r.mu.Lock()
	asked := r.asked
	r.asked = map[domain.TokenID]bool{}
	isDue := make(map[domain.TokenID]bool, len(due))
	var tokens []domain.TokenID
	for _, c := range due {
		isDue[c.Token] = true
		if b, ok := r.backoff[c.Token]; ok && now.Before(b.until) && !asked[c.Token] {
			continue
		}
		tokens = append(tokens, c.Token)
	}
	// A grant that isn't due any more was revoked, replaced or needs
	// consent: its backoff ended with it, and next mustn't wait for it.
	for token := range r.backoff {
		if !isDue[token] {
			delete(r.backoff, token)
		}
	}
	for token := range asked {
		tokens = append(tokens, token)
	}
	r.mu.Unlock()
	slices.Sort(tokens)
	for _, token := range slices.Compact(tokens) {
		if ctx.Err() != nil {
			return refreshMaxWait
		}
		r.refresh(ctx, token, asked[token])
	}
	return r.next(ctx)
}

// next returns how long to wait for the earliest scheduled refresh, or for
// the earliest backoff to end when that refresh is already due, between
// refreshMinWait and refreshMaxWait.
func (r *Refresher) next(ctx context.Context) time.Duration {
	var at time.Time
	err := r.access.store.View(ctx, func(tx ReadTx) error {
		var err error
		at, err = tx.NextGrantRefresh(ctx)
		return err
	})
	if err != nil || at.IsZero() {
		return refreshMaxWait
	}
	now := r.access.now()
	if !at.After(now) {
		at = time.Time{}
		r.mu.Lock()
		for _, b := range r.backoff {
			if at.IsZero() || b.until.Before(at) {
				at = b.until
			}
		}
		r.mu.Unlock()
	}
	return min(max(at.Sub(now), refreshMinWait), refreshMaxWait)
}

// lock returns token's lock.
func (r *Refresher) lock(token domain.TokenID) *sync.Mutex {
	r.mu.Lock()
	defer r.mu.Unlock()
	l, ok := r.locks[token]
	if !ok {
		l = &sync.Mutex{}
		r.locks[token] = l
	}
	return l
}

// refresh refreshes token's grant (ADR-0034 §9): it reads and opens the
// row in one View, refreshes outside any transaction, and stores the
// result in one Update while the row still holds the bytes it read. A
// grant that isn't due is left alone, unless a 401 asked for it.
// after401 says a server refused the access token, so a grant without a
// refresh token then needs someone to sign in again.
func (r *Refresher) refresh(ctx context.Context, token domain.TokenID, after401 bool) {
	l := r.lock(token)
	l.Lock()
	defer l.Unlock()

	a := r.access
	var sealed *domain.SealedCredential
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		sealed, err = storedCredential(ctx, tx, token)
		return err
	})
	switch {
	case err != nil:
		r.log.Error("the hub could not read an OAuth grant to refresh", "token", token, "error", err)
		return
	case sealed == nil || sealed.Kind != domain.CredentialOAuth || sealed.Grant == nil || sealed.Grant.NeedsConsent():
		return
	case !after401 && (sealed.Grant.RefreshAt.IsZero() || sealed.Grant.RefreshAt.After(a.now())):
		// Another refresh got here first.
		return
	}
	grant, err := sealed.OpenGrant(a.key)
	if err != nil {
		// Sealed with another key: ADR-0030 §3 leaves it as it is, and
		// the refresher stops asking for a while.
		r.mu.Lock()
		r.backoff[token] = refreshBackoff{until: a.now().Add(refreshBackoffMax)}
		r.mu.Unlock()
		return
	}
	if grant.Refresh == "" {
		if after401 {
			r.fail(ctx, *sealed, domain.RefreshFailure{At: a.now(), Failure: domain.RefreshNoToken})
		}
		return
	}

	refreshCtx, cancel := context.WithTimeout(ctx, r.timeout)
	tokens, err := r.servers.Refresh(refreshCtx, grant)
	cancel()
	if err != nil {
		var failed *domain.TokenRequestError
		if !errors.As(err, &failed) {
			failed = &domain.TokenRequestError{Err: err}
		}
		r.fail(ctx, *sealed, domain.RefreshFailureOf(failed, a.now()))
		return
	}
	r.store(ctx, *sealed, grant.Refreshed(tokens), tokens.ExpiresIn, after401)
}

// store seals the refreshed grant in place of prev, while the row still
// holds prev's bytes (ADR-0034 §9 step 3). A row that changed meanwhile
// wins: the refresh is dropped and its tokens revoked.
func (r *Refresher) store(ctx context.Context, prev domain.SealedCredential, grant domain.OAuthGrant, expiresIn time.Duration, after401 bool) {
	a := r.access
	now := a.now()
	var nonce [domain.NonceBytes]byte
	if err := a.read(nonce[:]); err != nil {
		r.log.Error("the hub could not seal a refreshed OAuth grant", "token", prev.Token, "error", err)
		return
	}
	next := domain.SealGrant(a.key, nonce, prev.CredentialLabel, grant, now, expiresIn)
	next.SetAt = prev.SetAt
	// The authorization server may have rotated the refresh token already,
	// so the write outlives a shutdown that starts meanwhile: without it the
	// row would keep a refresh token the server no longer takes.
	write := context.WithoutCancel(ctx)
	var kept bool
	err := a.store.Update(write, func(tx Tx) error {
		cur, err := storedCredential(write, tx, prev.Token)
		if kept = err == nil && cur != nil && bytes.Equal(cur.Sealed, prev.Sealed); !kept {
			return err
		}
		return tx.PutServerCredential(write, next)
	})
	switch {
	case err != nil:
		r.log.Error("the hub could not store a refreshed OAuth grant", "token", prev.Token, "error", err)
		return
	case !kept:
		a.hooks.revoke(ctx, []domain.OAuthGrant{grant})
		return
	}
	r.mu.Lock()
	delete(r.backoff, prev.Token)
	r.mu.Unlock()
	if prev.Grant.Failure != nil {
		a.feed.Publish(TopicTokens)
		r.log.Info("an OAuth grant refreshes again", "token", prev.Token, "issuer", grant.Issuer)
	}
	if (after401 || prev.Grant.Failure != nil) && r.refreshed != nil {
		if t, err := r.app(ctx, prev.Token); err == nil {
			r.refreshed(t)
		}
	}
}

// app returns the app of token.
func (r *Refresher) app(ctx context.Context, token domain.TokenID) (domain.AppID, error) {
	var app domain.AppID
	err := r.access.store.View(ctx, func(tx ReadTx) error {
		t, err := tx.Token(ctx, token)
		app = t.App
		return err
	})
	return app, err
}

// fail records a refresh of prev that failed with f (ADR-0034 §9's table).
// A failure that needs consent stops the grant's refreshes, writes
// token.consent_lapsed by the hub and logs one Warn. One that couldn't
// reach the authorization server backs off, and is written only as the
// first of its run. Either way the row keeps the first failure's time, and
// a row that changed meanwhile is left as it is.
func (r *Refresher) fail(ctx context.Context, prev domain.SealedCredential, f domain.RefreshFailure) {
	a := r.access
	if !f.NeedsConsent() {
		r.mu.Lock()
		b := r.backoff[prev.Token]
		b.tries++
		b.until = f.At.Add(min(refreshBackoffFirst<<min(b.tries-1, 5), refreshBackoffMax))
		r.backoff[prev.Token] = b
		r.mu.Unlock()
		if prev.Grant.Failure != nil {
			return
		}
	}
	if prev.Grant.Failure != nil {
		f.At = prev.Grant.Failure.At
	}
	info := *prev.Grant
	info.Failure = &f
	if f.NeedsConsent() {
		info.RefreshAt = time.Time{}
	}
	next := prev
	next.Grant = &info
	auditID, err := a.auditID(f.At)
	if err != nil {
		r.log.Error("the hub could not record a failed refresh", "token", prev.Token, "error", err)
		return
	}
	var (
		kept  bool
		token domain.Token
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		cur, err := storedCredential(ctx, tx, prev.Token)
		if kept = err == nil && cur != nil && bytes.Equal(cur.Sealed, prev.Sealed); !kept {
			return err
		}
		if err := tx.PutServerCredential(ctx, next); err != nil {
			return err
		}
		if !f.NeedsConsent() {
			return nil
		}
		if token, err = tx.Token(ctx, prev.Token); err != nil {
			return err
		}
		entry, err := domain.NewConsentLapsedAuditEntry(auditID, token, info.Issuer, f)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	switch {
	case err != nil:
		r.log.Error("the hub could not record a failed refresh", "token", prev.Token, "error", err)
		return
	case !kept:
		return
	}
	a.feed.Publish(TopicTokens)
	if f.NeedsConsent() {
		a.feed.Publish(TopicAudit)
		r.log.Warn("an MCP server's OAuth grant needs someone to sign in again; the server's refused calls are held until then",
			"app", token.App, "token", token.ID, "issuer", info.Issuer, "failure", f.Failure, "error", f.Error)
	}
}
