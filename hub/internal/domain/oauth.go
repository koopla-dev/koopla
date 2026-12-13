package domain

import (
	"fmt"
	"strings"
	"time"
)

// CredentialOAuth is a grant from an MCP server's authorization server: its
// access token is sent as Authorization: Bearer, and the hub refreshes it
// (ADR-0034 §8).
const CredentialOAuth CredentialKind = "oauth"

// AuthChallenge is what an MCP server's 401 said in its WWW-Authenticate
// Bearer challenge (ADR-0034 §4): where its protected resource metadata is,
// and the scopes it wants. Both are empty when it said nothing.
type AuthChallenge struct {
	// ResourceMetadata is the challenge's resource_metadata URL, "" when
	// absent.
	ResourceMetadata string
	// Scope is the challenge's scope, split on spaces; nil when absent.
	Scope []string
}

// AuthorizationServer is what discovery found for an MCP server: its
// authorization server's metadata, and what the hub asks it for
// (ADR-0034 §4). Discover returns one only when it is usable: S256, a
// registration endpoint, and every endpoint https:// or loopback http://.
type AuthorizationServer struct {
	// Issuer is the authorization server's issuer, as its metadata says.
	Issuer string
	// AuthorizationEndpoint is where the browser goes to sign in.
	AuthorizationEndpoint string
	// TokenEndpoint is where the hub trades codes and refresh tokens.
	TokenEndpoint string
	// RegistrationEndpoint is where the hub registers itself (RFC 7591).
	RegistrationEndpoint string
	// RevocationEndpoint is where the hub revokes tokens (RFC 7009); ""
	// when the metadata names none.
	RevocationEndpoint string
	// IssParameter is authorization_response_iss_parameter_supported: the
	// callback must then carry iss (RFC 9207).
	IssParameter bool
	// AuthMethods is token_endpoint_auth_methods_supported; nil when the
	// metadata doesn't say.
	AuthMethods []string
	// Resource is the protected resource metadata's resource, sent as
	// resource (RFC 8707) in the authorization, token and refresh requests.
	Resource string
	// Scope is what the hub asks for: the challenge's scope, else the
	// resource metadata's scopes_supported, else none, with offline_access
	// added when the authorization server lists it.
	Scope []string
}

// ClientMetadata is what the hub registers itself with (ADR-0034 §4).
type ClientMetadata struct {
	// Name is the client_name: ClientName of the hub's name.
	Name string
	// RedirectURI is the one redirect URI.
	RedirectURI RedirectURI
}

// ClientName is the client_name the hub registers with for a hub named
// hubName (design/specs/cli-pair.md §9.8.7): "Koopla hub (<name>)", or
// "Koopla hub" for the fallback name koopla-hub or an empty one. The name
// loses its control characters, its runs of spaces become one, and it is
// cut to 64 characters with "…".
func ClientName(hubName string) string {
	const fallback, limit = "koopla-hub", 64
	clean := strings.Join(strings.FieldsFunc(hubName, func(r rune) bool {
		return r == ' ' || r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || r == '\t'
	}), " ")
	if clean == "" || clean == fallback {
		return "Koopla hub"
	}
	if runes := []rune(clean); len(runes) > limit {
		clean = strings.TrimRight(string(runes[:limit-1]), " ") + "…"
	}
	return "Koopla hub (" + clean + ")"
}

// Client authentication methods at the token endpoint (RFC 7591 §2).
const (
	AuthMethodNone   = "none"
	AuthMethodBasic  = "client_secret_basic"
	AuthMethodPost   = "client_secret_post"
	offlineAccess    = "offline_access"
	maxOAuthErrorLen = 64
)

// OfflineAccess is the scope that asks for a refresh token, which the hub
// adds when the authorization server lists it (ADR-0034 §4).
const OfflineAccess = offlineAccess

// ClientRegistration is the hub's registration at one authorization server,
// for one redirect URI (ADR-0034 §4). It lives in the grant.
type ClientRegistration struct {
	// Issuer is the authorization server it was made at.
	Issuer string
	// RedirectURI is the one redirect URI it was made with.
	RedirectURI string
	// ClientID is the client_id the authorization server issued.
	ClientID string
	// ClientSecret is the client_secret, "" for a public client.
	ClientSecret Secret
	// AuthMethod is how the hub authenticates at the token endpoint:
	// AuthMethodNone, AuthMethodBasic or AuthMethodPost.
	AuthMethod string
}

// Fits reports whether a new sign-in at as with redirect may reuse the
// registration: same issuer, same redirect URI (ADR-0034 §4).
func (r ClientRegistration) Fits(as AuthorizationServer, redirect RedirectURI) bool {
	return r.ClientID != "" && r.Issuer == as.Issuer && r.RedirectURI == redirect.String()
}

// OAuthTokens is a token endpoint's answer (RFC 6749 §5.1).
type OAuthTokens struct {
	// Access is access_token.
	Access Secret
	// Refresh is refresh_token, "" when the answer had none.
	Refresh Secret
	// ExpiresIn is expires_in; 0 when the answer had none.
	ExpiresIn time.Duration
	// Scope is scope, split on spaces; nil when the answer had none.
	Scope []string
}

// RedirectURI is the hub's OAuth redirect URI: its public URL plus
// /api/v1/oauth/callback (ADR-0034 §3).
type RedirectURI struct {
	uri string
}

// CallbackPath is the callback route's path under the public URL.
const CallbackPath = "/api/v1/oauth/callback"

// InvalidPublicURLError reports a --public-url that §3 refuses.
type InvalidPublicURLError struct {
	URL    string
	Reason string
}

func (e *InvalidPublicURLError) Error() string {
	return fmt.Sprintf("%q is not a public URL the hub can use: %s", e.URL, e.Reason)
}

// OAuthUnavailableReason says why the hub can't sign in to an MCP server's
// authorization server (oauth_unavailable's reason, ADR-0034 §11).
type OAuthUnavailableReason string

// The reasons.
const (
	// OAuthNoMetadata: no protected resource metadata, or none naming an
	// authorization server, or no authorization server metadata.
	OAuthNoMetadata OAuthUnavailableReason = "no_metadata"
	// OAuthMetadataInvalid: metadata that doesn't parse or doesn't match
	// (resource, issuer), or an endpoint that is neither https:// nor
	// loopback http://.
	OAuthMetadataInvalid OAuthUnavailableReason = "metadata_invalid"
	// OAuthNoPKCE: code_challenge_methods_supported lacks S256.
	OAuthNoPKCE OAuthUnavailableReason = "no_pkce"
	// OAuthNoRegistration: no registration_endpoint.
	OAuthNoRegistration OAuthUnavailableReason = "no_registration"
	// OAuthRegistrationRefused: the registration endpoint refused the hub.
	OAuthRegistrationRefused OAuthUnavailableReason = "registration_refused"
	// OAuthUnreachable: a request couldn't be made or timed out, or was
	// refused by egress.
	OAuthUnreachable OAuthUnavailableReason = "unreachable"
)

// OAuthUnavailableError reports discovery or registration that failed
// (oauth_unavailable).
type OAuthUnavailableError struct {
	Reason OAuthUnavailableReason
	// Issuer is the authorization server, "" when discovery didn't get
	// that far.
	Issuer string
	// Detail says what was wrong, for metadata_invalid, in words that hold
	// no secret; "" otherwise.
	Detail string
	// Err is the underlying error, when there was one. It is logged, never
	// shown.
	Err error
}

func (e *OAuthUnavailableError) Error() string {
	var msg string
	switch e.Reason {
	case OAuthNoMetadata:
		msg = "the MCP server publishes no OAuth metadata the hub could find"
	case OAuthMetadataInvalid:
		msg = "the MCP server's OAuth metadata is not valid"
		if e.Detail != "" {
			msg += ": " + e.Detail
		}
	case OAuthNoPKCE:
		msg = "the authorization server doesn't offer PKCE with S256"
	case OAuthNoRegistration:
		msg = "the authorization server has no registration endpoint"
	case OAuthRegistrationRefused:
		msg = "the authorization server refused to register the hub"
	case OAuthUnreachable:
		msg = "the hub couldn't reach the authorization server"
	default:
		msg = "the hub can't sign in to the MCP server's authorization server"
	}
	return msg
}

func (e *OAuthUnavailableError) Unwrap() error { return e.Err }

// TokenRequestError reports a token request (an exchange or a refresh)
// that failed (ADR-0034 §5 step 3, §9).
type TokenRequestError struct {
	// Refused is true when the authorization server answered 400 or 401
	// with one of invalid_grant, invalid_client, unauthorized_client or
	// invalid_scope (§9's first row). Everything else (no connection, a
	// timeout, 5xx, a body the hub can't read, no access_token, a
	// token_type other than Bearer) is not refused.
	Refused bool
	// Code is the error code the authorization server answered, cleaned
	// by CleanOAuthError; "" when it gave none.
	Code string
	// Err is the underlying error, when there was one.
	Err error
}

func (e *TokenRequestError) Error() string {
	if e.Code != "" {
		return "the authorization server refused the token request (" + e.Code + ")"
	}
	return "the token request to the authorization server failed"
}

func (e *TokenRequestError) Unwrap() error { return e.Err }

// CleanOAuthError keeps an authorization server's error code only when it
// is 1 to 64 of RFC 6749's error characters (%x20-21 / %x23-5B / %x5D-7E,
// OAuthErrorCode in hub-api.schema.json), and returns "" otherwise.
func CleanOAuthError(code string) string {
	if code == "" || len(code) > maxOAuthErrorLen {
		return ""
	}
	for _, r := range code {
		if r < 0x20 || r > 0x7e || r == '"' || r == '\\' {
			return ""
		}
	}
	return code
}

// ConsentID names a sign-in: "cs_" and 16 hex characters.
type ConsentID string

// ConsentState is where a sign-in stands (Consent.state).
type ConsentState string

// The states.
const (
	ConsentPending ConsentState = "pending"
	ConsentDone    ConsentState = "done"
	ConsentFailed  ConsentState = "failed"
)

// ConsentReason is why a sign-in failed (Consent.reason, consent_failed's
// reason, ADR-0034 §5).
type ConsentReason string

// The reasons.
const (
	ConsentDenied             ConsentReason = "denied"
	ConsentRefused            ConsentReason = "refused"
	ConsentTokenRequestFailed ConsentReason = "token_request_failed"
	ConsentToolsUnlisted      ConsentReason = "tools_unlisted"
	ConsentExpired            ConsentReason = "expired"
)

// ConsentOutcome is a sign-in's state, with its reason and the
// authorization server's error code when it failed.
type ConsentOutcome struct {
	State  ConsentState
	Reason ConsentReason
	// Error is the authorization server's error code, for ConsentRefused.
	Error string
}

// ConsentTarget is what a sign-in is for: a pairing (by its code's hash,
// with the app and url it pairs) or a paired server's serving token.
type ConsentTarget struct {
	// CodeHash is the pairing code's hash, for a pairing; "" for a token.
	CodeHash string
	// App is the app the sign-in is for.
	App AppID
	// URL is the MCP server's url.
	URL string
	// Token is the serving token, for a sign-in from Settings; "" for a
	// pairing.
	Token TokenID
}

// Consent is one run of the authorization code flow, from the request that
// starts it to the callback (ADR-0034 §5). It lives in core's memory only.
type Consent struct {
	ID     ConsentID
	For    ConsentTarget
	Server AuthorizationServer
	Client ClientRegistration
	// State is the OAuth state: 32 random bytes, base64url.
	State Secret
	// Verifier is the PKCE code verifier: 32 random bytes, base64url.
	Verifier Secret
	// Scope is what the authorization request asks for.
	Scope []string
	// Resource is the protected resource metadata's resource.
	Resource  string
	ExpiresAt time.Time
	Outcome   ConsentOutcome
}

// OAuthGrant is what the hub keeps, sealed, for an MCP server it signed in
// to (ADR-0034 §8): the tokens, and everything it sends the authorization
// server to refresh and revoke them.
type OAuthGrant struct {
	Access  Secret
	Refresh Secret
	Scope   []string
	// Issuer, TokenEndpoint and RevocationEndpoint ("" for none) are the
	// authorization server's.
	Issuer             string
	TokenEndpoint      string
	RevocationEndpoint string
	ClientID           string
	ClientSecret       Secret
	AuthMethod         string
	Resource           string
	RedirectURI        string
}
