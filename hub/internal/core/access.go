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
// (ADR-0007).
type Access struct {
	store    Store
	feed     *Feed
	now      func() time.Time
	random   io.Reader
	randomMu sync.Mutex
	attempts *attempts
	// contracts and ruleSets serve Pair's check of the rules that use the
	// app (ADR-0016 §4).
	contracts *contracts
	ruleSets  *ruleSets
}

// NewAccess returns an Access on store. Its use cases publish what they
// change on feed after they commit: TopicTokens and TopicPairingCodes, and
// TopicApps for a pairing that changes the app list, as Registry.Publish
// does (ADR-0008 §3). now is the hub's
// clock, as for NewRegistry. random is the source of every secret and id:
// crypto/rand in the hub, fixed bytes in tests.
func NewAccess(store Store, feed *Feed, now func() time.Time, random io.Reader) *Access {
	return &Access{
		store: store, feed: feed, now: now, random: random, attempts: newAttempts(),
		contracts: newContracts(), ruleSets: &ruleSets{},
	}
}

// CreatedCode is a new pairing code. Code is its text, such as
// "KPL-7Q4-M2X", which the hub never shows again.
type CreatedCode struct {
	Code        string
	PairingCode domain.PairingCode
}

// Paired is the outcome of exchanging a pairing code. Secret is the new app
// token, which the hub never shows again. Rules is the check of the active
// rules that use the app against the manifest just published.
type Paired struct {
	Secret    string
	Token     domain.Token
	Published Published
	Rules     domain.AppRules
}

// Authenticate returns the principal a secret acts for. Every request
// checks the store, with no cache, so a revoked token fails on its next
// request (ADR-0007 §7). It fails with domain.ErrUnauthenticated for a
// secret that is unknown, revoked or expired.
func (a *Access) Authenticate(ctx context.Context, secret string) (domain.Principal, error) {
	if secret == "" {
		return domain.Principal{}, domain.ErrUnauthenticated
	}
	hash := domain.HashSecret(secret)
	now := a.now()

	var token domain.Token
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		token, err = activeToken(ctx, tx, hash, now)
		return err
	})
	if err != nil {
		return domain.Principal{}, err
	}
	if !token.LastUsedAt.IsZero() && now.Sub(token.LastUsedAt) <= lastUsedPrecision {
		return token.Principal(), nil
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		// Read again: the token may have been revoked since.
		var err error
		token, err = activeToken(ctx, tx, hash, now)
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
	return token.Principal(), nil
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

// ResetOperator revokes the operator token and every session, and returns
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
		sessions := 0
		for _, t := range tokens {
			if t.Listed() || !t.RevokedAt.IsZero() {
				continue // app and CI tokens outlive the operator's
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

// SignIn creates a dashboard session for the operator and returns its
// secret and expiry. Only the operator token signs in, so a session can't
// extend itself. It also deletes expired sessions.
func (a *Access) SignIn(ctx context.Context, who domain.Principal) (secret string, expires time.Time, err error) {
	if err := who.RequireOperator(); err != nil {
		return "", time.Time{}, err
	}
	session, secret, err := a.newToken(domain.TokenSession)
	if err != nil {
		return "", time.Time{}, err
	}
	session.ExpiresAt = session.CreatedAt.Add(domain.SessionLifetime)
	err = a.store.Update(ctx, func(tx Tx) error {
		credential, err := tx.Token(ctx, who.Token)
		if err != nil {
			return err
		}
		if credential.Kind != domain.TokenOperator {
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

// SignOut revokes the session the principal authenticated with. For any
// other credential it changes nothing.
func (a *Access) SignOut(ctx context.Context, who domain.Principal) error {
	if who.Token == "" {
		return nil
	}
	now := a.now()
	return a.store.Update(ctx, func(tx Tx) error {
		t, err := tx.Token(ctx, who.Token)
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
	if err := who.RequireOperator(); err != nil {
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

	for {
		created, err := a.createPairingCode(ctx, who, granted)
		if !errors.Is(err, errCodeTaken) {
			return created, err
		}
	}
}

func (a *Access) createPairingCode(ctx context.Context, who domain.Principal, scopes []domain.Scope) (CreatedCode, error) {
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
	code := domain.PairingCode{
		ID:        domain.NewPairingCodeID(idBytes),
		Hash:      domain.HashSecret(text),
		Scopes:    scopes,
		CreatedAt: now,
		ExpiresAt: now.Add(domain.PairingCodeLifetime),
	}
	err = a.store.Update(ctx, func(tx Tx) error {
		for _, s := range scopes {
			if app := s.App(); app != "" {
				if err := appExists(ctx, tx, app, s); err != nil {
					return err
				}
			}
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
	if err := who.RequireOperator(); err != nil {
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
// with a *domain.TooManyAttemptsError once they are used up. It also fails
// with Publish's errors, and with a *domain.ForbiddenError when the code's
// scopes don't cover what the manifest declares. None of those spends the
// code.
//
// Before the exchange, it checks every active rule that uses the app
// against the new manifest, and returns the report with the token. A rule
// that breaks doesn't stop the pairing (ADR-0016 §4). An error while
// checking fails Pair and doesn't spend the code.
func (a *Access) Pair(ctx context.Context, code string, doc []byte) (Paired, error) {
	if retryAfter, ok := a.attempts.take(a.now()); !ok {
		return Paired{}, &domain.TooManyAttemptsError{RetryAfter: retryAfter}
	}
	out, err := a.pair(ctx, code, doc)
	if !errors.Is(err, domain.ErrPairingCodeInvalid) &&
		!errors.Is(err, domain.ErrPairingCodeExpired) &&
		!errors.Is(err, domain.ErrPairingCodeUsed) {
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
	// Check the rules outside the Update: JSONata would otherwise hold
	// SQLite's only writer, and a failed check after the commit would lose
	// a token already created.
	rules, err := a.checkRules(ctx, m)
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
	// then app.paired (ADR-0019 §2).
	publishedID, err := a.auditID(now)
	if err != nil {
		return Paired{}, err
	}
	pairedID, err := a.auditID(now)
	if err != nil {
		return Paired{}, err
	}

	var (
		out       Paired
		published Published
		changed   bool
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		c, err := tx.PairingCodeByHash(ctx, domain.HashSecret(normalized))
		var notFound *domain.PairingCodeNotFoundError
		switch {
		case errors.As(err, &notFound):
			return domain.ErrPairingCodeInvalid
		case err != nil:
			return err
		}
		switch c.Status(now) {
		case domain.PairingCodeUsed:
			return domain.ErrPairingCodeUsed
		case domain.PairingCodeExpired:
			return domain.ErrPairingCodeExpired
		case domain.PairingCodeActive:
		}
		token.Scopes = c.Scopes
		if err := token.Principal().AuthorizePublish(m); err != nil {
			return err
		}
		// Pairing an app again doesn't wake the dispatcher: its tick
		// releases the app's held deliveries within 5 seconds.
		published, changed, _, err = publish(ctx, tx, m, now, token.Principal(), publishedID)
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
		entry, err := domain.NewAppPairedAuditEntry(pairedID, now, token, c.ID)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		out = Paired{Secret: secret, Token: token, Published: published, Rules: rules}
		return nil
	})
	if err != nil {
		return Paired{}, err
	}
	if changed {
		a.feed.Publish(TopicApps)
	}
	a.feed.Publish(TopicTokens)
	a.feed.Publish(TopicPairingCodes)
	a.feed.Publish(TopicAudit)
	return out, nil
}

// checkRules checks each active rule that uses m's app against m, and its
// other app against that app's current manifest. It reads the rule set and
// those manifests in one View. A rule with m's app at both ends is checked
// against m at both.
func (a *Access) checkRules(ctx context.Context, m domain.Manifest) (domain.AppRules, error) {
	var (
		set    *compiledSet
		stored domain.RuleSetRecord
		others = map[domain.AppID]*domain.ManifestRecord{}
	)
	err := a.store.View(ctx, func(tx ReadTx) error {
		revision, err := tx.RuleSetRevision(ctx)
		if err != nil || revision == 0 {
			return err
		}
		if set = a.ruleSets.lookup(revision); set == nil {
			if stored, err = tx.ActiveRuleSet(ctx); err != nil {
				return err
			}
			if set, err = a.ruleSets.compile(stored); err != nil {
				return err
			}
		}
		for _, r := range set.using(m.App) {
			for _, id := range []domain.AppID{r.On.App, r.Call.App} {
				if _, ok := others[id]; ok || id == m.App {
					continue
				}
				if others[id], err = currentManifest(ctx, tx, id); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil || set == nil {
		return domain.AppRules{}, err
	}

	using := set.using(m.App)
	if len(using) == 0 {
		return domain.AppRules{}, nil
	}
	contracts := map[domain.AppID]*domain.Contract{}
	if contracts[m.App], err = a.contracts.get(m); err != nil {
		return domain.AppRules{}, err
	}
	for id, rec := range others {
		if rec == nil {
			continue // CheckRule reports app_not_found
		}
		if contracts[id], err = a.contracts.get(rec.Manifest); err != nil {
			return domain.AppRules{}, err
		}
	}
	out := domain.AppRules{Using: len(using)}
	for _, r := range using {
		_, err := domain.CheckRule(ctx, r, contracts[r.On.App], contracts[r.Call.App])
		var invalid *domain.InvalidRuleError
		switch {
		case errors.As(err, &invalid):
			out.Broken = append(out.Broken, domain.BrokenRule{Rule: r.ID, On: r.On, Call: r.Call, Problems: invalid.Problems})
		case err != nil:
			return domain.AppRules{}, err
		}
	}
	return out, nil
}

// Tokens returns the active app and CI tokens, ordered by app id and newest
// first within an app.
func (a *Access) Tokens(ctx context.Context, who domain.Principal) ([]domain.Token, error) {
	if err := who.RequireOperator(); err != nil {
		return nil, err
	}
	var all []domain.Token
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		all, err = tx.Tokens(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	now := a.now()
	out := slices.DeleteFunc(all, func(t domain.Token) bool {
		return !t.Listed() || !t.Active(now)
	})
	slices.SortFunc(out, func(x, y domain.Token) int {
		return cmp.Or(
			cmp.Compare(x.App, y.App),
			y.CreatedAt.Compare(x.CreatedAt),
			cmp.Compare(x.ID, y.ID),
		)
	})
	return out, nil
}

// RevokeToken revokes an app or CI token, for good, and records it in the
// audit log. Revoking it again changes and records nothing. It fails with a
// *domain.TokenNotFoundError for an id that is not an app or CI token's.
func (a *Access) RevokeToken(ctx context.Context, who domain.Principal, id domain.TokenID) error {
	if err := who.RequireOperator(); err != nil {
		return err
	}
	now := a.now()
	auditID, err := a.auditID(now)
	if err != nil {
		return err
	}
	revoked := false
	err = a.store.Update(ctx, func(tx Tx) error {
		t, err := tx.Token(ctx, id)
		if err != nil {
			return err
		}
		if !t.Listed() {
			return &domain.TokenNotFoundError{ID: id}
		}
		if !t.RevokedAt.IsZero() {
			revoked = false
			return nil
		}
		t.RevokedAt = now
		revoked = true
		if err := tx.PutToken(ctx, t); err != nil {
			return err
		}
		entry, err := domain.NewTokenRevokedAuditEntry(auditID, now, who, t)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return err
	}
	if revoked {
		a.feed.Publish(TopicTokens)
		a.feed.Publish(TopicAudit)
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
	if err := who.RequireOperator(); err != nil {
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
