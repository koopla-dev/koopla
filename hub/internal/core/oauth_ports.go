package core

import (
	"context"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// AuthorizationServers speaks OAuth 2.1 to MCP servers' authorization
// servers (ADR-0034 §4). transport/oauth implements it through egress.
type AuthorizationServers interface {
	// Discover finds the authorization server of the MCP server at url, from
	// the challenge of its 401, or from the well-known URLs when it names
	// none. It fails with a *domain.OAuthUnavailableError.
	Discover(ctx context.Context, url string, challenge domain.AuthChallenge) (domain.AuthorizationServer, error)
	// Register registers the hub as a client whose one redirect URI is
	// client.RedirectURI. It fails with a *domain.OAuthUnavailableError
	// (registration_refused or unreachable).
	Register(ctx context.Context, as domain.AuthorizationServer, client domain.ClientMetadata) (domain.ClientRegistration, error)
	// Exchange trades an authorization code for tokens, with c's verifier,
	// redirect URI and resource. It fails with a *domain.TokenRequestError.
	Exchange(ctx context.Context, c domain.Consent, code domain.Secret) (domain.OAuthTokens, error)
	// Refresh uses the grant's refresh token. It fails with a
	// *domain.TokenRequestError, whose Refused is §9's first row.
	Refresh(ctx context.Context, g domain.OAuthGrant) (domain.OAuthTokens, error)
	// Revoke asks the authorization server to revoke the grant's tokens
	// (RFC 7009): the refresh token, then the access token. It does
	// nothing when the grant has no revocation endpoint. The hub doesn't
	// depend on it succeeding.
	Revoke(ctx context.Context, g domain.OAuthGrant) error
}
