package core

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Server credentials: the bearer token the hub presents to a paired MCP
// server, sealed under the hub's sealing key and owned by the app's serving
// token (ADR-0030 §3 to §7).

// presentable reads, inside a View or an Update, the sealed credential the
// hub presents to the server current reaches under one of tokens: the
// serving token's, when current is a paired MCP server's transport and the
// credential was given for its origin. It returns nil otherwise, and the
// hub then sends no Authorization header (§4).
func presentable(ctx context.Context, tx ReadTx, current domain.Transport, tokens []domain.Token, now time.Time) (*domain.SealedCredential, error) {
	if current.Kind != domain.TransportMCP || current.Stdio() {
		return nil, nil
	}
	serving, ok := domain.ServingToken(tokens, now)
	if !ok {
		return nil, nil
	}
	c, err := tx.ServerCredential(ctx, serving.ID)
	var notFound *domain.CredentialNotFoundError
	switch {
	case errors.As(err, &notFound):
		return nil, nil
	case err != nil:
		return nil, err
	case !c.ForTransport(current):
		return nil, nil
	}
	return &c, nil
}

// endpoint opens sealed, after the transaction that read it, and returns
// where the hub sends to: to, with the bearer token when sealed opens with
// key. A credential sealed with another key is left out, as §4's last
// condition says, and the server then answers as if it had none.
func endpoint(key domain.SealingKey, to domain.Transport, sealed *domain.SealedCredential) domain.Endpoint {
	out := domain.Endpoint{Transport: to}
	if sealed == nil {
		return out
	}
	if secret, err := sealed.Open(key); err == nil {
		out.Bearer = secret
	}
	return out
}

// sealFor seals bearer for token, for the server at url, set at now, with a
// nonce from read. It returns nil for no bearer. Draw it before an Update:
// its function must not read random bytes.
func sealFor(key domain.SealingKey, read func([]byte) error, token domain.TokenID, url string, bearer domain.Secret, now time.Time) (*domain.SealedCredential, error) {
	if bearer == "" {
		return nil, nil
	}
	origin, ok := domain.ServerOrigin(url)
	if !ok {
		return nil, fmt.Errorf("seal a credential for %s: the url has no origin", token)
	}
	var nonce [domain.NonceBytes]byte
	if err := read(nonce[:]); err != nil {
		return nil, err
	}
	label := domain.CredentialLabel{Token: token, Kind: domain.CredentialBearer, Origin: origin}
	sealed := domain.SealCredential(key, nonce, label, bearer, now)
	return &sealed, nil
}

// credentialStatuses returns how Settings shows each stored credential, by
// its token, worked out from its key id and its app's current manifest
// without opening it (ADR-0030 §7).
func credentialStatuses(ctx context.Context, tx ReadTx, keyID string, tokens []domain.Token) (map[domain.TokenID]*domain.ServerCredentialStatus, error) {
	sealed, err := tx.ServerCredentials(ctx)
	if err != nil {
		return nil, err
	}
	apps := map[domain.TokenID]domain.AppID{}
	for _, t := range tokens {
		apps[t.ID] = t.App
	}
	transports := map[domain.AppID]domain.Transport{}
	out := map[domain.TokenID]*domain.ServerCredentialStatus{}
	for _, c := range sealed {
		app, ok := apps[c.Token]
		if !ok {
			continue
		}
		to, seen := transports[app]
		if !seen {
			current, err := currentManifest(ctx, tx, app)
			if err != nil {
				return nil, err
			}
			if current != nil {
				to = current.Transport
			}
			transports[app] = to
		}
		status := c.Status(keyID, to)
		out[c.Token] = &status
	}
	return out, nil
}

// revokeWithCredential revokes t at now in tx, deletes its server
// credential, and appends its token.revoked entry by who, which names the
// credential it deleted (ADR-0030 §5).
func revokeWithCredential(ctx context.Context, tx Tx, t domain.Token, who domain.Principal, id domain.AuditID, now time.Time) error {
	var kind domain.CredentialKind
	c, err := tx.ServerCredential(ctx, t.ID)
	var notFound *domain.CredentialNotFoundError
	switch {
	case errors.As(err, &notFound):
	case err != nil:
		return err
	default:
		kind = c.Kind
		if err := tx.DeleteServerCredential(ctx, t.ID); err != nil {
			return err
		}
	}
	t.RevokedAt = now
	if err := tx.PutToken(ctx, t); err != nil {
		return err
	}
	entry, err := domain.NewTokenRevokedAuditEntry(id, now, who, t, kind)
	if err != nil {
		return err
	}
	return appendAudit(ctx, tx, entry)
}

// UnreadableCredentials returns the apps whose stored server credentials
// were sealed with another key than the hub's, sorted, for cmd to name in
// one warning at start (ADR-0030 §3). Nothing is deleted: starting again
// with the right key file brings them back.
func (a *Access) UnreadableCredentials(ctx context.Context) ([]domain.AppID, error) {
	var out []domain.AppID
	err := a.store.View(ctx, func(tx ReadTx) error {
		out = nil
		sealed, err := tx.ServerCredentials(ctx)
		if err != nil {
			return err
		}
		for _, c := range sealed {
			if c.KeyID == a.key.ID() {
				continue
			}
			t, err := tx.Token(ctx, c.Token)
			if err != nil {
				return err
			}
			out = append(out, t.App)
		}
		return nil
	})
	slices.Sort(out)
	return slices.Compact(out), err
}

// SetCredential sets or replaces the bearer token the hub presents to the
// MCP server that token serves (ADR-0030 §7). Only the operator may.
//
// The token must be active and its app's serving token, and the app's
// current manifest mcp with a url: otherwise it fails with a
// *domain.TokenNotFoundError for a token that isn't an active listed one,
// and a *domain.NotServingTokenError for any other. It lists the tools with
// bearer, outside any transaction, and fails with a
// *domain.MCPUnreachableError when it can't: nothing is stored then. In one
// Update it checks all that again, starting over once if the app moved,
// seals and puts the credential in place of the old one, publishes the list
// as Sync does, marks the token used and writes token.credential_set. The
// list is hearing from the app, so calls held while the server refused the
// hub go out (ADR-0013).
func (m *MCP) SetCredential(ctx context.Context, who domain.Principal, token domain.TokenID, bearer domain.Secret) (domain.MCPSync, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.MCPSync{}, err
	}
	out, err := m.setCredential(ctx, who, token, bearer)
	if errors.Is(err, errTargetMoved) {
		out, err = m.setCredential(ctx, who, token, bearer)
	}
	return out, err
}

func (m *MCP) setCredential(ctx context.Context, who domain.Principal, id domain.TokenID, bearer domain.Secret) (domain.MCPSync, error) {
	a := m.access
	var (
		token domain.Token
		url   string
	)
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		token, url, err = servingTarget(ctx, tx, id, a.now())
		return err
	})
	if err != nil {
		return domain.MCPSync{}, err
	}
	to := domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: url}, Bearer: bearer}
	draft, err := m.draft(ctx, token.App, to)
	if err != nil {
		return domain.MCPSync{}, err
	}
	now := a.now()
	sealed, err := sealFor(a.key, a.read, id, url, bearer, now)
	if err != nil {
		return domain.MCPSync{}, err
	}
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return domain.MCPSync{}, err
	}

	var step mcpStep
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		token, moved, err := servingTarget(ctx, tx, id, now)
		switch {
		case err != nil:
			return err
		case moved != url:
			return errTargetMoved
		}
		if err := tx.PutServerCredential(ctx, *sealed); err != nil {
			return err
		}
		if step, err = publishMCP(ctx, tx, a.holds, draft, now, nil, ids); err != nil {
			return err
		}
		if _, err := useServeTokens(ctx, tx, token.App, draft.Manifest.Transport, now); err != nil {
			return err
		}
		entry, err := domain.NewCredentialSetAuditEntry(ids.next(), who, token, *sealed)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return domain.MCPSync{}, err
	}
	step.notify(a.feed, a.hooks)
	a.feed.Publish(TopicTokens)
	a.feed.Publish(TopicAudit)
	if step.reachable {
		a.hooks.wake()
	}
	return step.sync, nil
}

// servingTarget returns token id and the url of its app's server, if id is
// the serving token of a paired MCP app at now.
func servingTarget(ctx context.Context, tx ReadTx, id domain.TokenID, now time.Time) (domain.Token, string, error) {
	t, err := tx.Token(ctx, id)
	switch {
	case err != nil:
		return domain.Token{}, "", err
	case !t.Listed() || !t.Active(now):
		return domain.Token{}, "", &domain.TokenNotFoundError{ID: id}
	case t.Kind != domain.TokenApp:
		return domain.Token{}, "", &domain.NotServingTokenError{Token: id}
	}
	current, err := currentManifest(ctx, tx, t.App)
	switch {
	case err != nil:
		return domain.Token{}, "", err
	case current == nil || current.Transport.Kind != domain.TransportMCP || current.Transport.Stdio():
		return domain.Token{}, "", &domain.NotServingTokenError{Token: id}
	}
	tokens, err := tx.AppTokens(ctx, t.App)
	if err != nil {
		return domain.Token{}, "", err
	}
	if serving, ok := domain.ServingToken(tokens, now); !ok || serving.ID != id {
		return domain.Token{}, "", &domain.NotServingTokenError{Token: id}
	}
	return t, current.Transport.URL, nil
}
