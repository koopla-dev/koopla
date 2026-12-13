package domain

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

// ConsentLifetime is how long a sign-in lasts at most (ADR-0034 §5).
const ConsentLifetime = 10 * time.Minute

// OAuthSecretBytes is how many random bytes a sign-in's state and PKCE
// verifier each hold: 256 bits (ADR-0034 §5).
const OAuthSecretBytes = 32

// NewConsentID makes a sign-in's id from random bytes: "cs_" and 16 hex
// characters.
func NewConsentID(random [IDBytes]byte) ConsentID {
	return ConsentID("cs_" + hex.EncodeToString(random[:]))
}

// NewOAuthSecret makes a sign-in's state or PKCE verifier from random bytes:
// their base64url encoding without padding, 43 characters, which RFC 7636
// §4.1 allows for a verifier.
func NewOAuthSecret(random [OAuthSecretBytes]byte) Secret {
	return Secret(base64.RawURLEncoding.EncodeToString(random[:]))
}

// PKCEChallenge is the S256 code challenge of verifier (RFC 7636 §4.2):
// the base64url encoding, without padding, of its SHA-256.
func PKCEChallenge(verifier Secret) string {
	sum := sha256.Sum256([]byte(verifier.Reveal()))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// ConsentExpiry is when a sign-in started at start expires: ConsentLifetime
// later, and never after codeExpires, its pairing code's expiry, when it has
// one (ADR-0034 §5).
func ConsentExpiry(start, codeExpires time.Time) time.Time {
	end := start.Add(ConsentLifetime)
	if !codeExpires.IsZero() && codeExpires.Before(end) {
		return codeExpires
	}
	return end
}

// NewConsent starts a sign-in for target at server with client, pending
// until expires. state and verifier are NewOAuthSecret's.
func NewConsent(id ConsentID, target ConsentTarget, server AuthorizationServer, client ClientRegistration,
	state, verifier Secret, expires time.Time,
) Consent {
	return Consent{
		ID: id, For: target, Server: server, Client: client, State: state, Verifier: verifier,
		Scope: server.Scope, Resource: server.Resource, ExpiresAt: expires,
		Outcome: ConsentOutcome{State: ConsentPending},
	}
}

// AuthorizationURL is where a person signs in: the authorization endpoint
// with response_type=code, client_id, redirect_uri, scope, state,
// code_challenge, code_challenge_method=S256 and resource (ADR-0034 §5).
// It carries the state and the challenge, never the verifier. A query the
// endpoint already has is kept.
func (c Consent) AuthorizationURL() string {
	params := [][2]string{
		{"response_type", "code"},
		{"client_id", c.Client.ClientID},
		{"redirect_uri", c.Client.RedirectURI},
	}
	if len(c.Scope) > 0 {
		params = append(params, [2]string{"scope", strings.Join(c.Scope, " ")})
	}
	params = append(params,
		[2]string{"state", c.State.Reveal()},
		[2]string{"code_challenge", PKCEChallenge(c.Verifier)},
		[2]string{"code_challenge_method", "S256"})
	if c.Resource != "" {
		params = append(params, [2]string{"resource", c.Resource})
	}
	var b strings.Builder
	// Discovery checked the endpoint, which has no fragment (RFC 6749
	// §3.1).
	b.WriteString(c.Server.AuthorizationEndpoint)
	sep := "?"
	if strings.Contains(c.Server.AuthorizationEndpoint, "?") {
		sep = "&"
	}
	for _, p := range params {
		b.WriteString(sep + p[0] + "=" + formEscape(p[1]))
		sep = "&"
	}
	return b.String()
}

// formEscape escapes s for a query, as application/x-www-form-urlencoded
// does: unreserved characters stay, a space is +, and every other byte is
// %XX.
func formEscape(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	for i := range len(s) {
		switch ch := s[i]; {
		case ch >= 'a' && ch <= 'z', ch >= 'A' && ch <= 'Z', ch >= '0' && ch <= '9', ch == '-', ch == '.', ch == '_', ch == '~':
			b.WriteByte(ch)
		case ch == ' ':
			b.WriteByte('+')
		default:
			b.WriteByte('%')
			b.WriteByte(hex[ch>>4])
			b.WriteByte(hex[ch&15])
		}
	}
	return b.String()
}

// Pending reports whether the sign-in waits for its callback at now.
func (c Consent) Pending(now time.Time) bool {
	return c.Outcome.State == ConsentPending && now.Before(c.ExpiresAt)
}

// ForPairing reports whether the sign-in was started for a pairing with
// the code whose hash is codeHash, for app at url. The hashes are compared
// in constant time (ADR-0034 §6).
func (t ConsentTarget) ForPairing(codeHash string, app AppID, url string) bool {
	same := subtle.ConstantTimeCompare([]byte(t.CodeHash), []byte(codeHash)) == 1
	return same && t.Token == "" && t.App == app && t.URL == url
}

// CallbackAnswer is the query an authorization server sends the browser to
// the callback with (RFC 6749 §4.1.2, RFC 9207). error_description is never
// read.
type CallbackAnswer struct {
	State Secret
	Code  Secret
	// Error is the error parameter, "" for none.
	Error string
	// Issuer is the iss parameter, and HasIssuer whether it was there.
	Issuer    string
	HasIssuer bool
}

// Answer reads the authorization server's answer to the sign-in
// (ADR-0034 §5 step 2): an error fails it as denied for access_denied and
// refused otherwise, keeping the cleaned error code; an iss that isn't the
// issuer, or none when the server's metadata says it sends one, is refused.
// ok is false with the failure, and true with the code to exchange
// otherwise. An answer without a code is refused, as the server answered
// neither a code nor an error.
func (c Consent) Answer(a CallbackAnswer) (code Secret, failure ConsentOutcome, ok bool) {
	switch {
	case a.Error == "access_denied":
		return "", ConsentFailure(ConsentDenied, ""), false
	case a.Error != "":
		return "", ConsentFailure(ConsentRefused, CleanOAuthError(a.Error)), false
	case a.HasIssuer && a.Issuer != c.Server.Issuer:
		return "", ConsentFailure(ConsentRefused, ""), false
	case !a.HasIssuer && c.Server.IssParameter:
		return "", ConsentFailure(ConsentRefused, ""), false
	case a.Code == "":
		return "", ConsentFailure(ConsentRefused, ""), false
	}
	return a.Code, ConsentOutcome{}, true
}

// ConsentFailure is a failed sign-in's outcome. code is the authorization
// server's error code, kept only for ConsentRefused.
func ConsentFailure(reason ConsentReason, code string) ConsentOutcome {
	if reason != ConsentRefused {
		code = ""
	}
	return ConsentOutcome{State: ConsentFailed, Reason: reason, Error: code}
}

// ConsentNotFoundError reports a sign-in the hub doesn't have: it expired,
// or the hub restarted (consent_not_found).
type ConsentNotFoundError struct {
	ID ConsentID
}

func (e *ConsentNotFoundError) Error() string {
	return fmt.Sprintf("the hub has no sign-in %s: it expired, or the hub restarted", e.ID)
}

// ConsentFailedError reports a pairing that waited for a sign-in that
// failed or expired (consent_failed). The code isn't spent.
type ConsentFailedError struct {
	Reason ConsentReason
	// Code is the authorization server's error code for ConsentRefused,
	// "" otherwise.
	Code string
}

func (e *ConsentFailedError) Error() string {
	var msg string
	switch e.Reason {
	case ConsentDenied:
		msg = "the person signing in denied the hub access"
	case ConsentRefused:
		msg = "the authorization server refused the sign-in"
		if e.Code != "" {
			msg += " (" + e.Code + ")"
		}
	case ConsentTokenRequestFailed:
		msg = "the hub couldn't trade the sign-in's code for a token"
	case ConsentToolsUnlisted:
		msg = "the MCP server didn't list its tools with the new access"
	case ConsentExpired:
		msg = "the sign-in didn't finish in time, or the hub restarted"
	default:
		msg = "the sign-in failed"
	}
	return msg
}

// TooManyConsentsError reports a pairing code that has started as many
// sign-ins as one may, 5, while they last (ADR-0034 §5). The code isn't
// spent.
type TooManyConsentsError struct {
	// RetryAfter is how long until the first of them expires.
	RetryAfter time.Duration
}

func (e *TooManyConsentsError) Error() string {
	return "this pairing code has started as many sign-ins as it may"
}
