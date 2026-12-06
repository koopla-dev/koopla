package core_test

import (
	"errors"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestEnsureCallKey(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	first, err := h.access.EnsureCallKey(ctx)
	if err != nil {
		t.Fatalf("EnsureCallKey on a new store: %v", err)
	}
	if first.Secret.String() == "" || !first.CreatedAt.Equal(h.clock.Now()) {
		t.Errorf("EnsureCallKey = %s at %s, want a key created now", first.Public().Key, first.CreatedAt)
	}

	// The next start keeps the key, so apps keep verifying.
	h.clock.Advance(domain.SessionLifetime)
	again, err := h.access.EnsureCallKey(ctx)
	if err != nil {
		t.Fatalf("EnsureCallKey again: %v", err)
	}
	if again.Secret.String() != first.Secret.String() || !again.CreatedAt.Equal(first.CreatedAt) {
		t.Errorf("EnsureCallKey made a new key on the second start")
	}

	keys, err := h.access.CallKeys(ctx, h.operator)
	if err != nil {
		t.Fatalf("CallKeys: %v", err)
	}
	if len(keys) != 1 || keys[0].Key.String() != first.Public().Key.String() {
		t.Errorf("CallKeys = %v, want only the key EnsureCallKey made", keys)
	}
}

func TestCallKeysForAnyCredential(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()
	key, err := h.access.EnsureCallKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := h.access.Pair(ctx, h.code(t), manifest("1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	app, err := h.access.Authenticate(ctx, paired.Secret)
	if err != nil {
		t.Fatal(err)
	}
	// An app token with no scopes still reads the keys: it needs them to
	// check the calls it receives.
	app.Scopes = nil

	for name, who := range map[string]domain.Principal{"the operator": h.operator, "an app": app} {
		keys, err := h.access.CallKeys(ctx, who)
		if err != nil || len(keys) != 1 || keys[0].Key.String() != key.Public().Key.String() {
			t.Errorf("CallKeys as %s = %v, %v; want the hub's key", name, keys, err)
		}
	}
	if _, err := h.access.CallKeys(ctx, domain.Principal{}); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("CallKeys with no principal = %v, want ErrUnauthenticated", err)
	}
}
