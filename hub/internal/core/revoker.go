package core

import (
	"context"
	"log/slog"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// oauthTimeout bounds each request core makes to an authorization server
// through the AuthorizationServers port: discovery, a registration, an
// exchange, a refresh, or a grant's revocations (ADR-0034 §4, §5, §9,
// §10).
const oauthTimeout = 10 * time.Second

// Revoker asks authorization servers to revoke the OAuth grants the hub
// drops: on a revoke, a replace, a new sign-in, a re-pairing that
// supersedes a token, and a sign-in whose tools didn't list (ADR-0034 §5,
// §10). The drop has committed by then, so nothing depends on the answer:
// a failure is logged as one Warn and changes nothing.
type Revoker struct {
	servers AuthorizationServers
	log     *slog.Logger
}

// NewRevoker returns a Revoker that reaches authorization servers through
// servers and logs to log.
func NewRevoker(servers AuthorizationServers, log *slog.Logger) *Revoker {
	return &Revoker{servers: servers, log: log}
}

// Revoke asks each grant's authorization server to revoke its tokens, one
// after the other, within 10 seconds in all. ctx's end doesn't stop it, as
// the request that dropped the grants may end first.
func (r *Revoker) Revoke(ctx context.Context, grants []domain.OAuthGrant) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), oauthTimeout)
	defer cancel()
	for _, g := range grants {
		if err := r.servers.Revoke(ctx, g); err != nil {
			r.log.WarnContext(ctx, "the hub dropped an OAuth grant, but its authorization server didn't revoke its tokens",
				"issuer", g.Issuer, "error", err)
		}
	}
}
