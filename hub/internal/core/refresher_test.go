package core_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// round runs one round of the refresher, and returns how long it would
// wait.
func (h *oauthHub) round(t *testing.T) time.Duration {
	t.Helper()
	return core.RefresherRound(t.Context(), h.refresher)
}

// refreshes returns the refresh tokens refreshed so far.
func (h *oauthHub) refreshes() []string {
	_, _, refreshed, _ := h.auth.counts()
	return refreshed
}

// TestRefresherRefreshesDueGrants: a grant is refreshed once it is due, 5
// minutes before its access token expires, and not before; the refresh
// keeps the sign-in's time, rotates the refresh token or keeps it when the
// answer has none, and the refresher waits for the next due one, between 1
// and 30 seconds (ADR-0034 §9).
func TestRefresherRefreshesDueGrants(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	token := h.pairWithOAuth(t).Token.ID
	signedIn := h.clock.Now()

	if wait := h.round(t); wait != 30*time.Second || len(h.refreshes()) != 0 {
		t.Errorf("a round before it is due waits %s and refreshed %q, want 30s and nothing", wait, h.refreshes())
	}
	h.clock.Advance(55*time.Minute - 5*time.Second)
	if wait := h.round(t); wait != 5*time.Second {
		t.Errorf("5 seconds before it is due the refresher waits %s", wait)
	}
	h.clock.Advance(5 * time.Second)
	h.round(t)
	sealed, g := h.grant(t, token)
	if !cmp.Equal([]string{refreshOne}, h.refreshes()) || g.Access.Reveal() != accessTwo || g.Refresh.Reveal() != refreshTwo {
		t.Errorf("refreshed %q, and the grant has %q and %q", h.refreshes(), g.Access.Reveal(), g.Refresh.Reveal())
	}
	if !sealed.SetAt.Equal(signedIn) || !sealed.Grant.ExpiresAt.Equal(h.clock.Now().Add(time.Hour)) ||
		!sealed.Grant.RefreshAt.Equal(h.clock.Now().Add(55*time.Minute)) {
		t.Errorf("the refreshed grant = %+v, set at %s", sealed.Grant, sealed.SetAt)
	}
	h.round(t)
	if len(h.refreshes()) != 1 {
		t.Errorf("a refreshed grant was refreshed again: %q", h.refreshes())
	}

	h.auth.set(func(f *fakeAuth) {
		f.refresh = func(domain.OAuthGrant) (domain.OAuthTokens, error) {
			return domain.OAuthTokens{Access: accessOne, ExpiresIn: time.Hour}, nil
		}
	})
	h.clock.Advance(55 * time.Minute)
	h.round(t)
	if _, g := h.grant(t, token); g.Access.Reveal() != accessOne || g.Refresh.Reveal() != refreshTwo {
		t.Errorf("an answer without a refresh token left %q and %q", g.Access.Reveal(), g.Refresh.Reveal())
	}
	if got := h.appsRefreshed(); len(got) != 0 {
		t.Errorf("scheduled refreshes told %q", got)
	}
	h.noSentinels(t)
}

// TestRefresherNeedsConsent: a refresh token the authorization server
// refuses, and a 401 on a grant without one, stop the grant's refreshes and
// mark it needs_consent, with token.consent_lapsed by the hub and one
// warning (ADR-0034 §9).
func TestRefresherNeedsConsent(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		setup   func(h *oauthHub)
		trigger bool
		failure domain.RefreshFailure
		detail  string
	}{
		{
			name: "refused",
			setup: func(h *oauthHub) {
				h.auth.set(func(f *fakeAuth) {
					f.refresh = func(domain.OAuthGrant) (domain.OAuthTokens, error) {
						return domain.OAuthTokens{}, &domain.TokenRequestError{Refused: true, Code: "invalid_grant"}
					}
				})
			},
			failure: domain.RefreshFailure{Failure: domain.RefreshRefused, Error: "invalid_grant"},
			detail:  `"failure":"refused","error":"invalid_grant"}`,
		},
		{
			name: "no refresh token",
			setup: func(h *oauthHub) {
				h.auth.set(func(f *fakeAuth) {
					f.exchange = func(domain.Secret) (domain.OAuthTokens, error) {
						return domain.OAuthTokens{Access: accessOne, ExpiresIn: time.Hour}, nil
					}
				})
			},
			trigger: true,
			failure: domain.RefreshFailure{Failure: domain.RefreshNoToken},
			detail:  `"failure":"no_refresh_token","error":null}`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newOAuthHub(t)
			tt.setup(h)
			token := h.pairWithOAuth(t).Token.ID
			h.clock.Advance(55 * time.Minute)
			if tt.trigger {
				h.refresher.Trigger(token)
			}
			before := h.auditHead(t)
			sub := h.feed.Subscribe(t.Context())

			h.round(t)
			sealed, _ := h.grant(t, token)
			want := tt.failure
			want.At = h.clock.Now()
			if diff := cmp.Diff(&want, sealed.Grant.Failure); diff != "" {
				t.Errorf("the failure (-want +got):\n%s", diff)
			}
			if !sealed.Grant.RefreshAt.IsZero() || sealed.State(testSealingKey.ID(), domain.Transport{Kind: domain.TransportMCP, URL: mailerURL}) != domain.CredentialNeedsConsent {
				t.Errorf("the grant = %+v, want needs_consent and no refresh due", sealed.Grant)
			}
			log := h.auditLog(t, before)
			if len(log) != 1 || !strings.HasPrefix(log[0], "token.consent_lapsed hub [mailer] ") || !strings.HasSuffix(log[0], tt.detail) ||
				!strings.Contains(log[0], `"issuer":"`+issuer+`"`) {
				t.Errorf("audit = %q", log)
			}
			if diff := cmp.Diff([]string{"audit", "tokens"}, topicNames(sub.Take())); diff != "" {
				t.Errorf("topics (-want +got):\n%s", diff)
			}

			h.clock.Advance(2 * time.Hour)
			h.refresher.Trigger(token)
			h.round(t)
			if n := len(h.refreshes()); n > 1 || (tt.trigger && n != 0) {
				t.Errorf("a grant that needs consent was refreshed: %q", h.refreshes())
			}
			if got := strings.Count(h.log.String(), "needs someone to sign in again"); got != 1 {
				t.Errorf("warned %d times, want once: %q", got, h.log.String())
			}
			h.noSentinels(t)
		})
	}
}

// TestRefresherBacksOff: an authorization server the hub can't reach is
// tried again after 1, 2, 4 … minutes, with the first failure's time kept
// and written once; the refresh that works clears it and tells the watch
// (ADR-0034 §9).
func TestRefresherBacksOff(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	token := h.pairWithOAuth(t).Token.ID
	down := true
	var mu sync.Mutex
	h.auth.set(func(f *fakeAuth) {
		f.refresh = func(domain.OAuthGrant) (domain.OAuthTokens, error) {
			mu.Lock()
			defer mu.Unlock()
			if down {
				return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errors.New("dial tcp: connection refused")}
			}
			return domain.OAuthTokens{Access: accessTwo, Refresh: refreshTwo, ExpiresIn: time.Hour}, nil
		}
	})
	h.clock.Advance(55 * time.Minute)
	first := h.clock.Now()
	before := h.auditHead(t)

	for i, step := range []struct {
		advance time.Duration
		tries   int
	}{{0, 1}, {0, 1}, {time.Minute, 2}, {time.Minute, 2}, {time.Minute, 3}, {3 * time.Minute, 3}, {time.Minute, 4}} {
		h.clock.Advance(step.advance)
		h.round(t)
		if got := len(h.refreshes()); got != step.tries {
			t.Fatalf("step %d: %d tries, want %d", i, got, step.tries)
		}
	}
	sealed, _ := h.grant(t, token)
	want := &domain.RefreshFailure{At: first, Failure: domain.RefreshUnreachable}
	if diff := cmp.Diff(want, sealed.Grant.Failure); diff != "" {
		t.Errorf("the failure (-want +got):\n%s", diff)
	}
	if sealed.State(testSealingKey.ID(), domain.Transport{Kind: domain.TransportMCP, URL: mailerURL}) != domain.CredentialOK {
		t.Error("an unreachable authorization server marked the grant")
	}
	if got := h.auditHead(t); got != before {
		t.Errorf("an unreachable authorization server wrote %d entries", got-before)
	}

	mu.Lock()
	down = false
	mu.Unlock()
	h.clock.Advance(30 * time.Minute)
	h.round(t)
	if sealed, g := h.grant(t, token); sealed.Grant.Failure != nil || g.Access.Reveal() != accessTwo {
		t.Errorf("after a refresh that worked the grant = %+v", sealed.Grant)
	}
	if diff := cmp.Diff([]domain.AppID{"mailer"}, h.appsRefreshed()); diff != "" {
		t.Errorf("told (-want +got):\n%s", diff)
	}
	h.noSentinels(t)
}

// TestRefresherAfter401: a call and a sync the server refuses with 401
// trigger a refresh before it is due, at most once every 30 seconds per
// token, and the refresh that works tells the watch, so it lists the tools
// again and the held calls go out (ADR-0034 §9).
func TestRefresherAfter401(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.pairWithOAuth(t)
	h.mcpCaller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 401, Err: errors.New("401 Unauthorized")}
	})

	rec, err := h.oCalls.Call(t.Context(), h.operator, receiptCall)
	if err != nil || !rec.Unauthorized() {
		t.Fatalf("Call = %+v, %v; want unreachable with 401", rec, err)
	}
	h.round(t)
	if !cmp.Equal([]string{refreshOne}, h.refreshes()) {
		t.Errorf("refreshed %q after a 401, want the grant's", h.refreshes())
	}
	if diff := cmp.Diff([]domain.AppID{"mailer"}, h.appsRefreshed()); diff != "" {
		t.Errorf("told (-want +got):\n%s", diff)
	}

	h.servers.needBearer("mailer", "sentinel-another-token")
	if _, err := h.oMCP.Sync(t.Context(), h.operator, "mailer"); err == nil {
		t.Fatal("Sync worked with a refused token")
	}
	h.round(t)
	if len(h.refreshes()) != 1 {
		t.Errorf("a 401 within 30 seconds refreshed again: %q", h.refreshes())
	}
	h.clock.Advance(core.TriggerInterval)
	if _, err := h.oMCP.Sync(t.Context(), h.operator, "mailer"); err == nil {
		t.Fatal("Sync worked with a refused token")
	}
	h.round(t)
	if !cmp.Equal([]string{refreshOne, refreshTwo}, h.refreshes()) {
		t.Errorf("refreshed %q, want a second refresh 30 seconds on", h.refreshes())
	}
	h.noSentinels(t)
}

// TestRefreshOvertaken: a refresh whose row a revoke changed meanwhile is
// dropped and its new tokens revoked; two rounds at once refresh a grant
// once (ADR-0034 §9 step 3).
func TestRefreshOvertaken(t *testing.T) {
	t.Parallel()
	t.Run("revoked", func(t *testing.T) {
		t.Parallel()
		h := newOAuthHub(t)
		token := h.pairWithOAuth(t).Token.ID
		h.auth.set(func(f *fakeAuth) {
			f.refresh = func(domain.OAuthGrant) (domain.OAuthTokens, error) {
				if err := h.oAccess.RevokeToken(context.Background(), h.operator, token); err != nil {
					t.Errorf("RevokeToken: %v", err)
				}
				return domain.OAuthTokens{Access: accessTwo, Refresh: refreshTwo, ExpiresIn: time.Hour}, nil
			}
		})
		h.clock.Advance(55 * time.Minute)
		h.round(t)
		if _, ok := h.stored(t, token); ok {
			t.Error("the refresh stored a revoked token's grant")
		}
		if _, _, _, revoked := h.auth.counts(); !cmp.Equal([]string{accessOne, accessTwo}, revoked) {
			t.Errorf("revoked %q, want the revoked grant and the dropped refresh", revoked)
		}
	})
	t.Run("concurrent", func(t *testing.T) {
		t.Parallel()
		h := newOAuthHub(t)
		h.pairWithOAuth(t)
		gate := make(chan struct{})
		h.auth.set(func(f *fakeAuth) {
			refresh := f.refresh
			f.refresh = func(g domain.OAuthGrant) (domain.OAuthTokens, error) {
				<-gate
				return refresh(g)
			}
		})
		h.clock.Advance(55 * time.Minute)
		var rounds sync.WaitGroup
		for range 2 {
			rounds.Go(func() { core.RefresherRound(context.Background(), h.refresher) })
		}
		time.Sleep(50 * time.Millisecond)
		close(gate)
		rounds.Wait()
		if !cmp.Equal([]string{refreshOne}, h.refreshes()) {
			t.Errorf("refreshed %q, want once", h.refreshes())
		}
	})
}

// TestRefreshOutlivesShutdown: a refresh whose round is cancelled while
// the authorization server answers still stores the rotated tokens, since
// the server no longer takes the old refresh token (ADR-0034 §9 step 3).
func TestRefreshOutlivesShutdown(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	token := h.pairWithOAuth(t).Token.ID
	ctx, cancel := context.WithCancel(t.Context())
	h.auth.set(func(f *fakeAuth) {
		refresh := f.refresh
		f.refresh = func(g domain.OAuthGrant) (domain.OAuthTokens, error) {
			cancel()
			return refresh(g)
		}
	})
	h.clock.Advance(55 * time.Minute)
	core.RefresherRound(ctx, h.refresher)
	if _, g := h.grant(t, token); g.Refresh.Reveal() != refreshTwo {
		t.Errorf("after a shutdown mid-refresh the grant's refresh token is %q, want the rotated %q", g.Refresh.Reveal(), refreshTwo)
	}
}

// TestRefresherForgetsRevokedBackoff: a grant revoked while it backed off
// leaves no backoff behind, so a later grant backing off makes the
// refresher wait for that one, not poll every second.
func TestRefresherForgetsRevokedBackoff(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	first := h.pairWithOAuth(t).Token.ID
	h.auth.set(func(f *fakeAuth) {
		f.refresh = func(domain.OAuthGrant) (domain.OAuthTokens, error) {
			return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errors.New("dial tcp: connection refused")}
		}
	})
	h.clock.Advance(55 * time.Minute)
	h.round(t)
	if err := h.oAccess.RevokeToken(t.Context(), h.operator, first); err != nil {
		t.Fatalf("RevokeToken: %v", err)
	}
	h.clock.Advance(2 * time.Minute)
	h.pairWithOAuth(t)
	h.clock.Advance(55 * time.Minute)

	if wait := h.round(t); wait != 30*time.Second {
		t.Errorf("with the second grant backing off for a minute the refresher waits %s, want 30s", wait)
	}
	if got := len(h.refreshes()); got != 2 {
		t.Errorf("%d refreshes, want one per grant", got)
	}
}

// TestRefresherRuns: Run refreshes a due grant at once, and returns when
// its context ends.
func TestRefresherRuns(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	h.pairWithOAuth(t)
	h.clock.Advance(55 * time.Minute)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		h.refresher.Run(ctx)
		close(done)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for len(h.refreshes()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if len(h.refreshes()) != 1 {
		t.Errorf("Run refreshed %q, want the due grant", h.refreshes())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run didn't return after its context ended")
	}
}
