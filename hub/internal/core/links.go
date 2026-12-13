package core

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The team hub's side of links (ADR-0035 §3, §4): link codes, the exchange
// of a code for a link's token, the list of links and their revocation, and
// the reservation of the ids a link owns.

// LinkStatus is a link with an active token, as GET /api/v1/links lists
// it: the token, the link's apps on this hub, sorted, and how many of them
// have a session open.
type LinkStatus struct {
	Name      domain.LinkName
	Token     domain.Token
	Apps      []domain.AppID
	Connected int
}

// LinkCreated is the outcome of exchanging a link code. Secret is the
// link's new token, which the hub never shows again.
type LinkCreated struct {
	Secret string
	Link   LinkStatus
}

// CreateLinkCode creates a code that links a local hub under name, which
// the operator hands to the developer who runs koopla daemon link. It
// grants no scopes: the link's are fixed (ADR-0035 §4). It fails with a
// *domain.InvalidLinkNameError, and with a *domain.LinkNameTakenError while
// the hub has apps whose ids start with the name and a hyphen and no link
// of that name made them.
func (a *Access) CreateLinkCode(ctx context.Context, who domain.Principal, name string) (CreatedCode, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return CreatedCode{}, err
	}
	link, err := domain.ParseLinkName(name)
	if err != nil {
		return CreatedCode{}, err
	}
	return a.createCode(ctx, who, domain.PairingCode{Link: link}, func(tx Tx) error {
		exists, err := tx.LinkExists(ctx, link)
		if err != nil || exists {
			return err
		}
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		for _, app := range apps {
			if link.Owns(app.ID) {
				return &domain.LinkNameTakenError{Name: link, App: app.ID}
			}
		}
		return nil
	})
}

// Link exchanges a link code for a link's token (ADR-0035 §4). The code is
// the credential, so Link takes no principal. In one Update it adds the
// token, revokes the link's older active tokens, so one local hub holds a
// name at a time, marks the code used and records link.created.
//
// It fails as Pair does on the code: domain.ErrPairingCodeInvalid, Expired
// or Used, each of which spends an attempt, a *domain.WrongCodeKindError
// for an app's code, which spends one too, and a
// *domain.TooManyAttemptsError once they are used up.
func (a *Access) Link(ctx context.Context, code string) (LinkCreated, error) {
	if retryAfter, ok := a.attempts.take(a.now()); !ok {
		return LinkCreated{}, &domain.TooManyAttemptsError{RetryAfter: retryAfter}
	}
	out, err := a.link(ctx, code)
	if !spendsAttempt(err) {
		a.attempts.giveBack()
	}
	return out, err
}

func (a *Access) link(ctx context.Context, code string) (LinkCreated, error) {
	normalized, err := domain.NormalizePairingCode(code)
	if err != nil {
		return LinkCreated{}, err
	}
	token, secret, err := a.newToken(domain.TokenLink)
	if err != nil {
		return LinkCreated{}, err
	}
	now := token.CreatedAt
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return LinkCreated{}, err
	}
	var out LinkStatus
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		c, err := activeCode(ctx, tx, normalized, now, true)
		if err != nil {
			return err
		}
		token.Link = c.Link
		older, err := tx.LinkTokens(ctx, c.Link)
		if err != nil {
			return err
		}
		var replaced []domain.TokenID
		for _, t := range older {
			if !t.Active(now) {
				continue
			}
			t.RevokedAt = now
			if err := tx.PutToken(ctx, t); err != nil {
				return err
			}
			replaced = append(replaced, t.ID)
		}
		slices.Sort(replaced)
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		c.UsedAt, c.Token = now, token.ID
		if err := tx.PutPairingCode(ctx, c); err != nil {
			return err
		}
		entry, err := domain.NewLinkCreatedAuditEntry(ids.next(), token, c.ID, replaced)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		out = linkStatus(token, apps)
		return nil
	})
	if err != nil {
		return LinkCreated{}, err
	}
	a.feed.Publish(TopicPairingCodes)
	a.feed.Publish(TopicAudit)
	return LinkCreated{Secret: secret, Link: out}, nil
}

// Links returns every link with an active token, sorted by name, each with
// its apps and how many of them are connected. Only the operator reads
// them.
func (a *Access) Links(ctx context.Context, who domain.Principal) ([]LinkStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	now := a.now()
	var out []LinkStatus
	err := a.store.View(ctx, func(tx ReadTx) error {
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		active := map[domain.LinkName]domain.Token{}
		for _, t := range tokens {
			if t.Kind != domain.TokenLink || !t.Active(now) {
				continue
			}
			// A link has one active token after each exchange; should two
			// ever be, the newer one is listed.
			if prev, ok := active[t.Link]; !ok || t.CreatedAt.After(prev.CreatedAt) {
				active[t.Link] = t
			}
		}
		for _, t := range active {
			out = append(out, linkStatus(t, apps))
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, func(x, y LinkStatus) int { return cmp.Compare(x.Name, y.Name) })
	return out, nil
}

// RevokeLink revokes a link's active tokens in one Update and records
// link.revoked with the link's apps (ADR-0035 §4). The operator may, and
// so may the link itself, which is how a local hub unlinks. The hub then
// closes the link's sessions within 5 seconds, and holds its apps' calls.
// A link already revoked changes and records nothing. It fails with a
// *domain.LinkNotFoundError for a name that never had a token.
func (a *Access) RevokeLink(ctx context.Context, who domain.Principal, name domain.LinkName) error {
	if who.Kind != domain.PrincipalLink || who.Link != name {
		if err := who.RequireRole(domain.RoleOwner); err != nil {
			return err
		}
	}
	now := a.now()
	auditID, err := a.auditID(now)
	if err != nil {
		return err
	}
	revoked := false
	err = a.store.Update(ctx, func(tx Tx) error {
		tokens, err := tx.LinkTokens(ctx, name)
		if err != nil {
			return err
		}
		if len(tokens) == 0 {
			return &domain.LinkNotFoundError{Name: name}
		}
		var ids []domain.TokenID
		for _, t := range tokens {
			if !t.Active(now) {
				continue
			}
			t.RevokedAt = now
			if err := tx.PutToken(ctx, t); err != nil {
				return err
			}
			ids = append(ids, t.ID)
		}
		revoked = len(ids) > 0
		if !revoked {
			return nil
		}
		slices.Sort(ids)
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		entry, err := domain.NewLinkRevokedAuditEntry(auditID, now, who, name, ids, linkStatus(domain.Token{Link: name}, apps).Apps)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return err
	}
	if revoked {
		a.feed.Publish(TopicAudit)
	}
	return nil
}

// linkStatus is token's link with the apps it owns among apps, sorted by
// id, and how many have a session open.
func linkStatus(token domain.Token, apps []domain.App) LinkStatus {
	out := LinkStatus{Name: token.Link, Token: token, Apps: []domain.AppID{}}
	for _, app := range apps {
		if !token.Link.Owns(app.ID) {
			continue
		}
		out.Apps = append(out.Apps, app.ID)
		if !app.ConnectedAt.IsZero() {
			out.Connected++
		}
	}
	slices.SortFunc(out.Apps, func(x, y domain.AppID) int { return strings.Compare(string(x), string(y)) })
	return out
}

// checkNotReserved fails with a *domain.AppIDReservedError when app's id
// belongs to a link the hub knows: it starts with the link's name and a
// hyphen (ADR-0035 §3). Pairings check it; a link creates such apps by
// publishing, and the operator passes every check.
func checkNotReserved(ctx context.Context, tx ReadTx, app domain.AppID) error {
	link, _, ok := domain.LinkOf(app)
	if !ok {
		return nil
	}
	exists, err := tx.LinkExists(ctx, link)
	if err != nil {
		return err
	}
	if exists {
		return &domain.AppIDReservedError{App: app, Link: link}
	}
	return nil
}

// checkLinkRoom fails with a *domain.TooManyLinkedAppsError when who is a
// link publishing a new app and already has domain.MaxLinkedApps (ADR-0035
// §3). Anyone else passes.
func checkLinkRoom(ctx context.Context, tx ReadTx, who domain.Principal, app domain.AppID) error {
	if who.Kind != domain.PrincipalLink {
		return nil
	}
	apps, err := tx.Apps(ctx)
	if err != nil {
		return err
	}
	owned := 0
	for _, a := range apps {
		if a.ID == app {
			return nil
		}
		if who.Link.Owns(a.ID) {
			owned++
		}
	}
	if owned >= domain.MaxLinkedApps {
		return &domain.TooManyLinkedAppsError{Link: who.Link}
	}
	return nil
}
