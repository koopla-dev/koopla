package domain

import (
	"time"

	"github.com/koopla-dev/koopla/spec/callsig"
)

// CallKeySeedBytes is how many random bytes make a call key.
const CallKeySeedBytes = callsig.SeedSize

// CallKey is the Ed25519 key the hub signs its calls to apps with
// (ADR-0009 §8). It is the one secret the hub stores as it is, because it
// signs with it.
type CallKey struct {
	Secret    callsig.SecretKey
	CreatedAt time.Time
}

// NewCallKey makes a call key from random bytes.
func NewCallKey(seed [CallKeySeedBytes]byte, now time.Time) CallKey {
	return CallKey{Secret: callsig.NewSecretKey(seed), CreatedAt: now}
}

// Public returns the half of the key apps verify calls with.
func (k CallKey) Public() PublicCallKey {
	return PublicCallKey{Key: k.Secret.PublicKey(), CreatedAt: k.CreatedAt}
}

// PublicCallKey is a call key as apps see it: without its secret.
type PublicCallKey struct {
	Key       callsig.PublicKey
	CreatedAt time.Time
}
