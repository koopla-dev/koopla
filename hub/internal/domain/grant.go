package domain

import (
	"encoding/json"
	"strings"
	"time"
)

// When the refresher refreshes an access token (ADR-0034 §8): this long
// before it expires, for a token that lives longer than refreshLongLived,
// and at half its life otherwise.
const (
	refreshAhead     = 5 * time.Minute
	refreshLongLived = 10 * time.Minute
)

// RefreshAt is when the refresher refreshes a grant whose access token was
// issued at issued and expires expiresIn later (ADR-0034 §8). It is zero,
// for never, when the authorization server gave no expires_in or no
// refresh token: then a 401 starts a refresh (§9).
func RefreshAt(issued time.Time, expiresIn time.Duration, hasRefresh bool) time.Time {
	switch {
	case expiresIn <= 0 || !hasRefresh:
		return time.Time{}
	case expiresIn > refreshLongLived:
		return issued.Add(expiresIn - refreshAhead)
	default:
		return issued.Add(expiresIn / 2)
	}
}

// NewOAuthGrant is the grant a sign-in got: its tokens, with everything
// the hub sends the authorization server to refresh and revoke them
// (ADR-0034 §8). The scope is the token endpoint's, or the one asked for
// when it named none.
func NewOAuthGrant(c Consent, t OAuthTokens) OAuthGrant {
	scope := t.Scope
	if scope == nil {
		scope = c.Scope
	}
	return OAuthGrant{
		Access: t.Access, Refresh: t.Refresh, Scope: scope,
		Issuer: c.Server.Issuer, TokenEndpoint: c.Server.TokenEndpoint, RevocationEndpoint: c.Server.RevocationEndpoint,
		ClientID: c.Client.ClientID, ClientSecret: c.Client.ClientSecret, AuthMethod: c.Client.AuthMethod,
		Resource: c.Resource, RedirectURI: c.Client.RedirectURI,
	}
}

// Refreshed is the grant after a refresh that answered t (ADR-0034 §9
// step 3): the new access token, the new refresh token when the server
// rotated it and the old one otherwise, and the new scope when it gave one.
func (g OAuthGrant) Refreshed(t OAuthTokens) OAuthGrant {
	g.Access = t.Access
	if t.Refresh != "" {
		g.Refresh = t.Refresh
	}
	if t.Scope != nil {
		g.Scope = t.Scope
	}
	return g
}

// Registration is the client registration the grant was made with, which
// a new sign-in for the same token reuses when it Fits (ADR-0034 §4).
func (g OAuthGrant) Registration() ClientRegistration {
	return ClientRegistration{
		Issuer: g.Issuer, RedirectURI: g.RedirectURI, ClientID: g.ClientID,
		ClientSecret: g.ClientSecret, AuthMethod: g.AuthMethod,
	}
}

// grantVersion is the "v" of the sealed document.
const grantVersion = 1

// grantDocument is OAuthGrant as it is sealed (ADR-0034 §8). Secret
// marshals as "[redacted]", so the secrets are plain strings here, and
// this type never leaves the seal.
type grantDocument struct {
	V                  int    `json:"v"`
	Access             string `json:"access"`
	Refresh            string `json:"refresh"`
	Scope              string `json:"scope"`
	Issuer             string `json:"issuer"`
	TokenEndpoint      string `json:"tokenEndpoint"`
	RevocationEndpoint string `json:"revocationEndpoint"`
	ClientID           string `json:"clientId"`
	ClientSecret       string `json:"clientSecret"`
	AuthMethod         string `json:"authMethod"`
	Resource           string `json:"resource"`
	RedirectURI        string `json:"redirectUri"`
}

func (g OAuthGrant) document() grantDocument {
	return grantDocument{
		V: grantVersion, Access: g.Access.Reveal(), Refresh: g.Refresh.Reveal(), Scope: strings.Join(g.Scope, " "),
		Issuer: g.Issuer, TokenEndpoint: g.TokenEndpoint, RevocationEndpoint: g.RevocationEndpoint,
		ClientID: g.ClientID, ClientSecret: g.ClientSecret.Reveal(), AuthMethod: g.AuthMethod,
		Resource: g.Resource, RedirectURI: g.RedirectURI,
	}
}

func (d grantDocument) grant() OAuthGrant {
	return OAuthGrant{
		Access: Secret(d.Access), Refresh: Secret(d.Refresh), Scope: strings.Fields(d.Scope),
		Issuer: d.Issuer, TokenEndpoint: d.TokenEndpoint, RevocationEndpoint: d.RevocationEndpoint,
		ClientID: d.ClientID, ClientSecret: Secret(d.ClientSecret), AuthMethod: d.AuthMethod,
		Resource: d.Resource, RedirectURI: d.RedirectURI,
	}
}

// SealGrant seals g for label, whose Kind it sets to CredentialOAuth, with
// its access token issued at issued and expiring expiresIn later, 0 when
// the server didn't say (ADR-0034 §8). The whole document is sealed, its
// endpoints included, so an edited database can't point the refresh token
// elsewhere. nonce must be fresh random bytes, as for SealCredential. The
// credential's SetAt is issued: a refresh keeps the SetAt of the sign-in.
func SealGrant(key SealingKey, nonce [NonceBytes]byte, label CredentialLabel, g OAuthGrant, issued time.Time, expiresIn time.Duration) SealedCredential {
	label.Kind = CredentialOAuth
	doc, err := json.Marshal(g.document()) //nolint:gosec // G117: the document is what gets sealed, never stored or shown as it is
	if err != nil {
		panic(err) // a struct of strings and an int always marshals
	}
	c := SealCredential(key, nonce, label, Secret(doc), issued)
	info := GrantInfo{Issuer: g.Issuer, RefreshAt: RefreshAt(c.SetAt, expiresIn, g.Refresh != "")}
	if expiresIn > 0 {
		info.ExpiresAt = c.SetAt.Add(expiresIn).Truncate(time.Millisecond)
	}
	if !info.RefreshAt.IsZero() {
		info.RefreshAt = info.RefreshAt.Truncate(time.Millisecond)
	}
	c.Grant = &info
	return c
}

// OpenGrant opens an oauth credential's grant, or fails with
// ErrCredentialUnreadable: for another key, a changed seal or label, a
// document of another version, or a credential that isn't oauth.
func (c SealedCredential) OpenGrant(key SealingKey) (OAuthGrant, error) {
	if c.Kind != CredentialOAuth {
		return OAuthGrant{}, ErrCredentialUnreadable
	}
	plain, err := c.Open(key)
	if err != nil {
		return OAuthGrant{}, err
	}
	var d grantDocument
	if json.Unmarshal([]byte(plain.Reveal()), &d) != nil || d.V != grantVersion {
		return OAuthGrant{}, ErrCredentialUnreadable
	}
	return d.grant(), nil
}

// Presented opens what the hub sends as Authorization: Bearer: a bearer
// credential's token, or an oauth grant's access token (ADR-0034 §8). It
// fails with ErrCredentialUnreadable.
func (c SealedCredential) Presented(key SealingKey) (Secret, error) {
	if c.Kind != CredentialOAuth {
		return c.Open(key)
	}
	g, err := c.OpenGrant(key)
	return g.Access, err
}

// RefreshFailureKind is how a refresh failed (RefreshFailure.failure,
// ADR-0034 §9).
type RefreshFailureKind string

// The kinds.
const (
	// RefreshRefused: the authorization server refused the refresh token.
	RefreshRefused RefreshFailureKind = "refused"
	// RefreshNoToken: the grant has no refresh token, and the server
	// refused the access token.
	RefreshNoToken RefreshFailureKind = "no_refresh_token"
	// RefreshUnreachable: the hub couldn't reach the authorization server
	// or read its answer, and retries.
	RefreshUnreachable RefreshFailureKind = "unreachable"
)

// RefreshFailure is the first refresh of a grant that failed since the
// last one that worked (ADR-0034 §9).
type RefreshFailure struct {
	At      time.Time
	Failure RefreshFailureKind
	// Error is the authorization server's error code, for RefreshRefused.
	Error string
}

// NeedsConsent reports whether someone has to sign in again: the server
// refused the refresh, or there is no refresh token.
func (f RefreshFailure) NeedsConsent() bool {
	return f.Failure == RefreshRefused || f.Failure == RefreshNoToken
}

// RefreshFailureOf is the failure a refresh that failed with err at at is,
// keeping a refused one's error code.
func RefreshFailureOf(err *TokenRequestError, at time.Time) RefreshFailure {
	if err.Refused {
		return RefreshFailure{At: at, Failure: RefreshRefused, Error: err.Code}
	}
	return RefreshFailure{At: at, Failure: RefreshUnreachable}
}

// GrantInfo is what an oauth credential's row keeps in the clear beside its
// seal, for Settings and the refresher's schedule (ADR-0034 §8). None of it
// is secret, and refreshing uses only the sealed document.
type GrantInfo struct {
	// Issuer is the authorization server the grant came from.
	Issuer string
	// ExpiresAt is when the access token expires; zero when the server
	// didn't say.
	ExpiresAt time.Time
	// RefreshAt is when the refresher refreshes next; zero when it won't.
	RefreshAt time.Time
	// Failure is the first refresh failure since the last success; nil
	// while the last one worked.
	Failure *RefreshFailure
}

// NeedsConsent reports whether the grant's last refresh failed so that
// someone has to sign in again.
func (g GrantInfo) NeedsConsent() bool {
	return g.Failure != nil && g.Failure.NeedsConsent()
}
