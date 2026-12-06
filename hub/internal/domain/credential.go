package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
	"unicode"
)

// Lifetimes of credentials (ADR-0007 §2, §4).
const (
	// PairingCodeLifetime is how long a pairing code works.
	PairingCodeLifetime = 10 * time.Minute
	// PairingCodeRetention is how long a code is kept after it expires, so a
	// late exchange learns why it failed.
	PairingCodeRetention = 24 * time.Hour
	// SessionLifetime is how long a dashboard session lasts.
	SessionLifetime = 30 * 24 * time.Hour
)

// TokenKind is the kind of a stored bearer credential.
type TokenKind string

// The kinds of token.
const (
	TokenOperator TokenKind = "operator"
	TokenSession  TokenKind = "session"
	TokenApp      TokenKind = "app"
)

// TokenID names a token in the API: "tok_" and 16 hex characters. It is
// never the secret.
type TokenID string

// Token is a stored credential. The hub keeps only its secret's hash.
type Token struct {
	ID   TokenID
	Kind TokenKind
	// Hash is HashSecret of the secret.
	Hash string
	// App and Scopes are set for app tokens only.
	App    AppID
	Scopes []Scope
	// Prefix is the kind's prefix and the secret's first 4 hex characters,
	// such as "kpl_live_3f9a", shown in lists.
	Prefix    string
	CreatedAt time.Time
	// ExpiresAt is set for sessions only; zero means never.
	ExpiresAt time.Time
	// LastUsedAt is zero until the token authenticates a request.
	LastUsedAt time.Time
	// RevokedAt is zero while the token has not been revoked.
	RevokedAt time.Time
}

// Active reports whether the token still authenticates at now.
func (t Token) Active(now time.Time) bool {
	return t.RevokedAt.IsZero() && (t.ExpiresAt.IsZero() || now.Before(t.ExpiresAt))
}

// Principal returns who a request authenticated with the token acts for.
// Operator tokens and sessions act for the operator.
func (t Token) Principal() Principal {
	switch t.Kind {
	case TokenOperator, TokenSession:
		return Principal{Kind: PrincipalOperator, Token: t.ID}
	case TokenApp:
		return Principal{Kind: PrincipalApp, App: t.App, Scopes: t.Scopes, Token: t.ID}
	default:
		return Principal{}
	}
}

// SecretBytes is how many random bytes a token's secret holds.
const SecretBytes = 32

// Secret is a new token's secret with what the hub stores of it.
type Secret struct {
	// Text is the secret itself, returned once and never stored.
	Text   string
	Hash   string
	Prefix string
}

// NewSecret makes a secret of kind from random bytes: the kind's prefix and
// 64 lowercase hex characters (ADR-0007 §2).
func NewSecret(kind TokenKind, random [SecretBytes]byte) Secret {
	prefix := secretPrefix(kind)
	digits := hex.EncodeToString(random[:])
	text := prefix + digits
	return Secret{Text: text, Hash: HashSecret(text), Prefix: prefix + digits[:4]}
}

func secretPrefix(kind TokenKind) string {
	switch kind {
	case TokenOperator:
		return "kpl_op_"
	case TokenSession:
		return "kpl_sess_"
	case TokenApp:
		return "kpl_live_"
	default:
		return "kpl_"
	}
}

// HashSecret returns how the hub stores a secret: "sha256:" and the hex
// SHA-256 of its text.
func HashSecret(text string) string {
	sum := sha256.Sum256([]byte(text))
	return "sha256:" + hex.EncodeToString(sum[:])
}

// IDBytes is how many random bytes an id holds.
const IDBytes = 8

// NewTokenID makes a token id from random bytes.
func NewTokenID(random [IDBytes]byte) TokenID {
	return TokenID("tok_" + hex.EncodeToString(random[:]))
}

// PairingCodeID names a pairing code in the API: "pc_" and 16 hex
// characters. It is never the code.
type PairingCodeID string

// NewPairingCodeID makes a pairing code id from random bytes.
func NewPairingCodeID(random [IDBytes]byte) PairingCodeID {
	return PairingCodeID("pc_" + hex.EncodeToString(random[:]))
}

// PairingCodeStatus is where a pairing code is in its life.
type PairingCodeStatus string

// The states of a pairing code.
const (
	PairingCodeActive  PairingCodeStatus = "active"
	PairingCodeUsed    PairingCodeStatus = "used"
	PairingCodeExpired PairingCodeStatus = "expired"
)

// PairingCode is a stored one-time code an app exchanges for a token. The
// hub keeps only the hash of its normalised text.
type PairingCode struct {
	ID PairingCodeID
	// Hash is HashSecret of the 6 normalised characters.
	Hash string
	// Scopes are what the token it is exchanged for gets, sorted.
	Scopes    []Scope
	CreatedAt time.Time
	ExpiresAt time.Time
	// UsedAt and Token are set together when the code is exchanged.
	UsedAt time.Time
	Token  TokenID
	// App is the app the code paired, read from its token. Stores derive it;
	// it is empty until the code is used.
	App AppID
}

// Status returns the code's state at now. A used code stays used after it
// expires.
func (c PairingCode) Status(now time.Time) PairingCodeStatus {
	switch {
	case !c.UsedAt.IsZero():
		return PairingCodeUsed
	case !now.Before(c.ExpiresAt):
		return PairingCodeExpired
	default:
		return PairingCodeActive
	}
}

// pairingCodeAlphabet leaves out 0, O, 1, I and L, so a code read aloud or
// typed by hand stays unambiguous.
const pairingCodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

const (
	pairingCodeLength = 6
	pairingCodePrefix = "KPL"
	// acceptBelow is the largest multiple of the alphabet's length that fits
	// in a byte. Bytes at or above it are dropped, so every character is
	// equally likely.
	acceptBelow = 256 / len(pairingCodeAlphabet) * len(pairingCodeAlphabet)
)

// NewPairingCodeText draws a code's 6 normalised characters from random
// bytes. ok is false when the bytes run out first; 32 bytes almost never do.
func NewPairingCodeText(random []byte) (code string, ok bool) {
	var b strings.Builder
	for _, r := range random {
		if int(r) >= acceptBelow {
			continue
		}
		b.WriteByte(pairingCodeAlphabet[int(r)%len(pairingCodeAlphabet)])
		if b.Len() == pairingCodeLength {
			return b.String(), true
		}
	}
	return "", false
}

// FormatPairingCode returns a normalised code as people see it:
// "KPL-7Q4-M2X".
func FormatPairingCode(code string) string {
	return pairingCodePrefix + "-" + code[:3] + "-" + code[3:]
}

// NormalizePairingCode reads a code as people type it: in any case, with or
// without spaces and hyphens, with or without "KPL". It returns the 6
// characters, or ErrPairingCodeInvalid.
func NormalizePairingCode(input string) (string, error) {
	code := strings.Map(func(r rune) rune {
		if r == '-' || unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToUpper(r)
	}, input)
	if len(code) == len(pairingCodePrefix)+pairingCodeLength {
		code = strings.TrimPrefix(code, pairingCodePrefix)
	}
	if len(code) != pairingCodeLength || strings.ContainsFunc(code, func(r rune) bool {
		return !strings.ContainsRune(pairingCodeAlphabet, r)
	}) {
		return "", ErrPairingCodeInvalid
	}
	return code, nil
}
