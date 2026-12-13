package core

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Server credentials: the bearer token or OAuth grant the hub presents to
// a paired MCP server, sealed under the hub's sealing key and owned by the
// app's serving token (ADR-0030 §3 to §7, ADR-0034 §8, §10).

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
// where the hub sends to: to, with the bearer token, or an OAuth grant's
// access token, when sealed opens with key (ADR-0034 §8). A credential
// sealed with another key is left out, as ADR-0030 §4's last condition
// says, and the server then answers as if it had none.
func endpoint(key domain.SealingKey, to domain.Transport, sealed *domain.SealedCredential) domain.Endpoint {
	out := domain.Endpoint{Transport: to}
	if sealed == nil {
		return out
	}
	if secret, err := sealed.Presented(key); err == nil {
		out.Bearer = secret
	}
	return out
}

// oauthToken returns the token whose OAuth grant sealed is, and "" when
// sealed is nil or a bearer token: a 401 to it triggers a refresh
// (ADR-0034 §9).
func oauthToken(sealed *domain.SealedCredential) domain.TokenID {
	if sealed == nil || sealed.Kind != domain.CredentialOAuth {
		return ""
	}
	return sealed.Token
}

// sealer seals the credential a write stores for token, at now, or returns
// nil for none. It draws its nonce, so call it before an Update.
type sealer func(token domain.TokenID, now time.Time) (*domain.SealedCredential, error)

// bearerSealer seals bearer for the server at url, or nothing for no bearer.
func (a *Access) bearerSealer(url string, bearer domain.Secret) sealer {
	return func(token domain.TokenID, now time.Time) (*domain.SealedCredential, error) {
		return sealFor(a.key, a.read, token, url, bearer, now)
	}
}

// grantSealer seals the grant a sign-in got for the server at url, its
// access token expiring expiresIn after now (ADR-0034 §8).
func (a *Access) grantSealer(url string, grant domain.OAuthGrant, expiresIn time.Duration) sealer {
	return func(token domain.TokenID, now time.Time) (*domain.SealedCredential, error) {
		origin, ok := domain.ServerOrigin(url)
		if !ok {
			return nil, fmt.Errorf("seal a grant for %s: the url has no origin", token)
		}
		var nonce [domain.NonceBytes]byte
		if err := a.read(nonce[:]); err != nil {
			return nil, err
		}
		sealed := domain.SealGrant(a.key, nonce, domain.CredentialLabel{Token: token, Origin: origin}, grant, now, expiresIn)
		return &sealed, nil
	}
}

// dropped finishes, after the commit, what removing credentials from
// tokens starts: the tokens' pending sign-ins are forgotten, and each
// OAuth grant in removed that opens is revoked at its authorization server,
// best effort (ADR-0034 §10). A nil in removed is skipped.
func (a *Access) dropped(ctx context.Context, tokens []domain.TokenID, removed ...*domain.SealedCredential) {
	a.consents.dropTokens(tokens)
	var grants []domain.OAuthGrant
	for _, c := range removed {
		if c == nil || c.Kind != domain.CredentialOAuth {
			continue
		}
		if g, err := c.OpenGrant(a.key); err == nil {
			grants = append(grants, g)
		}
	}
	a.hooks.revoke(ctx, grants)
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
// credential it deleted (ADR-0030 §5). It returns that credential, nil for
// none, so an OAuth grant is revoked after the commit (ADR-0034 §10).
func revokeWithCredential(ctx context.Context, tx Tx, t domain.Token, who domain.Principal, id domain.AuditID, now time.Time) (*domain.SealedCredential, error) {
	removed, err := storedCredential(ctx, tx, t.ID)
	if err != nil {
		return nil, err
	}
	var kind domain.CredentialKind
	if removed != nil {
		kind = removed.Kind
		if err := tx.DeleteServerCredential(ctx, t.ID); err != nil {
			return nil, err
		}
	}
	t.RevokedAt = now
	if err := tx.PutToken(ctx, t); err != nil {
		return nil, err
	}
	entry, err := domain.NewTokenRevokedAuditEntry(id, now, who, t, kind)
	if err != nil {
		return nil, err
	}
	return removed, appendAudit(ctx, tx, entry)
}

// storedCredential returns token's server credential, nil when it has
// none.
func storedCredential(ctx context.Context, tx ReadTx, token domain.TokenID) (*domain.SealedCredential, error) {
	c, err := tx.ServerCredential(ctx, token)
	var notFound *domain.CredentialNotFoundError
	switch {
	case errors.As(err, &notFound):
		return nil, nil
	case err != nil:
		return nil, err
	}
	return &c, nil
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
// *domain.MCPUnreachableError when it can't: nothing is stored then. Then
// it stores the credential as storeCredential does, starting over once if
// the app moved. An OAuth grant it replaces is revoked at its
// authorization server after the commit (ADR-0034 §10).
func (m *MCP) SetCredential(ctx context.Context, who domain.Principal, token domain.TokenID, bearer domain.Secret) (domain.MCPSync, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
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
	return m.storeCredential(ctx, who, id, url, draft, a.bearerSealer(url, bearer))
}

// storeCredential stores the credential seal makes for the serving token
// id of the app at url, whose tools draft listed with it (ADR-0030 §7
// steps 4 and 5, ADR-0034 §7). In one Update it checks that id is still
// the serving token of an app at url, failing with errTargetMoved for
// another url, puts the credential in place of the old one, publishes the
// list as Sync does, marks the token used and writes token.credential_set
// by who. The list is hearing from the app, so calls held while the server
// refused the hub go out (ADR-0013). After the commit it revokes an OAuth
// grant it replaced, best effort (ADR-0034 §10).
func (m *MCP) storeCredential(ctx context.Context, who domain.Principal, id domain.TokenID, url string,
	draft domain.MCPDraft, seal sealer,
) (domain.MCPSync, error) {
	a := m.access
	now := a.now()
	sealed, err := seal(id, now)
	if err != nil {
		return domain.MCPSync{}, err
	}
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return domain.MCPSync{}, err
	}

	var (
		step     mcpStep
		replaced *domain.SealedCredential
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		token, moved, err := servingTarget(ctx, tx, id, now)
		switch {
		case err != nil:
			return err
		case moved != url:
			return errTargetMoved
		}
		if replaced, err = storedCredential(ctx, tx, id); err != nil {
			return err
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
	a.dropped(ctx, nil, replaced)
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
