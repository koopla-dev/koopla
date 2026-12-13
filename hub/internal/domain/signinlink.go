package domain

import (
	"encoding/hex"
	"strings"
	"time"
)

// SignInLinkLifetime is how long a sign-in link works (ADR-0036 §9).
const SignInLinkLifetime = 60 * time.Second

// SignInLinkPrefix starts every sign-in link's secret. Only
// POST /api/v1/session reads a secret with it; no token has it, so nothing
// else accepts one (ADR-0036 §9).
const SignInLinkPrefix = "kpl_link_"

// SignInLink is a stored one-time secret that signs the dashboard in once,
// within SignInLinkLifetime (ADR-0036 §9). The hub keeps only its secret's
// hash.
type SignInLink struct {
	// Hash is HashSecret of the secret.
	Hash      string
	CreatedAt time.Time
	ExpiresAt time.Time
	// UsedAt is zero until the link signs in.
	UsedAt time.Time
}

// NewSignInLink makes a link created at now from random bytes, and returns
// it with its secret: SignInLinkPrefix and 64 lowercase hex characters.
func NewSignInLink(random [SecretBytes]byte, now time.Time) (SignInLink, string) {
	secret := SignInLinkPrefix + hex.EncodeToString(random[:])
	return SignInLink{Hash: HashSecret(secret), CreatedAt: now, ExpiresAt: now.Add(SignInLinkLifetime)}, secret
}

// Usable reports whether the link may sign in at now: it is unused and
// hasn't expired.
func (l SignInLink) Usable(now time.Time) bool {
	return l.UsedAt.IsZero() && now.Before(l.ExpiresAt)
}

// IsSignInLink reports whether a secret is a sign-in link's, by its prefix.
func IsSignInLink(secret string) bool { return strings.HasPrefix(secret, SignInLinkPrefix) }
