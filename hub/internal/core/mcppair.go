package core

import (
	"context"
	"slices"
	"time"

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
// any transaction, presenting server.Bearer when it is set (ADR-0030 §7): a
// *domain.MCPUnreachableError when it can't, which neither spends the code
// nor an attempt, so a client may send the same code again with a token.
//
// In one Update it checks the code again, publishes the tools as Sync
// does, with the new token's app as the actor, creates the app's token with
// exactly actions:serve, seals server.Bearer for it, spends the code and
// writes app.paired, then token.credential_set when it stored a bearer. The
// token's secret is drawn and hashed as every token's, and never returned:
// nothing presents it. Pairing an app again makes a new token, moves the app
// to the new url when it changed, and supersedes the app's other app
// tokens: each is revoked with its server credential and a token.revoked
// entry by the pairing's actor (ADR-0030 §5). CI tokens stay. Paired has no
// Secret and has the sync in MCP.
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
	c, err := m.pairingCode(ctx, code, server.App)
	if err != nil {
		return Paired{}, err
	}
	to := domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: server.URL}, Bearer: server.Bearer}
	draft, err := m.draft(ctx, server.App, to)
	if err != nil {
		return Paired{}, err
	}
	return m.commitPairing(ctx, c.Hash, server, draft, a.bearerSealer(server.URL, server.Bearer))
}

// pairingCode checks code in a View before a pairing reaches the server
// (ADR-0025 §7 step 1): it is active and grants actions:serve, and app
// isn't one the hub's MCP config declares. It returns the stored code.
func (m *MCP) pairingCode(ctx context.Context, code string, app domain.AppID) (domain.PairingCode, error) {
	a := m.access
	normalized, err := domain.NormalizePairingCode(code)
	if err != nil {
		return domain.PairingCode{}, err
	}
	var c domain.PairingCode
	err = a.store.View(ctx, func(tx ReadTx) error {
		var err error
		if c, err = activeCode(ctx, tx, normalized, a.now(), false); err != nil {
			return err
		}
		if err := checkNotReserved(ctx, tx, app); err != nil {
			return err
		}
		if !slices.Contains(c.Scopes, domain.ScopeActionsServe) {
			return &domain.ForbiddenError{Scope: domain.ScopeActionsServe}
		}
		return nil
	})
	if err != nil {
		return domain.PairingCode{}, err
	}
	if m.servers.Runs(app) {
		return domain.PairingCode{}, &domain.AppManagedError{App: app}
	}
	return c, nil
}

// commitPairing pairs server, whose tools draft listed, with the pairing
// code whose hash is codeHash (ADR-0025 §7 step 3): in one Update it checks
// the code again, publishes the tools as Sync does, with the new token's
// app as the actor, supersedes the app's other app tokens, creates the
// app's token with exactly actions:serve and the credential seal makes for
// it, spends the code and writes app.paired, then token.credential_set when
// it stored a credential. After the commit it drops the superseded tokens'
// sign-ins and revokes their OAuth grants, best effort (ADR-0034 §10).
func (m *MCP) commitPairing(ctx context.Context, codeHash string, server domain.MCPPairing, draft domain.MCPDraft, seal sealer) (Paired, error) {
	a := m.access
	// Nothing presents the token, so its secret is dropped once hashed.
	token, _, err := a.newToken(domain.TokenApp)
	if err != nil {
		return Paired{}, err
	}
	now := token.CreatedAt
	token.App, token.Scopes = server.App, []domain.Scope{domain.ScopeActionsServe}
	principal := token.Principal()
	sealed, err := seal(token.ID, now)
	if err != nil {
		return Paired{}, err
	}
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return Paired{}, err
	}

	var (
		out        Paired
		step       mcpStep
		superseded []domain.TokenID
		removed    []*domain.SealedCredential
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		c, err := activeCodeByHash(ctx, tx, codeHash, now, false)
		if err != nil {
			return err
		}
		if err := checkNotReserved(ctx, tx, server.App); err != nil {
			return err
		}
		if step, err = publishMCP(ctx, tx, a.holds, draft, now, &principal, ids); err != nil {
			return err
		}
		if superseded, removed, err = supersede(ctx, tx, server.App, principal, ids, now); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		if sealed != nil {
			if err := tx.PutServerCredential(ctx, *sealed); err != nil {
				return err
			}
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
		listed := ListedToken{Token: token}
		if sealed != nil {
			set, err := domain.NewCredentialSetAuditEntry(ids.next(), principal, token, *sealed)
			if err != nil {
				return err
			}
			if err := appendAudit(ctx, tx, set); err != nil {
				return err
			}
			status := sealed.Status(a.key.ID(), draft.Manifest.Transport)
			listed.Credential = &status
		}
		out = Paired{Token: listed, Published: step.out, Rules: step.rules, MCP: &step.sync}
		return nil
	})
	if err != nil {
		return Paired{}, err
	}
	step.notify(a.feed, a.hooks)
	a.feed.Publish(TopicTokens)
	a.feed.Publish(TopicPairingCodes)
	a.feed.Publish(TopicAudit)
	a.dropped(ctx, superseded, removed...)
	return out, nil
}

// supersede revokes app's active app tokens, with their server credentials,
// before a pairing gives it a new one, each with a token.revoked entry by
// who (ADR-0030 §5). CI tokens stay. It returns the tokens it revoked and
// the credentials it deleted.
func supersede(ctx context.Context, tx Tx, app domain.AppID, who domain.Principal, ids *auditIDs, now time.Time) ([]domain.TokenID, []*domain.SealedCredential, error) {
	tokens, err := tx.AppTokens(ctx, app)
	if err != nil {
		return nil, nil, err
	}
	var (
		revoked []domain.TokenID
		removed []*domain.SealedCredential
	)
	for _, t := range tokens {
		if t.Kind != domain.TokenApp || !t.Active(now) {
			continue
		}
		c, err := revokeWithCredential(ctx, tx, t, who, ids.next(), now)
		if err != nil {
			return nil, nil, err
		}
		revoked, removed = append(revoked, t.ID), append(removed, c)
	}
	return revoked, removed, nil
}
