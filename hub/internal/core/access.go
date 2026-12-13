package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// lastUsedPrecision is how stale a token's LastUsedAt may get before
// Authenticate writes it again: at most one write per token per minute.
const lastUsedPrecision = time.Minute

// Access authenticates requests and manages the credentials behind them:
// the operator token, dashboard sessions, pairing codes and app tokens
// (ADR-0007), the server credentials the hub presents under app tokens
// (ADR-0030), and the one-time links that sign the dashboard in (ADR-0036
// §9).
type Access struct {
	store    Store
	feed     *Feed
	now      func() time.Time
	random   io.Reader
	randomMu sync.Mutex
	attempts *attempts
	// holds serves the publish step of Pair (ADR-0022 §3), and hooks
	// report what it held.
	holds publishHolds
	hooks Hooks
	// key seals and opens server credentials (ADR-0030 §3).
	key domain.SealingKey
	// consents are the pending and recent OAuth sign-ins, which Consents
	// starts and finishes, and a revoke drops (ADR-0034 §5, §10).
	consents *consentTable
}

// NewAccess returns an Access on store. Its use cases publish what they
// change on feed after they commit: TopicTokens and TopicPairingCodes, and
// TopicApps for a pairing that changes the app list, as Registry.Publish
// does (ADR-0008 §3). now is the hub's
// clock, as for NewRegistry. random is the source of every secret and id:
// crypto/rand in the hub, fixed bytes in tests. hooks are as for
// NewRegistry, for the rules a pairing pauses or resumes. key is the hub's
// sealing key, which seals the server credentials MCP stores and tells
// Tokens which of them it can open.
func NewAccess(store Store, feed *Feed, now func() time.Time, random io.Reader, hooks Hooks, key domain.SealingKey) *Access {
	return &Access{
		store: store, feed: feed, now: now, random: random, attempts: newAttempts(),
		holds: publishHolds{contracts: newContracts(), ruleSets: &ruleSets{}}, hooks: hooks, key: key,
		consents: newConsentTable(),
	}
}

// CreatedCode is a new pairing code. Code is its text, such as
// "KPL-7Q4-M2X", which the hub never shows again.
type CreatedCode struct {
	Code        string
	PairingCode domain.PairingCode
}

// Paired is the outcome of exchanging a pairing code. Secret is the new app
// token, which the hub never shows again, and empty for an MCP server, which
// never presents it (ADR-0025 §7). Rules are the active rules that use the
// app, with those its contract paused (ADR-0022 §3). MCP is the sync that
// published an MCP server's tools, and nil for a manifest.
type Paired struct {
	Secret    string
	Token     ListedToken
	Published Published
	Rules     domain.AppRules
	MCP       *domain.MCPSync
}

// ListedToken is an app or CI token as Settings lists it, with the server
// credential the hub presents under it, nil for none (ADR-0030 §7).
type ListedToken struct {
	domain.Token
	Credential *domain.ServerCredentialStatus
}

// Authenticate returns the principal a secret acts for. Every request
// checks the store, with no cache, so a revoked token fails on its next
// request (ADR-0007 §7). A session also asks its parent, the token that
// signed it in, and a member token its member, so revoking the parent,
// removing the member and changing their role all take effect on the next
// request (ADR-0038 §2). It fails with domain.ErrUnauthenticated for a
// secret that is unknown, revoked or expired. A sign-in link or an invite
// is not a token, so each is unknown here: only SignInWithLink and
// Members.Accept take one (ADR-0036 §9, ADR-0038 §3).
func (a *Access) Authenticate(ctx context.Context, secret string) (domain.Principal, error) {
	if secret == "" {
		return domain.Principal{}, domain.ErrUnauthenticated
	}
	hash := domain.HashSecret(secret)
	now := a.now()

	var (
		token domain.Token
		who   domain.Principal
	)
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		token, who, err = authenticated(ctx, tx, hash, now)
		return err
	})
	if err != nil {
		return domain.Principal{}, err
	}
	if !token.LastUsedAt.IsZero() && now.Sub(token.LastUsedAt) <= lastUsedPrecision {
		return who, nil
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		// Read again: the token may have been revoked since.
		var err error
		token, who, err = authenticated(ctx, tx, hash, now)
		if err != nil {
			return err
		}
		token.LastUsedAt = now
		return tx.PutToken(ctx, token)
	})
	if err != nil {
		return domain.Principal{}, err
	}
	if token.Listed() {
		// The token list shows lastUsedAt; other tokens aren't listed.
		a.feed.Publish(TopicTokens)
	}
	return who, nil
}

// authenticated finds the active token with hash and the principal it acts
// for.
func authenticated(ctx context.Context, tx ReadTx, hash string, now time.Time) (domain.Token, domain.Principal, error) {
	token, err := activeToken(ctx, tx, hash, now)
	if err != nil {
		return domain.Token{}, domain.Principal{}, err
	}
	who, err := principalOf(ctx, tx, token, now)
	return token, who, err
}

// principalOf is who an active token acts for. A session acts as its parent
// does, a member token as its member does, with the member's role as it is
// now.
func principalOf(ctx context.Context, tx ReadTx, token domain.Token, now time.Time) (domain.Principal, error) {
	switch token.Kind {
	case domain.TokenSession:
		parent, err := tx.Token(ctx, token.Parent)
		var notFound *domain.TokenNotFoundError
		switch {
		case errors.As(err, &notFound):
			return domain.Principal{}, domain.ErrUnauthenticated
		case err != nil:
			return domain.Principal{}, err
		case !parent.Active(now):
			return domain.Principal{}, domain.ErrUnauthenticated
		case parent.Kind == domain.TokenMember:
			who, err := memberPrincipal(ctx, tx, parent)
			who.Session = token.ID
			return who, err
		default:
			who := token.Principal()
			who.Session = token.ID
			return who, nil
		}
	case domain.TokenMember:
		return memberPrincipal(ctx, tx, token)
	case domain.TokenOperator, domain.TokenApp, domain.TokenCI, domain.TokenLink:
		return token.Principal(), nil
	default:
		return domain.Principal{}, domain.ErrUnauthenticated
	}
}

// memberPrincipal is the principal of a member token: its member, with
// their role now. A removed member's tokens are revoked with them, so one
// that still authenticates and names a removed member is refused anyway.
func memberPrincipal(ctx context.Context, tx ReadTx, token domain.Token) (domain.Principal, error) {
	member, err := tx.Member(ctx, token.Member)
	var notFound *domain.MemberNotFoundError
	switch {
	case errors.As(err, &notFound):
		return domain.Principal{}, domain.ErrUnauthenticated
	case err != nil:
		return domain.Principal{}, err
	case !member.Current():
		return domain.Principal{}, domain.ErrUnauthenticated
	}
	return domain.Principal{Kind: domain.PrincipalMember, Member: member.ID, Role: member.Role, Token: token.ID}, nil
}

func activeToken(ctx context.Context, tx ReadTx, hash string, now time.Time) (domain.Token, error) {
	token, err := tx.TokenByHash(ctx, hash)
	var notFound *domain.TokenNotFoundError
	switch {
	case errors.As(err, &notFound):
		return domain.Token{}, domain.ErrUnauthenticated
	case err != nil:
		return domain.Token{}, err
	case !token.Active(now):
		return domain.Token{}, domain.ErrUnauthenticated
	}
	return token, nil
}

// EnsureOperator creates the operator token when the store has no active
// one, and returns its secret with created true. Otherwise it returns
// created false and no secret: the hub shows a secret only once. A new
// token is the hub's token.operator_created entry in the audit log.
func (a *Access) EnsureOperator(ctx context.Context) (secret string, created bool, err error) {
	token, s, err := a.newToken(domain.TokenOperator)
	if err != nil {
		return "", false, err
	}
	auditID, err := a.auditID(token.CreatedAt)
	if err != nil {
		return "", false, err
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		created = !slices.ContainsFunc(tokens, func(t domain.Token) bool {
			return t.Kind == domain.TokenOperator && t.Active(token.CreatedAt)
		})
		if !created {
			return nil
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		entry, err := domain.NewOperatorCreatedAuditEntry(auditID, token, domain.OperatorTokenFirstStart, 0)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil || !created {
		return "", false, err
	}
	a.feed.Publish(TopicAudit)
	return s, true, nil
}

// EnsureCallKey returns the key the hub signs its calls to apps with, and
// creates it the first time the hub starts (ADR-0009 §8). With several keys
// it returns the newest.
func (a *Access) EnsureCallKey(ctx context.Context) (domain.CallKey, error) {
	var seed [domain.CallKeySeedBytes]byte
	if err := a.read(seed[:]); err != nil {
		return domain.CallKey{}, err
	}
	created := domain.NewCallKey(seed, a.now())
	var out domain.CallKey
	err := a.store.Update(ctx, func(tx Tx) error {
		keys, err := tx.CallKeys(ctx)
		if err != nil {
			return err
		}
		if len(keys) > 0 {
			out = keys[0]
			return nil
		}
		out = created
		return tx.AddCallKey(ctx, created)
	})
	if err != nil {
		return domain.CallKey{}, err
	}
	return out, nil
}

// CallKeys returns the public keys the hub signs its calls with, newest
// first. Any app and the operator may read them, so an app can verify the
// calls it receives (ADR-0009 §8).
func (a *Access) CallKeys(ctx context.Context, who domain.Principal) ([]domain.PublicCallKey, error) {
	if err := who.RequireCredential(); err != nil {
		return nil, err
	}
	var keys []domain.CallKey
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		keys, err = tx.CallKeys(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]domain.PublicCallKey, 0, len(keys))
	for _, k := range keys {
		out = append(out, k.Public())
	}
	return out, nil
}

// ResetOperator revokes the operator token and the sessions it signed in, and returns
// a new operator token. It is how an operator who lost the token gets back
// in (ADR-0007 §3). It runs on the hub's machine with no credential, so the
// hub is the actor of its token.operator_created entry, which counts the
// sessions it signed out (ADR-0019 §2).
func (a *Access) ResetOperator(ctx context.Context) (string, error) {
	token, secret, err := a.newToken(domain.TokenOperator)
	if err != nil {
		return "", err
	}
	now := token.CreatedAt
	auditID, err := a.auditID(now)
	if err != nil {
		return "", err
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		kinds := make(map[domain.TokenID]domain.TokenKind, len(tokens))
		for _, t := range tokens {
			kinds[t.ID] = t.Kind
		}
		sessions := 0
		for _, t := range tokens {
			if t.Listed() || t.Kind == domain.TokenMember || !t.RevokedAt.IsZero() {
				continue // app, CI and member tokens outlive the operator's
			}
			if t.Kind == domain.TokenSession && kinds[t.Parent] == domain.TokenMember {
				continue // so do the sessions that members signed in
			}
			if t.Kind == domain.TokenSession && t.Active(now) {
				sessions++
			}
			t.RevokedAt = now
			if err := tx.PutToken(ctx, t); err != nil {
				return err
			}
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		entry, err := domain.NewOperatorCreatedAuditEntry(auditID, token, domain.OperatorTokenReset, sessions)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return "", err
	}
	a.feed.Publish(TopicAudit)
	return secret, nil
}

// SignIn creates a dashboard session for the operator or a member and
// returns its secret and expiry. Only the operator token or a member token
// signs in, never a session, so a session can't extend itself. The session
// remembers the token that created it, so ending that token ends it. It also
// deletes expired sessions.
func (a *Access) SignIn(ctx context.Context, who domain.Principal) (secret string, expires time.Time, err error) {
	if (who.Kind != domain.PrincipalOperator && who.Kind != domain.PrincipalMember) || who.Session != "" {
		return "", time.Time{}, &domain.ForbiddenError{}
	}
	session, secret, err := a.newToken(domain.TokenSession)
	if err != nil {
		return "", time.Time{}, err
	}
	session.ExpiresAt = session.CreatedAt.Add(domain.SessionLifetime)
	session.Parent = who.Token
	err = a.store.Update(ctx, func(tx Tx) error {
		credential, err := tx.Token(ctx, who.Token)
		if err != nil {
			return err
		}
		if credential.Kind != domain.TokenOperator && credential.Kind != domain.TokenMember {
			return &domain.ForbiddenError{}
		}
		if err := tx.DeleteSessions(ctx, session.CreatedAt); err != nil {
			return err
		}
		return tx.PutToken(ctx, session)
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return secret, session.ExpiresAt, nil
}

// CreateSignInLink creates a one-time link that signs the dashboard in, and
// returns its secret and expiry: it works once, within
// domain.SignInLinkLifetime (ADR-0036 §9). Only the operator token creates
// one, as only it signs in, so a session can't extend itself through a
// link. It also deletes expired links. It writes no audit entry, as sessions
// don't.
func (a *Access) CreateSignInLink(ctx context.Context, who domain.Principal) (secret string, expires time.Time, err error) {
	if err := requireOperatorPrincipal(who); err != nil {
		return "", time.Time{}, err
	}
	var random [domain.SecretBytes]byte
	if err := a.read(random[:]); err != nil {
		return "", time.Time{}, err
	}
	link, secret := domain.NewSignInLink(random, a.now())
	err = a.store.Update(ctx, func(tx Tx) error {
		if err := requireOperatorToken(ctx, tx, who); err != nil {
			return err
		}
		if err := tx.DeleteSignInLinks(ctx, link.CreatedAt); err != nil {
			return err
		}
		return tx.PutSignInLink(ctx, link)
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return secret, link.ExpiresAt, nil
}

// SignInWithLink spends a sign-in link and creates a dashboard session for
// the operator, as SignIn does, and returns the session's secret and expiry.
// It checks the link, marks it used and creates the session in one Update
// (ADR-0036 §9). The link is the credential, so it takes no principal. It
// fails with domain.ErrUnauthenticated for a link that is unknown, used or
// expired, and for any secret that isn't a link's.
func (a *Access) SignInWithLink(ctx context.Context, link string) (secret string, expires time.Time, err error) {
	if !domain.IsSignInLink(link) {
		return "", time.Time{}, domain.ErrUnauthenticated
	}
	session, secret, err := a.newToken(domain.TokenSession)
	if err != nil {
		return "", time.Time{}, err
	}
	now := session.CreatedAt
	session.ExpiresAt = now.Add(domain.SessionLifetime)
	hash := domain.HashSecret(link)
	err = a.store.Update(ctx, func(tx Tx) error {
		l, err := tx.SignInLinkByHash(ctx, hash)
		var notFound *domain.SignInLinkNotFoundError
		switch {
		case errors.As(err, &notFound):
			return domain.ErrUnauthenticated
		case err != nil:
			return err
		case !l.Usable(now):
			return domain.ErrUnauthenticated
		}
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		i := slices.IndexFunc(tokens, func(t domain.Token) bool { return t.Kind == domain.TokenOperator && t.Active(now) })
		if i < 0 {
			return domain.ErrUnauthenticated
		}
		session.Parent = tokens[i].ID
		l.UsedAt = now
		if err := tx.PutSignInLink(ctx, l); err != nil {
			return err
		}
		if err := tx.DeleteSessions(ctx, now); err != nil {
			return err
		}
		return tx.PutToken(ctx, session)
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return secret, session.ExpiresAt, nil
}

// requireOperatorPrincipal fails with a *ForbiddenError, with nothing set,
// unless who is the operator. Signing in and sign-in links are the two
// things that stay the operator's, and not an owner's (ADR-0038 §4).
func requireOperatorPrincipal(who domain.Principal) error {
	if who.Kind != domain.PrincipalOperator {
		return &domain.ForbiddenError{}
	}
	return nil
}

// requireOperatorToken checks that who authenticated with the operator
// token itself, not a session, inside the transaction that acts on it.
func requireOperatorToken(ctx context.Context, tx ReadTx, who domain.Principal) error {
	credential, err := tx.Token(ctx, who.Token)
	if err != nil {
		return err
	}
	if credential.Kind != domain.TokenOperator {
		return &domain.ForbiddenError{}
	}
	return nil
}

// SignOut revokes the session the principal authenticated with. For any
// other credential it changes nothing.
func (a *Access) SignOut(ctx context.Context, who domain.Principal) error {
	if who.Session == "" {
		return nil
	}
	now := a.now()
	return a.store.Update(ctx, func(tx Tx) error {
		t, err := tx.Token(ctx, who.Session)
		if err != nil {
			return err
		}
		if t.Kind != domain.TokenSession || !t.RevokedAt.IsZero() {
			return nil
		}
		t.RevokedAt = now
		return tx.PutToken(ctx, t)
	})
}

// errCodeTaken reports a new code whose hash a stored code already has.
// CreatePairingCode then draws another.
var errCodeTaken = errors.New("the pairing code is taken")

// CreatePairingCode creates a code the operator hands to whoever runs
// koopla pair. Without scopes it grants domain.DefaultScopes. It fails with
// an *domain.InvalidScopeError for a scope the hub does not grant, or an
// actions:call:<app> for an app it does not have.
func (a *Access) CreatePairingCode(ctx context.Context, who domain.Principal, scopes []string) (CreatedCode, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return CreatedCode{}, err
	}
	granted := domain.DefaultScopes()
	if len(scopes) > 0 {
		granted = make([]domain.Scope, 0, len(scopes))
		for _, text := range scopes {
			s, err := domain.ParseScope(text)
			if err != nil {
				return CreatedCode{}, err
			}
			granted = append(granted, s)
		}
		granted = domain.SortScopes(granted)
	}

	return a.createCode(ctx, who, domain.PairingCode{Scopes: granted}, func(tx Tx) error {
		for _, s := range granted {
			if app := s.App(); app != "" {
				if err := appExists(ctx, tx, app, s); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// createCode stores a new code like template, with its id, hash and times,
// after check passes in the same Update, and draws another code when its
// text is taken.
func (a *Access) createCode(ctx context.Context, who domain.Principal, template domain.PairingCode, check func(Tx) error) (CreatedCode, error) {
	for {
		created, err := a.createPairingCode(ctx, who, template, check)
		if !errors.Is(err, errCodeTaken) {
			return created, err
		}
	}
}

func (a *Access) createPairingCode(ctx context.Context, who domain.Principal, template domain.PairingCode, check func(Tx) error) (CreatedCode, error) {
	var idBytes [domain.IDBytes]byte
	if err := a.read(idBytes[:]); err != nil {
		return CreatedCode{}, err
	}
	text, err := a.pairingCodeText()
	if err != nil {
		return CreatedCode{}, err
	}
	now := a.now()
	auditID, err := a.auditID(now)
	if err != nil {
		return CreatedCode{}, err
	}
	code := template
	code.ID = domain.NewPairingCodeID(idBytes)
	code.Hash = domain.HashSecret(text)
	code.CreatedAt, code.ExpiresAt = now, now.Add(domain.PairingCodeLifetime)
	err = a.store.Update(ctx, func(tx Tx) error {
		if err := check(tx); err != nil {
			return err
		}
		if err := tx.DeletePairingCodes(ctx, now.Add(-domain.PairingCodeRetention)); err != nil {
			return err
		}
		_, err := tx.PairingCodeByHash(ctx, code.Hash)
		var notFound *domain.PairingCodeNotFoundError
		switch {
		case err == nil:
			return errCodeTaken
		case !errors.As(err, &notFound):
			return err
		}
		if err := tx.PutPairingCode(ctx, code); err != nil {
			return err
		}
		entry, err := domain.NewCodeCreatedAuditEntry(auditID, who, code)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return CreatedCode{}, err
	}
	a.feed.Publish(TopicPairingCodes)
	a.feed.Publish(TopicAudit)
	return CreatedCode{Code: domain.FormatPairingCode(text), PairingCode: code}, nil
}

// appExists checks that the app a scope names is on this hub (ADR-0007 §5).
func appExists(ctx context.Context, tx ReadTx, app domain.AppID, s domain.Scope) error {
	_, err := tx.App(ctx, app)
	var notFound *domain.NotFoundError
	if errors.As(err, &notFound) {
		return &domain.InvalidScopeError{Scope: string(s)}
	}
	return err
}

// pairingCodeText draws a code's 6 normalised characters.
func (a *Access) pairingCodeText() (string, error) {
	var random [32]byte
	for {
		if err := a.read(random[:]); err != nil {
			return "", err
		}
		if text, ok := domain.NewPairingCodeText(random[:]); ok {
			return text, nil
		}
	}
}

// CodeStatus is a pairing code with its state when it was read, on the
// hub's clock.
type CodeStatus struct {
	Code   domain.PairingCode
	Status domain.PairingCodeStatus
}

// PairingCode returns a code and its state, without its text. It fails with
// a *domain.PairingCodeNotFoundError for an id the hub does not have.
func (a *Access) PairingCode(ctx context.Context, who domain.Principal, id domain.PairingCodeID) (CodeStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return CodeStatus{}, err
	}
	now := a.now()
	var out domain.PairingCode
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		out, err = tx.PairingCode(ctx, id)
		return err
	})
	if err != nil {
		return CodeStatus{}, err
	}
	return CodeStatus{Code: out, Status: out.Status(now)}, nil
}

// Pair exchanges a pairing code for an app token and publishes the
// manifest that comes with it, in one transaction (ADR-0007 §4). The code is
// the credential, so Pair takes no principal.
//
// It fails with domain.ErrPairingCodeInvalid, ErrPairingCodeExpired or
// ErrPairingCodeUsed, each of which spends one of the hub's attempts, and
// with a *domain.TooManyAttemptsError once they are used up. A link code is
// a *domain.WrongCodeKindError, which matches ErrPairingCodeInvalid. It
// also fails with Publish's errors, with a *domain.AppIDReservedError for
// an app id a link owns (ADR-0035 §3), and with a *domain.ForbiddenError
// when the code's scopes don't cover what the manifest declares. None of
// those spends the code.
//
// The publish runs the publish step, as Registry.Publish does: a breaking
// change pauses the active rules it affects, in the same transaction, and
// Paired.Rules lists the rules the app's contract pauses (ADR-0022 §3). A
// paused rule doesn't stop the pairing.
func (a *Access) Pair(ctx context.Context, code string, doc []byte) (Paired, error) {
	if retryAfter, ok := a.attempts.take(a.now()); !ok {
		return Paired{}, &domain.TooManyAttemptsError{RetryAfter: retryAfter}
	}
	out, err := a.pair(ctx, code, doc)
	if !spendsAttempt(err) {
		a.attempts.giveBack()
	}
	return out, err
}

func (a *Access) pair(ctx context.Context, code string, doc []byte) (Paired, error) {
	// Parse before the transaction, as Publish does.
	m, err := domain.ParseManifest(doc)
	if err != nil {
		return Paired{}, err
	}
	normalized, err := domain.NormalizePairingCode(code)
	if err != nil {
		return Paired{}, err
	}
	token, secret, err := a.newToken(domain.TokenApp)
	if err != nil {
		return Paired{}, err
	}
	now := token.CreatedAt
	token.App = m.App
	// A pairing writes contract.published, when it stores a new version,
	// and the publish step's entries, then app.paired (ADR-0019 §2).
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return Paired{}, err
	}

	var (
		out  Paired
		step publishStep
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		c, err := activeCode(ctx, tx, normalized, now, false)
		if err != nil {
			return err
		}
		if err := checkNotReserved(ctx, tx, m.App); err != nil {
			return err
		}
		token.Scopes = c.Scopes
		if err := token.Principal().AuthorizePublish(m); err != nil {
			return err
		}
		// Pairing an app again doesn't wake the dispatcher: its tick
		// releases the app's held deliveries within 5 seconds.
		principal := token.Principal()
		step, err = publish(ctx, tx, a.holds, m, now, &principal, ids)
		if err != nil {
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
		out = Paired{Secret: secret, Token: ListedToken{Token: token}, Published: step.out, Rules: step.rules}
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

// activeCode returns the stored code whose normalised text is normalized,
// when it may pair an app at now, or link a local hub when link is true.
// Otherwise it fails with domain.ErrPairingCodeInvalid, ErrPairingCodeUsed
// or ErrPairingCodeExpired, the failures that spend a pairing attempt
// (ADR-0007 §4), or with a *domain.WrongCodeKindError, which matches the
// first and spends one too (ADR-0035 §4).
func activeCode(ctx context.Context, tx ReadTx, normalized string, now time.Time, link bool) (domain.PairingCode, error) {
	return activeCodeByHash(ctx, tx, domain.HashSecret(normalized), now, link)
}

// activeCodeByHash is activeCode for the code whose hash is hash.
func activeCodeByHash(ctx context.Context, tx ReadTx, hash string, now time.Time, link bool) (domain.PairingCode, error) {
	c, err := tx.PairingCodeByHash(ctx, hash)
	var notFound *domain.PairingCodeNotFoundError
	switch {
	case errors.As(err, &notFound):
		return domain.PairingCode{}, domain.ErrPairingCodeInvalid
	case err != nil:
		return domain.PairingCode{}, err
	case (c.Link != "") != link:
		return domain.PairingCode{}, &domain.WrongCodeKindError{Link: c.Link != ""}
	}
	switch c.Status(now) {
	case domain.PairingCodeUsed:
		return domain.PairingCode{}, domain.ErrPairingCodeUsed
	case domain.PairingCodeExpired:
		return domain.PairingCode{}, domain.ErrPairingCodeExpired
	case domain.PairingCodeActive:
	}
	return c, nil
}

// spendsAttempt reports whether a pairing or a link that failed with err
// spends one of the hub's attempts: only a code that is unknown, used,
// expired or of the other kind does (ADR-0007 §4, ADR-0035 §4), and a wait
// for a sign-in another code started (ADR-0034 §6).
func spendsAttempt(err error) bool {
	return errors.Is(err, domain.ErrPairingCodeInvalid) ||
		errors.Is(err, domain.ErrPairingCodeExpired) ||
		errors.Is(err, domain.ErrPairingCodeUsed) ||
		errors.Is(err, errConsentOfAnotherCode)
}

// Tokens returns the active app and CI tokens, ordered by app id and newest
// first within an app, each with how its server credential stands, read in
// the same View.
func (a *Access) Tokens(ctx context.Context, who domain.Principal) ([]ListedToken, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	now := a.now()
	var out []ListedToken
	err := a.store.View(ctx, func(tx ReadTx) error {
		all, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		all = slices.DeleteFunc(all, func(t domain.Token) bool {
			return !t.Listed() || !t.Active(now)
		})
		statuses, err := credentialStatuses(ctx, tx, a.key.ID(), all)
		if err != nil {
			return err
		}
		out = make([]ListedToken, len(all))
		for i, t := range all {
			out[i] = ListedToken{Token: t, Credential: statuses[t.ID]}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, func(x, y ListedToken) int {
		return cmp.Or(
			cmp.Compare(x.App, y.App),
			y.CreatedAt.Compare(x.CreatedAt),
			cmp.Compare(x.ID, y.ID),
		)
	})
	return out, nil
}

// RevokeToken revokes an app or CI token, for good, deletes the server
// credential the hub presents under it in the same Update, and records it
// in the audit log (ADR-0030 §5). Revoking it again changes and records
// nothing. It fails with a *domain.TokenNotFoundError for an id that is not
// an app or CI token's.
//
// After the commit it drops the token's pending OAuth sign-ins, and asks
// the authorization server of an OAuth grant it deleted to revoke the
// grant's tokens, best effort, through Hooks.Revoke (ADR-0034 §10).
func (a *Access) RevokeToken(ctx context.Context, who domain.Principal, id domain.TokenID) error {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return err
	}
	now := a.now()
	auditID, err := a.auditID(now)
	if err != nil {
		return err
	}
	var (
		revoked bool
		removed *domain.SealedCredential
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		revoked, removed = false, nil
		t, err := tx.Token(ctx, id)
		if err != nil {
			return err
		}
		if !t.Listed() {
			return &domain.TokenNotFoundError{ID: id}
		}
		if !t.RevokedAt.IsZero() {
			return nil
		}
		revoked = true
		removed, err = revokeWithCredential(ctx, tx, t, who, auditID, now)
		return err
	})
	if err != nil {
		return err
	}
	if revoked {
		a.feed.Publish(TopicTokens)
		a.feed.Publish(TopicAudit)
		a.dropped(ctx, []domain.TokenID{id}, removed)
	}
	return nil
}

// CreatedToken is a new CI token. Secret is its text, which the hub never
// shows again.
type CreatedToken struct {
	Secret string
	Token  domain.Token
}

// CreateToken creates a CI token for an app the hub has, and records it in
// the audit log as token.ci_created (ADR-0021 §3). Only the operator may.
// It fails with a *domain.NotFoundError for an app the hub doesn't have.
func (a *Access) CreateToken(ctx context.Context, who domain.Principal, req domain.TokenRequest) (CreatedToken, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return CreatedToken{}, err
	}
	if req.Kind != domain.TokenCI {
		return CreatedToken{}, fmt.Errorf("create a token of kind %q: only CI tokens are created this way", req.Kind)
	}
	token, secret, err := a.newToken(domain.TokenCI)
	if err != nil {
		return CreatedToken{}, err
	}
	token.App, token.Scopes = req.App, domain.CIScopes()
	auditID, err := a.auditID(token.CreatedAt)
	if err != nil {
		return CreatedToken{}, err
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		if _, err := tx.App(ctx, req.App); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		entry, err := domain.NewCICreatedAuditEntry(auditID, who, token)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return CreatedToken{}, err
	}
	a.feed.Publish(TopicTokens)
	a.feed.Publish(TopicAudit)
	return CreatedToken{Secret: secret, Token: token}, nil
}

// newToken makes a token of kind, created now, with its secret. Random
// bytes are drawn here, outside any transaction, since Update may run its
// function again.
func (a *Access) newToken(kind domain.TokenKind) (domain.Token, string, error) {
	var (
		idBytes     [domain.IDBytes]byte
		secretBytes [domain.SecretBytes]byte
	)
	if err := a.read(idBytes[:]); err != nil {
		return domain.Token{}, "", err
	}
	if err := a.read(secretBytes[:]); err != nil {
		return domain.Token{}, "", err
	}
	s := domain.NewSecret(kind, secretBytes)
	return domain.Token{
		ID:        domain.NewTokenID(idBytes),
		Kind:      kind,
		Hash:      s.Hash,
		Prefix:    s.Prefix,
		CreatedAt: a.now(),
	}, s.Text, nil
}

// auditID draws the id of an audit entry made at now.
func (a *Access) auditID(now time.Time) (domain.AuditID, error) {
	var b [domain.AuditRandomBytes]byte
	if err := a.read(b[:]); err != nil {
		return "", err
	}
	return domain.NewAuditID(now, b), nil
}

func (a *Access) read(p []byte) error {
	a.randomMu.Lock()
	defer a.randomMu.Unlock()
	if _, err := io.ReadFull(a.random, p); err != nil {
		return fmt.Errorf("read random bytes: %w", err)
	}
	return nil
}
