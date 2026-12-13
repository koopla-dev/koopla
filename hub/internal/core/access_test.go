package core_test

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

func TestPair(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	created, err := h.access.CreatePairingCode(ctx, h.operator, nil)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	if !strings.HasPrefix(created.Code, "KPL-") || len(created.Code) != len("KPL-7Q4-M2X") {
		t.Errorf("Code = %q, want the form KPL-7Q4-M2X", created.Code)
	}
	if diff := cmp.Diff(domain.DefaultScopes(), created.PairingCode.Scopes); diff != "" {
		t.Errorf("a code with no scopes named grants the default set (-want +got):\n%s", diff)
	}
	if !created.PairingCode.ExpiresAt.Equal(h.clock.Now().Add(10 * time.Minute)) {
		t.Errorf("ExpiresAt = %s, want 10 minutes after %s", created.PairingCode.ExpiresAt, h.clock.Now())
	}

	h.clock.Advance(time.Minute)
	// People type codes in any case, with or without KPL and hyphens.
	typed := strings.ToLower(strings.TrimPrefix(created.Code, "KPL-"))
	paired, err := h.access.Pair(ctx, typed, manifest("1.2.0", "create_invoice"))
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	if !strings.HasPrefix(paired.Secret, "kpl_live_") || len(paired.Secret) != len("kpl_live_")+64 {
		t.Errorf("Secret = %q, want kpl_live_ and 64 hex characters", paired.Secret)
	}
	tok := paired.Token
	if tok.App != "invoicer" || tok.Kind != domain.TokenApp || tok.Prefix != paired.Secret[:len("kpl_live_")+4] ||
		!tok.CreatedAt.Equal(h.clock.Now()) || !tok.LastUsedAt.IsZero() {
		t.Errorf("Token = %+v", tok)
	}
	if strings.Contains(tok.Hash, paired.Secret) || tok.Hash != domain.HashSecret(paired.Secret) {
		t.Errorf("Token.Hash = %q, want the secret's hash", tok.Hash)
	}
	if !paired.Published.Created || paired.Published.Record.Version.String() != "1.2.0" {
		t.Errorf("Published = %+v, want invoicer 1.2.0 created", paired.Published)
	}

	// The token authenticates as the app, with the code's scopes.
	who, err := h.access.Authenticate(ctx, paired.Secret)
	if err != nil {
		t.Fatalf("Authenticate: %v", err)
	}
	want := domain.Principal{Kind: domain.PrincipalApp, App: "invoicer", Scopes: domain.DefaultScopes(), Token: tok.ID}
	if diff := cmp.Diff(want, who); diff != "" {
		t.Errorf("Principal mismatch (-want +got):\n%s", diff)
	}

	// The code now reports who used it.
	status, err := h.access.PairingCode(ctx, h.operator, created.PairingCode.ID)
	if err != nil {
		t.Fatal(err)
	}
	if code := status.Code; status.Status != domain.PairingCodeUsed || code.Token != tok.ID || code.App != "invoicer" ||
		!code.UsedAt.Equal(h.clock.Now()) {
		t.Errorf("PairingCode after the exchange = %+v", status)
	}
}

// TestAccessPublishesTopics checks that each use case that changes a list
// tells the feed after it commits, and that a refused one tells it nothing
// (ADR-0008 §3).
func TestAccessPublishesTopics(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	sub := h.feed.Subscribe(ctx)
	topics := func(t *testing.T, after string, want ...core.Topic) {
		t.Helper()
		got := sub.Take()
		if len(want) == 0 && len(got) == 0 {
			return
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("after %s, topics (-want +got):\n%s", after, diff)
		}
	}

	code := h.code(t)
	topics(t, "creating a code", core.TopicAudit, core.TopicPairingCodes)

	if _, err := h.access.Pair(ctx, "KPL-NOT-ACO", manifest("1.0.0")); err == nil {
		t.Fatal("Pair with an unknown code succeeded")
	}
	topics(t, "a refused pairing")

	paired, err := h.access.Pair(ctx, code, manifest("1.0.0"))
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	topics(t, "a pairing", core.TopicApps, core.TopicAudit, core.TopicPairingCodes, core.TopicTokens)

	// The first use writes lastUsedAt, which the token list shows. Uses within
	// a minute write nothing, so they publish nothing.
	if _, err := h.access.Authenticate(ctx, paired.Secret); err != nil {
		t.Fatal(err)
	}
	topics(t, "the token's first use", core.TopicTokens)
	if _, err := h.access.Authenticate(ctx, paired.Secret); err != nil {
		t.Fatal(err)
	}
	topics(t, "a second use within a minute")

	// The operator's own token is not in the list.
	h.clock.Advance(2 * time.Minute)
	if _, err := h.access.Authenticate(ctx, h.secret); err != nil {
		t.Fatal(err)
	}
	topics(t, "the operator token's use")

	if err := h.access.RevokeToken(ctx, h.operator, paired.Token.ID); err != nil {
		t.Fatal(err)
	}
	topics(t, "revoking", core.TopicAudit, core.TopicTokens)
	if err := h.access.RevokeToken(ctx, h.operator, paired.Token.ID); err != nil {
		t.Fatal(err)
	}
	topics(t, "revoking again, which changes nothing")

	if _, err := h.access.CreateToken(ctx, h.operator, domain.TokenRequest{Kind: domain.TokenCI, App: "invoicer"}); err != nil {
		t.Fatal(err)
	}
	topics(t, "creating a CI token", core.TopicAudit, core.TopicTokens)
}

func TestPairRejectsDeadCodes(t *testing.T) {
	t.Parallel()

	t.Run("reused", func(t *testing.T) {
		t.Parallel()
		h := newHub(t)
		code := h.code(t)
		if _, err := h.access.Pair(t.Context(), code, manifest("1.0.0")); err != nil {
			t.Fatal(err)
		}
		_, err := h.access.Pair(t.Context(), code, manifest("1.0.0"))
		if !errors.Is(err, domain.ErrPairingCodeUsed) {
			t.Errorf("second exchange error = %v, want ErrPairingCodeUsed", err)
		}
		// Used wins over expired.
		h.clock.Advance(time.Hour)
		_, err = h.access.Pair(t.Context(), code, manifest("1.0.0"))
		if !errors.Is(err, domain.ErrPairingCodeUsed) {
			t.Errorf("exchange of a used code after it expired: error = %v, want ErrPairingCodeUsed", err)
		}
	})

	t.Run("expired at exactly 10 minutes", func(t *testing.T) {
		t.Parallel()
		h := newHub(t)
		created, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
		if err != nil {
			t.Fatal(err)
		}
		code := created.Code
		h.clock.Advance(domain.PairingCodeLifetime)
		status, err := h.access.PairingCode(t.Context(), h.operator, created.PairingCode.ID)
		if err != nil || status.Status != domain.PairingCodeExpired {
			t.Errorf("PairingCode at 10 minutes = %+v, %v; want expired", status, err)
		}
		_, err = h.access.Pair(t.Context(), code, manifest("1.0.0"))
		if !errors.Is(err, domain.ErrPairingCodeExpired) {
			t.Errorf("error = %v, want ErrPairingCodeExpired", err)
		}
	})

	t.Run("works just before it expires", func(t *testing.T) {
		t.Parallel()
		h := newHub(t)
		code := h.code(t)
		h.clock.Advance(domain.PairingCodeLifetime - time.Millisecond)
		if _, err := h.access.Pair(t.Context(), code, manifest("1.0.0")); err != nil {
			t.Errorf("Pair: %v", err)
		}
	})

	t.Run("unknown and malformed", func(t *testing.T) {
		t.Parallel()
		h := newHub(t)
		for _, code := range []string{"KPL-AAA-AAA", "nonsense", ""} {
			_, err := h.access.Pair(t.Context(), code, manifest("1.0.0"))
			if !errors.Is(err, domain.ErrPairingCodeInvalid) {
				t.Errorf("Pair(%q) error = %v, want ErrPairingCodeInvalid", code, err)
			}
		}
	})

	t.Run("expired codes are deleted a day after they expire", func(t *testing.T) {
		t.Parallel()
		h := newHub(t)
		code := h.code(t)
		h.clock.Advance(domain.PairingCodeLifetime + domain.PairingCodeRetention + time.Millisecond)
		h.code(t) // creating a code deletes the old ones
		_, err := h.access.Pair(t.Context(), code, manifest("1.0.0"))
		if !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Errorf("error = %v, want ErrPairingCodeInvalid once the code is gone", err)
		}
	})
}

func TestPairConcurrentExchangesOneWins(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	code := h.code(t)

	const n = 8
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for range n {
		wg.Go(func() {
			_, err := h.access.Pair(t.Context(), code, manifest("1.0.0"))
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	wins := 0
	for err := range errs {
		switch {
		case err == nil:
			wins++
		case !errors.Is(err, domain.ErrPairingCodeUsed):
			t.Errorf("a losing exchange: %v, want ErrPairingCodeUsed", err)
		}
	}
	if wins != 1 {
		t.Errorf("%d exchanges won, want exactly 1", wins)
	}
}

func TestPairFailureKeepsCodeActive(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	code := h.code(t)

	// Another hub user already published invoicer 1.0.0 with other actions.
	if _, err := h.registry.Publish(ctx, h.operator, manifest("1.0.0", "void_invoice")); err != nil {
		t.Fatal(err)
	}

	_, err := h.access.Pair(ctx, code, []byte(`{"koopla":"0.1"}`))
	var invalid *domain.InvalidManifestError
	if !errors.As(err, &invalid) {
		t.Errorf("Pair(invalid manifest) error = %v, want *domain.InvalidManifestError", err)
	}
	_, err = h.access.Pair(ctx, code, []byte(`{`))
	if !errors.Is(err, domain.ErrNotJSON) {
		t.Errorf("Pair(not JSON) error = %v, want ErrNotJSON", err)
	}
	_, err = h.access.Pair(ctx, code, manifest("1.0.0", "create_invoice"))
	var conflict *domain.VersionConflictError
	if !errors.As(err, &conflict) {
		t.Errorf("Pair(version conflict) error = %v, want *domain.VersionConflictError", err)
	}

	// The developer fixes koopla.json and pairs again with the same code.
	if _, err := h.access.Pair(ctx, code, manifest("1.1.0", "create_invoice")); err != nil {
		t.Errorf("Pair after the failures: %v; the code must still be active", err)
	}
}

func TestPairChecksDeclaredScopes(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	created, err := h.access.CreatePairingCode(ctx, h.operator, []string{"events:publish", "contracts:publish"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = h.access.Pair(ctx, created.Code, manifest("1.0.0", "create_invoice"))
	var forbidden *domain.ForbiddenError
	if !errors.As(err, &forbidden) || forbidden.Scope != domain.ScopeActionsServe {
		t.Fatalf("Pair of a manifest with actions on a code without actions:serve: error = %v, want ForbiddenError{actions:serve}", err)
	}
	// A manifest that declares no actions pairs.
	if _, err := h.access.Pair(ctx, created.Code, manifest("1.0.0")); err != nil {
		t.Errorf("Pair: %v", err)
	}
}

func TestRepairingAddsAToken(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	first, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(time.Second)
	second, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatalf("re-pairing the same app: %v", err)
	}
	for _, secret := range []string{first.Secret, second.Secret} {
		if _, err := h.access.Authenticate(ctx, secret); err != nil {
			t.Errorf("Authenticate: %v; older tokens stay valid until revoked", err)
		}
	}
	tokens, err := h.access.Tokens(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(tokens) != 2 || tokens[0].ID != second.Token.ID || tokens[1].ID != first.Token.ID {
		t.Errorf("Tokens = %+v, want both, newest first", tokens)
	}
}

func TestCreatePairingCodeScopes(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	if _, err := h.registry.Publish(ctx, h.operator, manifest("1.0.0")); err != nil {
		t.Fatal(err)
	}

	created, err := h.access.CreatePairingCode(ctx, h.operator, []string{"events:publish", "actions:call:invoicer", "events:publish", "contracts:check"})
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	want := []domain.Scope{"actions:call:invoicer", "contracts:check", "events:publish"}
	if diff := cmp.Diff(want, created.PairingCode.Scopes); diff != "" {
		t.Errorf("Scopes are sorted and deduplicated (-want +got):\n%s", diff)
	}

	for _, scope := range []string{"events:subscribe:invoicer", "admin", "actions:call:nope"} {
		_, err := h.access.CreatePairingCode(ctx, h.operator, []string{"actions:serve", scope})
		var invalid *domain.InvalidScopeError
		if !errors.As(err, &invalid) || invalid.Scope != scope {
			t.Errorf("CreatePairingCode(%q) error = %v, want InvalidScopeError{%q}", scope, err, scope)
		}
	}
}

func TestAccessNeedsTheOperator(t *testing.T) {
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

	for _, who := range []domain.Principal{app, {}} {
		_, err := h.access.CreatePairingCode(ctx, who, nil)
		wantForbidden(t, "CreatePairingCode", err)
		_, err = h.access.PairingCode(ctx, who, "pc_0000000000000000")
		wantForbidden(t, "PairingCode", err)
		_, err = h.access.Tokens(ctx, who)
		wantForbidden(t, "Tokens", err)
		wantForbidden(t, "RevokeToken", h.access.RevokeToken(ctx, who, paired.Token.ID))
		_, _, err = h.access.SignIn(ctx, who)
		wantForbidden(t, "SignIn", err)
	}
}

func TestRevokeToken(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	paired, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatal(err)
	}

	if err := h.access.RevokeToken(ctx, h.operator, paired.Token.ID); err != nil {
		t.Fatalf("RevokeToken: %v", err)
	}
	if _, err := h.access.Authenticate(ctx, paired.Secret); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate after revoking: error = %v, want ErrUnauthenticated", err)
	}
	if err := h.access.RevokeToken(ctx, h.operator, paired.Token.ID); err != nil {
		t.Errorf("revoking twice: %v, want no error", err)
	}
	tokens, err := h.access.Tokens(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(tokens) != 0 {
		t.Errorf("Tokens lists %d tokens, want none: revoked tokens are never listed", len(tokens))
	}

	var notFound *domain.TokenNotFoundError
	err = h.access.RevokeToken(ctx, h.operator, "tok_nope")
	if !errors.As(err, &notFound) || notFound.ID != "tok_nope" {
		t.Errorf("RevokeToken(unknown) error = %v, want TokenNotFoundError", err)
	}
	// Operator and session tokens are not app tokens: the API can't revoke them.
	err = h.access.RevokeToken(ctx, h.operator, h.operator.Token)
	if !errors.As(err, &notFound) {
		t.Errorf("RevokeToken(the operator token) error = %v, want TokenNotFoundError", err)
	}
}

func TestAuthenticate(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	for _, secret := range []string{"", "kpl_live_nope", "Bearer x", h.secret + " "} {
		if _, err := h.access.Authenticate(ctx, secret); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Authenticate(%q) error = %v, want ErrUnauthenticated", secret, err)
		}
	}
	if h.operator.Kind != domain.PrincipalOperator || h.operator.Token == "" {
		t.Errorf("the operator token authenticates as %+v", h.operator)
	}
}

func TestLastUsedAtWrittenAtMostOnceAMinute(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	paired, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	lastUsed := func() time.Time {
		t.Helper()
		tokens, err := h.access.Tokens(ctx, h.operator)
		if err != nil {
			t.Fatal(err)
		}
		return tokens[0].LastUsedAt
	}
	use := func() {
		t.Helper()
		if _, err := h.access.Authenticate(ctx, paired.Secret); err != nil {
			t.Fatal(err)
		}
	}

	first := h.clock.Now()
	use()
	if got := lastUsed(); !got.Equal(first) {
		t.Errorf("LastUsedAt after the first use = %s, want %s", got, first)
	}
	h.clock.Advance(time.Minute)
	use()
	if got := lastUsed(); !got.Equal(first) {
		t.Errorf("LastUsedAt a minute later = %s, want %s: written at most once a minute", got, first)
	}
	h.clock.Advance(time.Millisecond)
	use()
	if got := lastUsed(); !got.Equal(h.clock.Now()) {
		t.Errorf("LastUsedAt over a minute later = %s, want %s", got, h.clock.Now())
	}
}

func TestOperatorBootstrapAndReset(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	if !strings.HasPrefix(h.secret, "kpl_op_") || len(h.secret) != len("kpl_op_")+64 {
		t.Errorf("operator secret = %q, want kpl_op_ and 64 hex characters", h.secret)
	}
	again, created, err := h.access.EnsureOperator(ctx)
	if err != nil || created || again != "" {
		t.Errorf("EnsureOperator with an operator token = %q, %t, %v; want nothing created", again, created, err)
	}

	session, expires, err := h.access.SignIn(ctx, h.operator)
	if err != nil {
		t.Fatalf("SignIn: %v", err)
	}
	if !strings.HasPrefix(session, "kpl_sess_") || !expires.Equal(h.clock.Now().Add(domain.SessionLifetime)) {
		t.Errorf("SignIn = %q expiring %s", session, expires)
	}

	fresh, err := h.access.ResetOperator(ctx)
	if err != nil {
		t.Fatalf("ResetOperator: %v", err)
	}
	if fresh == h.secret {
		t.Error("ResetOperator returned the old token")
	}
	for name, secret := range map[string]string{"the old operator token": h.secret, "a session": session} {
		if _, err := h.access.Authenticate(ctx, secret); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("%s after a reset: error = %v, want ErrUnauthenticated", name, err)
		}
	}
	who, err := h.access.Authenticate(ctx, fresh)
	if err != nil || who.Kind != domain.PrincipalOperator {
		t.Errorf("the new operator token = %+v, %v", who, err)
	}
	if _, created, _ := h.access.EnsureOperator(ctx); created {
		t.Error("EnsureOperator created a token after a reset")
	}
}

func TestSessions(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	session, _, err := h.access.SignIn(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	who, err := h.access.Authenticate(ctx, session)
	if err != nil || who.Kind != domain.PrincipalOperator {
		t.Fatalf("a session authenticates as %+v, %v; want the operator", who, err)
	}
	// Only the operator token signs in: a session can't extend itself.
	_, _, err = h.access.SignIn(ctx, who)
	wantForbidden(t, "SignIn with a session", err)

	// Signing out with the operator token changes nothing.
	if err := h.access.SignOut(ctx, h.operator); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, h.secret); err != nil {
		t.Errorf("the operator token after SignOut: %v", err)
	}
	if err := h.access.SignOut(ctx, who); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, session); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("a session after SignOut: error = %v, want ErrUnauthenticated", err)
	}

	expiring, _, err := h.access.SignIn(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(domain.SessionLifetime)
	if _, err := h.access.Authenticate(ctx, expiring); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("a session at its expiry: error = %v, want ErrUnauthenticated", err)
	}
}

func TestPairAttemptLimit(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	good := h.code(t)

	for i := range 10 {
		if _, err := h.access.Pair(ctx, "KPL-AAA-AAA", manifest("1.0.0")); !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Fatalf("failure %d: error = %v, want ErrPairingCodeInvalid", i+1, err)
		}
	}
	// The budget is empty: even the right code is refused.
	_, err := h.access.Pair(ctx, good, manifest("1.0.0"))
	var tooMany *domain.TooManyAttemptsError
	if !errors.As(err, &tooMany) {
		t.Fatalf("11th exchange error = %v, want *domain.TooManyAttemptsError", err)
	}
	if tooMany.RetryAfter != 6*time.Second {
		t.Errorf("RetryAfter = %s, want 6s", tooMany.RetryAfter)
	}

	h.clock.Advance(2 * time.Second)
	_, err = h.access.Pair(ctx, good, manifest("1.0.0"))
	if !errors.As(err, &tooMany) || tooMany.RetryAfter != 4*time.Second {
		t.Errorf("2s later: error = %v, want TooManyAttemptsError{4s}", err)
	}

	// One attempt comes back every 6 seconds.
	h.clock.Advance(4 * time.Second)
	if _, err := h.access.Pair(ctx, good, manifest("1.0.0")); err != nil {
		t.Errorf("Pair after the budget refilled by one: %v", err)
	}
	// A success spends nothing, so one failure is left, and then none.
	if _, err := h.access.Pair(ctx, "KPL-AAA-AAA", manifest("1.0.0")); !errors.Is(err, domain.ErrPairingCodeInvalid) {
		t.Errorf("error = %v, want ErrPairingCodeInvalid", err)
	}
	if _, err := h.access.Pair(ctx, "KPL-AAA-AAA", manifest("1.0.0")); !errors.As(err, &tooMany) {
		t.Errorf("error = %v, want TooManyAttemptsError", err)
	}

	// A full minute refills it completely.
	h.clock.Advance(time.Minute)
	for i := range 10 {
		if _, err := h.access.Pair(ctx, "KPL-AAA-AAA", manifest("1.0.0")); !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Fatalf("after a minute, failure %d: error = %v, want ErrPairingCodeInvalid", i+1, err)
		}
	}
}

func TestPairFailuresThatDoNotSpendAttempts(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	code := h.code(t)

	for range 20 {
		if _, err := h.access.Pair(ctx, code, []byte(`{`)); !errors.Is(err, domain.ErrNotJSON) {
			t.Fatalf("error = %v, want ErrNotJSON", err)
		}
	}
	if _, err := h.access.Pair(ctx, code, manifest("1.0.0")); err != nil {
		t.Errorf("Pair after 20 invalid manifests: %v; only code failures spend attempts", err)
	}
}

// hub is a Registry and an Access on one SQLite store, with a fake clock,
// deterministic random bytes and a bootstrapped operator.
type hub struct {
	registry *core.Registry
	access   *core.Access
	feed     *core.Feed
	clock    *clock
	store    *sqlite.Store // for tests that read what a use case stored
	secret   string        // the operator token
	operator domain.Principal
}

func newHub(t *testing.T) *hub {
	t.Helper()
	store, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	c := &clock{now: t0}
	feed := core.NewFeed()
	h := &hub{
		registry: core.NewRegistry(store, feed, c.Now, streamRandom(1), core.Hooks{}),
		access:   core.NewAccess(store, feed, c.Now, &counterRandom{}, core.Hooks{}, testSealingKey),
		feed:     feed,
		clock:    c,
		store:    store,
	}
	var created bool
	h.secret, created, err = h.access.EnsureOperator(t.Context())
	if err != nil || !created {
		t.Fatalf("EnsureOperator on a new store = %t, %v", created, err)
	}
	h.operator, err = h.access.Authenticate(t.Context(), h.secret)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

// code creates a pairing code with the default scopes.
func (h *hub) code(t *testing.T) string {
	t.Helper()
	created, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	return created.Code
}

// counterRandom is a deterministic stand-in for crypto/rand: SHA-256 of a
// counter, so every read differs and tests are repeatable.
type counterRandom struct {
	mu sync.Mutex
	n  uint64
}

// streamRandom is a counterRandom whose counter starts at stream × 2³², so
// use cases that share a store each draw their own audit entry ids.
func streamRandom(stream uint64) *counterRandom {
	return &counterRandom{n: stream << 32}
}

func (r *counterRandom) Read(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := 0; i < len(p); {
		r.n++
		var counter [8]byte
		binary.LittleEndian.PutUint64(counter[:], r.n)
		sum := sha256.Sum256(counter[:])
		i += copy(p[i:], sum[:])
	}
	return len(p), nil
}

func wantForbidden(t *testing.T, call string, err error) {
	t.Helper()
	var forbidden *domain.ForbiddenError
	if !errors.As(err, &forbidden) {
		t.Errorf("%s error = %v, want *domain.ForbiddenError", call, err)
	}
}
