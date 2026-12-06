package domain_test

import (
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/callsig"
)

func TestCallKeyPublic(t *testing.T) {
	t.Parallel()

	seed := [domain.CallKeySeedBytes]byte{1, 2, 3}
	k := domain.NewCallKey(seed, t0)
	pub := k.Public()
	if want := callsig.NewSecretKey(seed).PublicKey().String(); pub.Key.String() != want {
		t.Errorf("Public().Key = %s, want %s", pub.Key, want)
	}
	if !pub.CreatedAt.Equal(t0) {
		t.Errorf("Public().CreatedAt = %s, want %s", pub.CreatedAt, t0)
	}
}
