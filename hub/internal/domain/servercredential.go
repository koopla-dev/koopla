package domain

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
)

// redacted is what a Secret or a SealingKey prints as, in every form.
const redacted = "[redacted]"

// Secret is a credential the hub presents to someone else, such as an MCP
// server's bearer token (ADR-0030 §10). Every way of printing, logging or
// encoding it gives "[redacted]". Only Reveal gives its value, and only
// SealCredential and the header that carries it call Reveal.
type Secret string

// Reveal returns the secret's value.
func (s Secret) Reveal() string { return string(s) }

// String gives "[redacted]".
func (Secret) String() string { return redacted }

// GoString gives "[redacted]", for %#v.
func (Secret) GoString() string { return redacted }

// Format gives "[redacted]" for every verb.
func (Secret) Format(f fmt.State, _ rune) { _, _ = f.Write([]byte(redacted)) }

// MarshalJSON gives "[redacted]" as a JSON string.
func (Secret) MarshalJSON() ([]byte, error) { return []byte(`"` + redacted + `"`), nil }

// MarshalText gives "[redacted]".
func (Secret) MarshalText() ([]byte, error) { return []byte(redacted), nil }

// LogValue gives "[redacted]" to slog.
func (Secret) LogValue() slog.Value { return slog.StringValue(redacted) }

// The bounds of BearerToken in hub-api.schema.json.
const (
	bearerMaxLength = 4096
	bearerFirst     = '!'
	bearerLast      = '~'
)

// CheckBearerToken checks a bearer token against BearerToken in
// hub-api.schema.json: 1 to 4,096 visible ASCII characters with no spaces.
// It returns "" when it holds, and otherwise why not, in words that never
// repeat the value, so a problem made from it can't leak the token
// (ADR-0030 §10).
func CheckBearerToken(s string) string {
	switch {
	case s == "":
		return "must not be empty"
	case len(s) > bearerMaxLength:
		return "must be at most 4,096 characters"
	case strings.ContainsFunc(s, func(r rune) bool { return r < bearerFirst || r > bearerLast }):
		return "may hold only visible ASCII characters, with no spaces"
	default:
		return ""
	}
}

// SealingKeyBytes is the size of a sealing key: AES-256.
const SealingKeyBytes = 32

// sealingKeyPrefix starts a sealing key's text, so secret scanners match
// it as they match ADR-0007 §2's prefixes.
const sealingKeyPrefix = "kpl_seal_"

// SealingKey is the hub's key for the server credentials it stores, kept in
// a file outside the database (ADR-0030 §3). Printing it gives
// "[redacted]".
type SealingKey struct {
	key [SealingKeyBytes]byte
}

// NewSealingKey makes a sealing key from random bytes.
func NewSealingKey(random [SealingKeyBytes]byte) SealingKey { return SealingKey{key: random} }

// ErrSealingKeyMalformed is the error of ParseSealingKey for text that
// isn't a sealing key.
var ErrSealingKeyMalformed = errors.New(`a sealing key is "kpl_seal_" and 64 lowercase hex characters`)

// ParseSealingKey reads a sealing key's text: "kpl_seal_" and 64 lowercase
// hex characters, with one optional trailing newline. It fails with
// ErrSealingKeyMalformed.
func ParseSealingKey(text []byte) (SealingKey, error) {
	s := strings.TrimSuffix(string(text), "\n")
	digits, ok := strings.CutPrefix(s, sealingKeyPrefix)
	if !ok || len(digits) != 2*SealingKeyBytes || strings.ToLower(digits) != digits {
		return SealingKey{}, ErrSealingKeyMalformed
	}
	var k SealingKey
	if _, err := hex.Decode(k.key[:], []byte(digits)); err != nil {
		return SealingKey{}, ErrSealingKeyMalformed
	}
	return k, nil
}

// Text returns the key as its file holds it, newline included. Only cmd
// writes it.
func (k SealingKey) Text() []byte {
	return []byte(sealingKeyPrefix + hex.EncodeToString(k.key[:]) + "\n")
}

// ID names the key without giving it away: the first 16 hex characters of
// its SHA-256. Each sealed credential keeps the ID of its key.
func (k SealingKey) ID() string {
	sum := sha256.Sum256(k.key[:])
	return hex.EncodeToString(sum[:])[:16]
}

// String gives "[redacted]".
func (SealingKey) String() string { return redacted }

// GoString gives "[redacted]", for %#v.
func (SealingKey) GoString() string { return redacted }

// LogValue gives "[redacted]" to slog.
func (SealingKey) LogValue() slog.Value { return slog.StringValue(redacted) }

// CredentialKind is how the hub presents a server credential.
type CredentialKind string

// CredentialBearer is a static bearer token, sent as Authorization: Bearer
// on every request to the server (ADR-0030 §1).
const CredentialBearer CredentialKind = "bearer"

// CredentialLabel is what a sealed credential is for: the serving token it
// belongs to, its kind and the origin of the server it was given for. The
// seal covers it, so a credential moved to another token or origin doesn't
// open.
type CredentialLabel struct {
	Token  TokenID
	Kind   CredentialKind
	Origin string
}

// additionalData is the label as AES-GCM authenticates it.
func (l CredentialLabel) additionalData() []byte {
	return []byte(strings.Join([]string{"koopla server credential v1", string(l.Token), string(l.Kind), l.Origin}, "\x00"))
}

// NonceBytes is the size of a seal's nonce.
const NonceBytes = 12

// SealedCredential is a server credential as the hub stores it: sealed with
// AES-256-GCM under the sealing key whose ID it keeps (ADR-0030 §3, §4).
type SealedCredential struct {
	CredentialLabel
	// KeyID is the SealingKey.ID it was sealed with.
	KeyID string
	// Sealed is the nonce, then the ciphertext and its tag.
	Sealed []byte
	// SetAt is when it was set, in UTC to the millisecond: for an oauth
	// grant, when someone signed in.
	SetAt time.Time
	// Grant is what an oauth credential keeps in the clear beside its seal
	// (ADR-0034 §8); nil for a bearer token.
	Grant *GrantInfo
}

// SealCredential seals secret for label under key, set at at. nonce must be
// fresh random bytes; core draws them before its Update.
func SealCredential(key SealingKey, nonce [NonceBytes]byte, label CredentialLabel, secret Secret, at time.Time) SealedCredential {
	sealed := append([]byte(nil), nonce[:]...)
	sealed = newGCM(key).Seal(sealed, nonce[:], []byte(secret.Reveal()), label.additionalData())
	return SealedCredential{CredentialLabel: label, KeyID: key.ID(), Sealed: sealed, SetAt: at.UTC().Truncate(time.Millisecond)}
}

// ErrCredentialUnreadable is the error of Open for a credential sealed with
// another key, or whose sealed bytes or label were changed.
var ErrCredentialUnreadable = errors.New("the server credential can't be opened with this hub's sealing key")

// Open returns the secret, or ErrCredentialUnreadable.
func (c SealedCredential) Open(key SealingKey) (Secret, error) {
	if c.KeyID != key.ID() || len(c.Sealed) < NonceBytes {
		return "", ErrCredentialUnreadable
	}
	plain, err := newGCM(key).Open(nil, c.Sealed[:NonceBytes], c.Sealed[NonceBytes:], c.additionalData())
	if err != nil {
		return "", ErrCredentialUnreadable
	}
	return Secret(plain), nil
}

func newGCM(key SealingKey) cipher.AEAD {
	block, err := aes.NewCipher(key.key[:])
	if err != nil {
		panic(err) // a 32-byte key never fails
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic(err) // the standard nonce size never fails
	}
	return gcm
}

// ServerCredentialState is whether the hub sends a stored credential
// (Token.serverCredential.state).
type ServerCredentialState string

// The states.
const (
	// CredentialOK is a credential the hub sends.
	CredentialOK ServerCredentialState = "ok"
	// CredentialUnreadable was sealed with another sealing key.
	CredentialUnreadable ServerCredentialState = "unreadable"
	// CredentialOtherOrigin was given for another origin than the app's
	// server has now.
	CredentialOtherOrigin ServerCredentialState = "other_origin"
	// CredentialNeedsConsent is an oauth grant whose authorization server
	// refused to refresh it, or that has no refresh token and whose access
	// token was refused: someone has to sign in again (ADR-0034 §9). The
	// hub keeps sending its access token until the server refuses it.
	CredentialNeedsConsent ServerCredentialState = "needs_consent"
)

// State says whether the hub sends the credential to the server current
// reaches, with the key whose ID is keyID, without opening it: ADR-0030
// §4's origin and key conditions, then whether an oauth grant needs
// someone to sign in again. The first of unreadable, other_origin,
// needs_consent and ok that applies wins (ADR-0034 §11).
func (c SealedCredential) State(keyID string, current Transport) ServerCredentialState {
	switch {
	case c.KeyID != keyID:
		return CredentialUnreadable
	case !c.ForTransport(current):
		return CredentialOtherOrigin
	case c.Grant != nil && c.Grant.NeedsConsent():
		return CredentialNeedsConsent
	default:
		return CredentialOK
	}
}

// ForTransport reports whether the credential was given for the server to
// reaches: an mcp transport with a url of its origin.
func (c SealedCredential) ForTransport(to Transport) bool {
	if to.Kind != TransportMCP || to.Stdio() {
		return false
	}
	origin, ok := ServerOrigin(to.URL)
	return ok && origin == c.Origin
}

// ServerOrigin returns the origin a credential is bound to: the url's
// scheme and host, with its port when it has one, in lower case and without
// user info, such as "https://mailer.acme.internal". ok is false for a url
// without both.
func ServerOrigin(raw string) (string, bool) {
	scheme, rest, found := strings.Cut(raw, "://")
	if !found || scheme == "" {
		return "", false
	}
	authority := rest
	if end := strings.IndexAny(rest, "/?#"); end >= 0 {
		authority = rest[:end]
	}
	if at := strings.LastIndex(authority, "@"); at >= 0 {
		authority = authority[at+1:]
	}
	if authority == "" {
		return "", false
	}
	return strings.ToLower(scheme) + "://" + strings.ToLower(authority), true
}

// ServerCredentialStatus is a stored credential as Settings shows it,
// without its value.
type ServerCredentialStatus struct {
	Kind   CredentialKind
	Origin string
	SetAt  time.Time
	State  ServerCredentialState
	// Grant is an oauth grant's issuer, expiry and refresh failure; nil
	// for a bearer token.
	Grant *GrantInfo
}

// Status returns how Settings shows the credential.
func (c SealedCredential) Status(keyID string, current Transport) ServerCredentialStatus {
	out := ServerCredentialStatus{Kind: c.Kind, Origin: c.Origin, SetAt: c.SetAt, State: c.State(keyID, current)}
	if c.Grant != nil {
		grant := *c.Grant
		out.Grant = &grant
	}
	return out
}

// CredentialNotFoundError reports a token that has no server credential.
type CredentialNotFoundError struct {
	Token TokenID
}

func (e *CredentialNotFoundError) Error() string {
	return fmt.Sprintf("token %s has no server credential", e.Token)
}

// ServingToken returns the token the hub calls an MCP server under: the
// newest of tokens that Serves at now, by CreatedAt and then ID
// (ADR-0030 §4). ok is false when none does.
func ServingToken(tokens []Token, now time.Time) (Token, bool) {
	var best Token
	found := false
	for _, t := range tokens {
		if !t.Serves(now) {
			continue
		}
		if !found || t.CreatedAt.After(best.CreatedAt) || (t.CreatedAt.Equal(best.CreatedAt) && t.ID > best.ID) {
			best, found = t, true
		}
	}
	return best, found
}

// Endpoint is where the hub sends a request: the app's transport from its
// current manifest, and the bearer token it presents there, "" for none
// (ADR-0030 §6).
type Endpoint struct {
	Transport Transport
	Bearer    Secret
}

// NotServingTokenError reports a server credential for a token that isn't
// the serving token of a paired MCP app, such as a CI token or an older
// app token (not_serving_token).
type NotServingTokenError struct {
	Token TokenID
}

func (e *NotServingTokenError) Error() string {
	return fmt.Sprintf("token %s is not the token the hub calls a paired MCP server under", e.Token)
}
