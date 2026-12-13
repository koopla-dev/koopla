package core_test

import (
	"errors"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

var linkSecret = regexp.MustCompile(`^kpl_link_[0-9a-f]{64}$`)

// TestSignInLink is a link's life (ADR-0036 §9): created by the operator,
// it signs in once, as a session of the operator's.
func TestSignInLink(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	link, expires, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatalf("CreateSignInLink: %v", err)
	}
	if !linkSecret.MatchString(link) || !expires.Equal(h.clock.Now().Add(60*time.Second)) {
		t.Errorf("CreateSignInLink = %q expiring %s, want kpl_link_ and 64 hex characters, 60 s from now", link, expires)
	}

	h.clock.Advance(time.Second)
	session, sessionExpires, err := h.access.SignInWithLink(ctx, link)
	if err != nil {
		t.Fatalf("SignInWithLink: %v", err)
	}
	if !strings.HasPrefix(session, "kpl_sess_") || !sessionExpires.Equal(h.clock.Now().Add(domain.SessionLifetime)) {
		t.Errorf("SignInWithLink = %q expiring %s, want a session for %s", session, sessionExpires, domain.SessionLifetime)
	}
	who, err := h.access.Authenticate(ctx, session)
	if err != nil || who.Kind != domain.PrincipalOperator {
		t.Errorf("the link's session authenticates as %+v, %v; want the operator", who, err)
	}

	// It works once.
	if _, _, err := h.access.SignInWithLink(ctx, link); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("SignInWithLink a second time: error = %v, want ErrUnauthenticated", err)
	}
}

// TestSignInLinkExpires checks the 60 seconds on the hub's clock.
func TestSignInLinkExpires(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	lastMoment, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	late, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(domain.SignInLinkLifetime - time.Millisecond)
	if _, _, err := h.access.SignInWithLink(ctx, lastMoment); err != nil {
		t.Errorf("SignInWithLink a millisecond before expiry: %v", err)
	}
	h.clock.Advance(time.Millisecond)
	if _, _, err := h.access.SignInWithLink(ctx, late); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("SignInWithLink at 60 s: error = %v, want ErrUnauthenticated", err)
	}
}

// TestSignInLinkRefusesOtherSecrets: unknown links, other credentials and
// near misses all fail the same way, without a session.
func TestSignInLinkRefusesOtherSecrets(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	session, _, err := h.access.SignIn(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	link, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}

	for name, secret := range map[string]string{
		"an unknown link":        "kpl_link_" + zeros64,
		"empty":                  "",
		"the operator token":     h.secret,
		"a session":              session,
		"the link's hex alone":   link[len("kpl_link_"):],
		"the link with a space":  link + " ",
		"the link in upper case": "KPL_LINK_" + link[len("kpl_link_"):],
	} {
		if _, _, err := h.access.SignInWithLink(ctx, secret); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("SignInWithLink(%s): error = %v, want ErrUnauthenticated", name, err)
		}
	}
	// None of those spent the link.
	if _, _, err := h.access.SignInWithLink(ctx, link); err != nil {
		t.Errorf("SignInWithLink after the refusals: %v", err)
	}
}

// TestSignInLinkAuthenticatesNothingElse: a link is never a token, used or
// not, so no route that authenticates takes it (ADR-0036 §9).
func TestSignInLinkAuthenticatesNothingElse(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	link, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, link); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(an unused link): error = %v, want ErrUnauthenticated", err)
	}
	if _, _, err := h.access.SignInWithLink(ctx, link); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, link); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(a used link): error = %v, want ErrUnauthenticated", err)
	}
}

// TestCreateSignInLinkNeedsTheOperatorToken: an app, nobody and a session
// are refused, so a session can't extend itself through links.
func TestCreateSignInLinkNeedsTheOperatorToken(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	paired, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	app, err := h.access.Authenticate(ctx, paired.Secret)
	if err != nil {
		t.Fatal(err)
	}
	secret, _, err := h.access.SignIn(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	session, err := h.access.Authenticate(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}

	for name, who := range map[string]domain.Principal{"an app": app, "nobody": {}, "a session": session} {
		_, _, err := h.access.CreateSignInLink(ctx, who)
		wantForbidden(t, "CreateSignInLink as "+name, err)
	}
}

// TestCreateSignInLinkDeletesExpiredLinks: an expired link is gone after the
// next one is created, as expired sessions are after a sign-in.
func TestCreateSignInLinkDeletesExpiredLinks(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	expired, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(30 * time.Second)
	live, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(30*time.Second + time.Millisecond)
	if _, _, err := h.access.CreateSignInLink(ctx, h.operator); err != nil {
		t.Fatal(err)
	}

	if err := lookupLink(t, h, expired); !errors.As(err, new(*domain.SignInLinkNotFoundError)) {
		t.Errorf("the expired link after a new one: error = %v, want it deleted", err)
	}
	if err := lookupLink(t, h, live); err != nil {
		t.Errorf("the live link after a new one: %v, want it kept", err)
	}
}

// TestSignInWithLinkConcurrentlyOneWins: of two redemptions of one link at
// once, exactly one gets a session.
func TestSignInWithLinkConcurrentlyOneWins(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	link, _, err := h.access.CreateSignInLink(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}

	const tries = 8
	errs := make([]error, tries)
	var wg sync.WaitGroup
	for i := range tries {
		wg.Go(func() { _, _, errs[i] = h.access.SignInWithLink(ctx, link) })
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case !errors.Is(err, domain.ErrUnauthenticated):
			t.Errorf("a losing redemption: error = %v, want ErrUnauthenticated", err)
		}
	}
	if won != 1 {
		t.Errorf("%d of %d redemptions signed in, want exactly 1", won, tries)
	}
}

const zeros64 = "0000000000000000000000000000000000000000000000000000000000000000"

// lookupLink reads the stored link of a secret, and returns the store's
// error: a *domain.SignInLinkNotFoundError once it is deleted.
func lookupLink(t *testing.T, h *hub, secret string) error {
	t.Helper()
	return h.store.View(t.Context(), func(tx core.ReadTx) error {
		_, err := tx.SignInLinkByHash(t.Context(), domain.HashSecret(secret))
		return err
	})
}
