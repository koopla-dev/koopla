package domain_test

import (
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestNewSignInLink(t *testing.T) {
	t.Parallel()

	var random [domain.SecretBytes]byte
	for i := range random {
		random[i] = byte(i)
	}
	//nolint:gosec // G101: the secret the test's fixed bytes make, not a credential
	const secret = "kpl_link_000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

	link, got := domain.NewSignInLink(random, t0)
	if got != secret {
		t.Errorf("secret = %q, want %q", got, secret)
	}
	want := domain.SignInLink{Hash: domain.HashSecret(secret), CreatedAt: t0, ExpiresAt: t0.Add(60 * time.Second)}
	if diff := cmp.Diff(want, link); diff != "" {
		t.Errorf("NewSignInLink mismatch (-want +got):\n%s", diff)
	}
	if !domain.IsSignInLink(got) {
		t.Errorf("IsSignInLink(%q) = false", got)
	}
	for _, other := range []string{"", "kpl_op_00", "kpl_sess_00", "kpl_live_00", "kpl_ci_00", "KPL_LINK_00", " kpl_link_00"} {
		if domain.IsSignInLink(other) {
			t.Errorf("IsSignInLink(%q) = true", other)
		}
	}
}

func TestSignInLinkUsable(t *testing.T) {
	t.Parallel()

	link, _ := domain.NewSignInLink([domain.SecretBytes]byte{}, t0)
	for _, tt := range []struct {
		at   time.Time
		want bool
	}{
		{t0, true},
		{t0.Add(domain.SignInLinkLifetime - time.Millisecond), true},
		{t0.Add(domain.SignInLinkLifetime), false},
		{t0.Add(time.Hour), false},
	} {
		if got := link.Usable(tt.at); got != tt.want {
			t.Errorf("Usable at +%s = %t, want %t", tt.at.Sub(t0), got, tt.want)
		}
	}

	link.UsedAt = t0.Add(time.Second)
	if link.Usable(t0.Add(2 * time.Second)) {
		t.Error("a used link is usable")
	}
}
