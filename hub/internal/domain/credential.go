package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/koopla-dev/koopla/spec/validate"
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
	// TokenCI is a CI token: it checks one app's contract and does nothing
	// else (ADR-0021 §3).
	TokenCI TokenKind = "ci"
	// TokenMember is a member's token: a person's own credential, which
	// signs the dashboard in and works as a bearer token within their role
	// (ADR-0038 §2).
	TokenMember TokenKind = "member"
	// TokenLink is a link's token: a local hub acts with it for the apps
	// its link's name owns (ADR-0035 §4).
	TokenLink TokenKind = "link"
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
	// App and Scopes are set for app and CI tokens only. A CI token's
	// scopes are always CIScopes.
	App    AppID
	Scopes []Scope
	// Link is set for link tokens only. Their scopes are always
	// LinkScopes, which Principal gives them.
	Link LinkName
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
	// Member is the member a member token belongs to; empty for every
	// other kind.
	Member MemberID
	// Parent is the token that signed a session in: the operator token or a
	// member token. Empty for every other kind. Authenticate follows it on
	// every request, so revoking the parent ends the session.
	Parent TokenID
}

// Active reports whether the token still authenticates at now.
func (t Token) Active(now time.Time) bool {
	return t.RevokedAt.IsZero() && (t.ExpiresAt.IsZero() || now.Before(t.ExpiresAt))
}

// Serves reports whether the token lets the hub call its app at now: an
// active app token with actions:serve (ADR-0007 §7).
func (t Token) Serves(now time.Time) bool {
	return t.Kind == TokenApp && t.Active(now) && slices.Contains(t.Scopes, ScopeActionsServe)
}

// Listed reports whether the token is one GET /api/v1/tokens lists and
// DELETE /api/v1/tokens/{id} revokes: an app or CI token, which the
// operator manages one by one. Operator tokens and sessions are not.
func (t Token) Listed() bool { return t.Kind == TokenApp || t.Kind == TokenCI }

// Principal returns who a request authenticated with the token acts for.
// Operator tokens and sessions act for the operator; a CI token is a
// PrincipalCI, which never acts for its app.
func (t Token) Principal() Principal {
	switch t.Kind {
	case TokenOperator, TokenSession:
		return Principal{Kind: PrincipalOperator, Token: t.ID}
	case TokenApp:
		return Principal{Kind: PrincipalApp, App: t.App, Scopes: t.Scopes, Token: t.ID}
	case TokenCI:
		return Principal{Kind: PrincipalCI, App: t.App, Scopes: t.Scopes, Token: t.ID}
	case TokenMember:
		// A member's role is the member's, which Authenticate reads: the
		// token alone allows nothing.
		return Principal{}
	case TokenLink:
		return Principal{Kind: PrincipalLink, Link: t.Link, Scopes: LinkScopes(), Token: t.ID}
	default:
		return Principal{}
	}
}

// SecretBytes is how many random bytes a token's secret holds.
const SecretBytes = 32

// TokenSecret is a new token's secret with what the hub stores of it.
type TokenSecret struct {
	// Text is the secret itself, returned once and never stored.
	Text   string
	Hash   string
	Prefix string
}

// NewSecret makes a secret of kind from random bytes: the kind's prefix and
// 64 lowercase hex characters (ADR-0007 §2).
func NewSecret(kind TokenKind, random [SecretBytes]byte) TokenSecret {
	prefix := secretPrefix(kind)
	digits := hex.EncodeToString(random[:])
	text := prefix + digits
	return TokenSecret{Text: text, Hash: HashSecret(text), Prefix: prefix + digits[:4]}
}

func secretPrefix(kind TokenKind) string {
	switch kind {
	case TokenOperator:
		return "kpl_op_"
	case TokenSession:
		return "kpl_sess_"
	case TokenApp:
		return "kpl_live_"
	case TokenCI:
		return "kpl_ci_"
	case TokenMember:
		return "kpl_mem_"
	case TokenLink:
		return "kpl_hub_"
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

// PairingCode is a stored one-time code an app exchanges for a token, or a
// local hub for a link (ADR-0035 §4). The hub keeps only the hash of its
// normalised text.
type PairingCode struct {
	ID PairingCodeID
	// Hash is HashSecret of the 6 normalised characters.
	Hash string
	// Scopes are what the token it is exchanged for gets, sorted. Empty for
	// a link code.
	Scopes []Scope
	// Link is the link a link code makes, and empty for an app's code.
	Link      LinkName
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

// TokenRequest asks for a new token: today a CI token for one app, the
// body of POST /api/v1/tokens (ADR-0021 §3).
type TokenRequest struct {
	Kind TokenKind
	App  AppID
}

// InvalidTokenRequestError reports a token request that breaks
// TokenRequest in hub-api.schema.json.
type InvalidTokenRequestError struct {
	Problems []validate.Problem
}

func (e *InvalidTokenRequestError) Error() string {
	return "token request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrTokenRequestNotJSON is returned when a token request is not one JSON
// value. Errors that match it also match validate.ErrNotJSON.
var ErrTokenRequestNotJSON = errors.New("the token request is not JSON")

// ParseTokenRequest checks a token request against TokenRequest in
// hub-api.schema.json and decodes it. It returns an
// *InvalidTokenRequestError, or an error matching ErrTokenRequestNotJSON.
func ParseTokenRequest(doc []byte) (TokenRequest, error) {
	if err := validate.HubAPI("TokenRequest", doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return TokenRequest{}, &InvalidTokenRequestError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return TokenRequest{}, fmt.Errorf("%w: %w", ErrTokenRequestNotJSON, err)
		default:
			return TokenRequest{}, fmt.Errorf("check the token request: %w", err)
		}
	}
	var d struct {
		Kind string `json:"kind"`
		App  string `json:"app"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return TokenRequest{}, fmt.Errorf("decode the token request: %w", err)
	}
	return TokenRequest{Kind: TokenKind(d.Kind), App: AppID(d.App)}, nil
}
