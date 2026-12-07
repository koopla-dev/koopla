package core

import (
	"context"
	"slices"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Pair exchanges a pairing code for an MCP server reached over streamable
// HTTP at server.URL, as the app server.App (ADR-0025 §7). The code is the
// credential, so Pair takes no principal.
//
// It checks the code first, so a client without a valid one can't make the
// hub connect anywhere: it fails with domain.ErrPairingCodeInvalid,
// ErrPairingCodeExpired or ErrPairingCodeUsed, each of which spends one of
// the attempts Access.Pair counts, and with a *domain.TooManyAttemptsError
// once they are used up; and with a *domain.ForbiddenError when the code
// doesn't grant actions:serve. An app the hub's MCP config declares fails
// with a *domain.AppManagedError. Then it lists the server's tools, outside
// any transaction: a *domain.MCPUnreachableError when it can't, which
// neither spends the code nor an attempt.
//
// In one Update it checks the code again, publishes the tools as Sync
// does, with the new token's app as the actor, creates the app's token with
// exactly actions:serve, spends the code and writes app.paired. The token's
// secret is drawn and hashed as every token's, and never returned: nothing
// presents it. Pairing an app again makes a new token, and moves the app to
// the new url when it changed. Paired has no Secret and has the sync in MCP.
func (m *MCP) Pair(ctx context.Context, code string, server domain.MCPPairing) (Paired, error) {
	a := m.access
	if retryAfter, ok := a.attempts.take(a.now()); !ok {
		return Paired{}, &domain.TooManyAttemptsError{RetryAfter: retryAfter}
	}
	out, err := m.pair(ctx, code, server)
	if !spendsAttempt(err) {
		a.attempts.giveBack()
	}
	return out, err
}

func (m *MCP) pair(ctx context.Context, code string, server domain.MCPPairing) (Paired, error) {
	a := m.access
	normalized, err := domain.NormalizePairingCode(code)
	if err != nil {
		return Paired{}, err
	}
	err = a.store.View(ctx, func(tx ReadTx) error {
		c, err := activeCode(ctx, tx, normalized, a.now())
		if err != nil {
			return err
		}
		if !slices.Contains(c.Scopes, domain.ScopeActionsServe) {
			return &domain.ForbiddenError{Scope: domain.ScopeActionsServe}
		}
		return nil
	})
	if err != nil {
		return Paired{}, err
	}
	if m.servers.Runs(server.App) {
		return Paired{}, &domain.AppManagedError{App: server.App}
	}
	draft, err := m.draft(ctx, server.App, server.URL)
	if err != nil {
		return Paired{}, err
	}

	// Nothing presents the token, so its secret is dropped once hashed.
	token, _, err := a.newToken(domain.TokenApp)
	if err != nil {
		return Paired{}, err
	}
	now := token.CreatedAt
	token.App, token.Scopes = server.App, []domain.Scope{domain.ScopeActionsServe}
	principal := token.Principal()
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return Paired{}, err
	}

	var (
		out  Paired
		step mcpStep
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		c, err := activeCode(ctx, tx, normalized, now)
		if err != nil {
			return err
		}
		if step, err = publishMCP(ctx, tx, a.holds, draft, now, &principal, ids); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		c.UsedAt, c.Token = now, token.ID
		if err := tx.PutPairingCode(ctx, c); err != nil {
			return err
		}
		entry, err := domain.NewAppPairedAuditEntry(ids.next(), now, token, c.ID)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		out = Paired{Token: token, Published: step.out, Rules: step.rules, MCP: &step.sync}
		return nil
	})
	if err != nil {
		return Paired{}, err
	}
	step.notify(a.feed, a.hooks)
	a.feed.Publish(TopicTokens)
	a.feed.Publish(TopicPairingCodes)
	a.feed.Publish(TopicAudit)
	return out, nil
}
