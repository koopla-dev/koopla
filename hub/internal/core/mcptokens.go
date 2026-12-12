package core

import (
	"context"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// useServeTokens records that the hub listed or called the tools of a paired
// MCP app under its serving token (ADR-0030 §4). No request ever presents
// such a token, so this is its only use, and Settings shows it as the
// token's last use (ADR-0025 §7). As in Authenticate, a token is written at
// most once per lastUsedPrecision. A stdio app and any other transport hold
// no such token. It reports whether it wrote the token, so the caller
// publishes TopicTokens after its commit.
func useServeTokens(ctx context.Context, tx Tx, app domain.AppID, to domain.Transport, now time.Time) (bool, error) {
	if to.Kind != domain.TransportMCP || to.Stdio() {
		return false, nil
	}
	tokens, err := tx.AppTokens(ctx, app)
	if err != nil {
		return false, err
	}
	token, ok := domain.ServingToken(tokens, now)
	if !ok || (!token.LastUsedAt.IsZero() && now.Sub(token.LastUsedAt) <= lastUsedPrecision) {
		return false, nil
	}
	token.LastUsedAt = now
	return true, tx.PutToken(ctx, token)
}
