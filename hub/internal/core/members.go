package core

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Mailer sends the one email that isn't a notification: an invite
// (ADR-0037 §6). transport/smtp implements it.
type Mailer interface {
	// Configured reports whether the hub has an SMTP server to send through.
	Configured() bool
	// SendInvite sends the invite's email to one address. It fails with an
	// error wrapping domain.ErrMailRefused when the server refused the
	// message, and with any other error when it couldn't be reached.
	SendInvite(ctx context.Context, to string, invite domain.InviteMail) error
}

// noMailer is the Mailer of a hub with no SMTP server.
type noMailer struct{}

func (noMailer) Configured() bool { return false }

func (noMailer) SendInvite(context.Context, string, domain.InviteMail) error {
	return domain.ErrEmailNotConfigured
}

// EmailFailure is why an invite email wasn't sent (ADR-0037 §3).
type EmailFailure string

// The reasons.
const (
	EmailNotConfigured EmailFailure = "not_configured"
	EmailRefused       EmailFailure = "refused"
	EmailUnreachable   EmailFailure = "unreachable"
)

// Members is the hub's people: its members and their invites (ADR-0037 §2,
// §3). It is safe for concurrent use.
type Members struct {
	store      Store
	feed       *Feed
	now        func() time.Time
	random     randomSource
	mailer     Mailer
	publicURL  string
	singleUser bool
	hubName    func() string
}

// NewMembers returns Members on store. It publishes TopicMembers and
// TopicAudit on feed after a change. now and random are as for NewAccess.
// A nil mailer is one with no SMTP server. publicURL is the address invite
// links start with, and hubName names the
// hub in the invite email. singleUser is true for a hub that has no members
// (ADR-0037 §2).
func NewMembers(store Store, feed *Feed, now func() time.Time, random io.Reader, mailer Mailer, publicURL string, singleUser bool, hubName func() string) *Members {
	if mailer == nil {
		mailer = noMailer{}
	}
	return &Members{
		store: store, feed: feed, now: now, random: randomSource{random: random},
		mailer: mailer, publicURL: publicURL, singleUser: singleUser, hubName: hubName,
	}
}

// MemberList is the members and the open invites GET /api/v1/members shows.
type MemberList struct {
	// Members are the current members, owners first and then by name.
	Members []domain.Member
	// Invites are the invites that can still be accepted, newest first.
	Invites []domain.Invite
}

// List returns the current members and the pending invites.
func (m *Members) List(ctx context.Context, who domain.Principal) (MemberList, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return MemberList{}, err
	}
	now := m.now()
	out := MemberList{Members: []domain.Member{}, Invites: []domain.Invite{}}
	err := m.store.View(ctx, func(tx ReadTx) error {
		members, err := tx.Members(ctx)
		if err != nil {
			return err
		}
		out.Members = append(out.Members, members...)
		invites, err := tx.OpenInvites(ctx)
		if err != nil {
			return err
		}
		for _, i := range invites {
			if i.Pending(now) {
				out.Invites = append(out.Invites, i)
			}
		}
		return nil
	})
	slices.SortFunc(out.Members, func(a, b domain.Member) int {
		return cmp.Or(
			-cmp.Compare(rankOf(a.Role), rankOf(b.Role)),
			strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)),
			strings.Compare(string(a.ID), string(b.ID)),
		)
	})
	return out, err
}

func rankOf(r domain.Role) int {
	for i, role := range domain.Roles() {
		if role == r {
			return i
		}
	}
	return -1
}

// CreatedInvite is a new invite with its link, which the hub shows only
// once, and whether the email with it went out.
type CreatedInvite struct {
	Invite domain.Invite
	// Link is <public URL>/invite#<secret>.
	Link    string
	Emailed bool
	// EmailError says why Emailed is false.
	EmailError EmailFailure
}

// replacedAtMost is how many open invites for one address Invite revokes.
// Each invite replaces the one before it, so there is one.
const replacedAtMost = 3

// Invite creates an invite for an address, and emails the link when the hub
// has an SMTP server. A pending invite for the address is revoked and
// replaced, so only the newest link works. It fails with a
// *domain.MemberExistsError for the address of a current member, and with
// domain.ErrSingleUserHub on a hub that has no members.
func (m *Members) Invite(ctx context.Context, who domain.Principal, req domain.InviteRequest) (CreatedInvite, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return CreatedInvite{}, err
	}
	if m.singleUser {
		return CreatedInvite{}, domain.ErrSingleUserHub
	}
	return m.create(ctx, who, req.Email, req.Role)
}

// create stores an invite for email with role, in one Update with its audit
// entry and the revocation of the open invites for the address that it
// replaces, and then emails it.
func (m *Members) create(ctx context.Context, who domain.Principal, email string, role domain.Role) (CreatedInvite, error) {
	now := m.now()
	invite, secret, err := m.newInvite(now, who.Token, email, role, "")
	if err != nil {
		return CreatedInvite{}, err
	}
	ids, err := m.auditIDs(now, 1+replacedAtMost)
	if err != nil {
		return CreatedInvite{}, err
	}
	err = m.store.Update(ctx, func(tx Tx) error {
		_, err := tx.MemberByEmail(ctx, email)
		var notFound *domain.MemberNotFoundError
		switch {
		case err == nil:
			return &domain.MemberExistsError{Email: email}
		case !errors.As(err, &notFound):
			return err
		}
		if err := tx.PutInvite(ctx, invite); err != nil {
			return err
		}
		if err := revokeOpenInvites(ctx, tx, who, now, ids[1:], invite.ID, func(i domain.Invite) bool {
			return i.Email == email && i.Member == "" && i.ID != invite.ID
		}); err != nil {
			return err
		}
		entry, err := domain.NewMemberInvitedAuditEntry(ids[0], now, who, invite)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return CreatedInvite{}, err
	}
	m.feed.Publish(TopicMembers)
	m.feed.Publish(TopicAudit)
	return m.deliver(ctx, who, invite, secret), nil
}

// revokeOpenInvites revokes the open invites that match, naming replacedBy
// as the invite that took their place. ids are the audit entries it may
// write, one for each.
func revokeOpenInvites(ctx context.Context, tx Tx, who domain.Principal, now time.Time, ids []domain.AuditID, replacedBy domain.InviteID, match func(domain.Invite) bool) error {
	open, err := tx.OpenInvites(ctx)
	if err != nil {
		return err
	}
	revoked := 0
	for _, i := range open {
		if !match(i) {
			continue
		}
		if revoked == len(ids) {
			return fmt.Errorf("more than %d open invites replaced at once", len(ids))
		}
		i.RevokedAt = now
		if err := tx.PutInvite(ctx, i); err != nil {
			return err
		}
		entry, err := domain.NewMemberInviteRevokedAuditEntry(ids[revoked], now, who, i, replacedBy)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		revoked++
	}
	return nil
}

func (m *Members) newInvite(now time.Time, createdBy domain.TokenID, email string, role domain.Role, member domain.MemberID) (domain.Invite, string, error) {
	var (
		id     [domain.IDBytes]byte
		secret [domain.SecretBytes]byte
	)
	if err := m.random.read(id[:]); err != nil {
		return domain.Invite{}, "", err
	}
	if err := m.random.read(secret[:]); err != nil {
		return domain.Invite{}, "", err
	}
	text, hash := domain.NewInviteSecret(secret)
	return domain.Invite{
		ID: domain.NewInviteID(id), Hash: hash, Email: email, Role: role, Member: member, CreatedBy: createdBy,
		CreatedAt: now, ExpiresAt: now.Add(domain.InviteLifetime),
	}, text, nil
}

func (m *Members) auditIDs(now time.Time, n int) ([]domain.AuditID, error) {
	ids := make([]domain.AuditID, n)
	for i := range ids {
		id, err := m.random.auditID(now)
		if err != nil {
			return nil, err
		}
		ids[i] = id
	}
	return ids, nil
}

// deliver emails the invite when it can, and says how that went. It runs
// after the commit, in the request: an invite email is never queued or
// retried, because a queue would have to keep the secret (ADR-0037 §3).
func (m *Members) deliver(ctx context.Context, who domain.Principal, invite domain.Invite, secret string) CreatedInvite {
	out := CreatedInvite{Invite: invite, Link: m.publicURL + "/invite#" + secret}
	if !m.mailer.Configured() {
		out.EmailError = EmailNotConfigured
		return out
	}
	err := m.mailer.SendInvite(ctx, invite.Email, domain.InviteMail{
		Hub: m.hubName(), Link: out.Link, Role: invite.Role, InvitedBy: m.inviter(ctx, who),
		ExpiresAt: invite.ExpiresAt, Reset: invite.Member != "",
	})
	switch {
	case err == nil:
		out.Emailed = true
	case errors.Is(err, domain.ErrMailRefused):
		out.EmailError = EmailRefused
	default:
		out.EmailError = EmailUnreachable
	}
	return out
}

// inviter is how the email names the person who invited: a member by name,
// the operator as "The operator of <hub>".
func (m *Members) inviter(ctx context.Context, who domain.Principal) string {
	if who.Kind != domain.PrincipalMember {
		return "The operator of " + m.hubName()
	}
	var name string
	err := m.store.View(ctx, func(tx ReadTx) error {
		member, err := tx.Member(ctx, who.Member)
		name = member.Name
		return err
	})
	if err != nil || name == "" {
		return "a member"
	}
	return name
}

// RevokeInvite revokes an invite. Revoking one that was already used,
// expired or revoked changes nothing. It fails with a
// *domain.InviteNotFoundError for an id the hub doesn't have.
func (m *Members) RevokeInvite(ctx context.Context, who domain.Principal, id domain.InviteID) error {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return err
	}
	now := m.now()
	auditID, err := m.random.auditID(now)
	if err != nil {
		return err
	}
	changed := false
	err = m.store.Update(ctx, func(tx Tx) error {
		changed = false
		invite, err := tx.Invite(ctx, id)
		if err != nil {
			return err
		}
		if !invite.UsedAt.IsZero() || !invite.RevokedAt.IsZero() || !now.Before(invite.ExpiresAt) {
			return nil
		}
		invite.RevokedAt = now
		if err := tx.PutInvite(ctx, invite); err != nil {
			return err
		}
		entry, err := domain.NewMemberInviteRevokedAuditEntry(auditID, now, who, invite, "")
		if err != nil {
			return err
		}
		changed = true
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return err
	}
	if changed {
		m.feed.Publish(TopicMembers)
		m.feed.Publish(TopicAudit)
	}
	return nil
}

// ResetSignIn gives a member a new way in: it revokes their tokens, and so
// their sessions, and creates an invite that signs them in again with a new
// token (ADR-0037 §3). It fails with a *domain.MemberNotFoundError for
// someone who isn't a member.
func (m *Members) ResetSignIn(ctx context.Context, who domain.Principal, id domain.MemberID) (CreatedInvite, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return CreatedInvite{}, err
	}
	if m.singleUser {
		return CreatedInvite{}, domain.ErrSingleUserHub
	}
	now := m.now()
	// The invite's address and role are the member's when the Update reads
	// them.
	invite, secret, err := m.newInvite(now, who.Token, "", "", id)
	if err != nil {
		return CreatedInvite{}, err
	}
	ids, err := m.auditIDs(now, 1+replacedAtMost)
	if err != nil {
		return CreatedInvite{}, err
	}
	err = m.store.Update(ctx, func(tx Tx) error {
		member, err := currentMember(ctx, tx, id)
		if err != nil {
			return err
		}
		invite.Email, invite.Role = member.Email, member.Role
		revoked, err := revokeMemberTokens(ctx, tx, id, now)
		if err != nil {
			return err
		}
		if err := tx.PutInvite(ctx, invite); err != nil {
			return err
		}
		if err := revokeOpenInvites(ctx, tx, who, now, ids[1:], invite.ID, func(i domain.Invite) bool {
			return i.Member == id && i.ID != invite.ID
		}); err != nil {
			return err
		}
		entry, err := domain.NewMemberSignInResetAuditEntry(ids[0], now, who, member, invite.ID, revoked)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return CreatedInvite{}, err
	}
	m.feed.Publish(TopicMembers)
	m.feed.Publish(TopicAudit)
	return m.deliver(ctx, who, invite, secret), nil
}

// currentMember reads a member who hasn't been removed. It fails with a
// *domain.MemberNotFoundError for anyone else.
func currentMember(ctx context.Context, tx ReadTx, id domain.MemberID) (domain.Member, error) {
	member, err := tx.Member(ctx, id)
	if err != nil {
		return domain.Member{}, err
	}
	if !member.Current() {
		return domain.Member{}, &domain.MemberNotFoundError{ID: id}
	}
	return member, nil
}

// revokeMemberTokens revokes every active token of a member, and returns
// their ids. Their sessions end with them, since a session follows its
// parent (ADR-0037 §2).
func revokeMemberTokens(ctx context.Context, tx Tx, id domain.MemberID, now time.Time) ([]domain.TokenID, error) {
	tokens, err := tx.Tokens(ctx)
	if err != nil {
		return nil, err
	}
	var revoked []domain.TokenID
	for _, t := range tokens {
		if t.Kind != domain.TokenMember || t.Member != id || !t.RevokedAt.IsZero() {
			continue
		}
		t.RevokedAt = now
		if err := tx.PutToken(ctx, t); err != nil {
			return nil, err
		}
		revoked = append(revoked, t.ID)
	}
	slices.Sort(revoked)
	return revoked, nil
}

// ownersOtherThan counts the current owners besides id.
func ownersOtherThan(ctx context.Context, tx ReadTx, id domain.MemberID) (int, error) {
	members, err := tx.Members(ctx)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, m := range members {
		if m.Role == domain.RoleOwner && m.ID != id {
			n++
		}
	}
	return n, nil
}

// SetRole changes a member's role. Setting the role they already have
// changes nothing and writes no entry. Demoting the last owner fails with
// domain.ErrLastOwner: once a hub has an owner member, it keeps one.
func (m *Members) SetRole(ctx context.Context, who domain.Principal, id domain.MemberID, role domain.Role) (domain.Member, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return domain.Member{}, err
	}
	now := m.now()
	auditID, err := m.random.auditID(now)
	if err != nil {
		return domain.Member{}, err
	}
	var (
		out     domain.Member
		changed bool
	)
	err = m.store.Update(ctx, func(tx Tx) error {
		changed = false
		member, err := currentMember(ctx, tx, id)
		if err != nil {
			return err
		}
		out = member
		if member.Role == role {
			return nil
		}
		if member.Role == domain.RoleOwner {
			others, err := ownersOtherThan(ctx, tx, id)
			if err != nil {
				return err
			}
			if others == 0 {
				return domain.ErrLastOwner
			}
		}
		entry, err := domain.NewMemberRoleChangedAuditEntry(auditID, now, who, member, role)
		if err != nil {
			return err
		}
		out.Role = role
		changed = true
		if err := tx.PutMember(ctx, out); err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return domain.Member{}, err
	}
	if changed {
		m.feed.Publish(TopicMembers)
		m.feed.Publish(TopicAudit)
	}
	return out, nil
}

// Remove removes a member: it revokes their tokens and the invites that
// would sign them in again, and keeps their row, so audit entries can still
// name them. Removing the last owner fails with domain.ErrLastOwner.
func (m *Members) Remove(ctx context.Context, who domain.Principal, id domain.MemberID) error {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return err
	}
	now := m.now()
	ids, err := m.auditIDs(now, 1+replacedAtMost)
	if err != nil {
		return err
	}
	err = m.store.Update(ctx, func(tx Tx) error {
		member, err := currentMember(ctx, tx, id)
		if err != nil {
			return err
		}
		if member.Role == domain.RoleOwner {
			others, err := ownersOtherThan(ctx, tx, id)
			if err != nil {
				return err
			}
			if others == 0 {
				return domain.ErrLastOwner
			}
		}
		revoked, err := revokeMemberTokens(ctx, tx, id, now)
		if err != nil {
			return err
		}
		if err := revokeOpenInvites(ctx, tx, who, now, ids[1:], "", func(i domain.Invite) bool { return i.Member == id }); err != nil {
			return err
		}
		removed := member
		removed.RemovedAt = now
		if err := tx.PutMember(ctx, removed); err != nil {
			return err
		}
		entry, err := domain.NewMemberRemovedAuditEntry(ids[0], now, who, member, revoked)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return err
	}
	m.feed.Publish(TopicMembers)
	m.feed.Publish(TopicAudit)
	return nil
}

// Accepted is a person who accepted an invite: their member, the member
// token they are shown once, and the dashboard session that signs them in.
type Accepted struct {
	Member domain.Member
	// Secret is the member token. The hub never shows it again.
	Secret string
	// Session is the secret of the new dashboard session, valid until
	// SessionExpires.
	Session        string
	SessionExpires time.Time
}

// Accept spends an invite: in one Update it adds the member (or, for a
// sign-in reset, finds them), creates their token and a session, and marks
// the invite used. The invite's secret is the credential. name may be
// empty. It fails with domain.ErrInviteInvalid for a secret the hub doesn't
// know, and with domain.ErrInviteExpired, ErrInviteUsed or ErrInviteRevoked
// for one it does.
func (m *Members) Accept(ctx context.Context, secret, name string) (Accepted, error) {
	if !domain.IsInviteSecret(secret) {
		return Accepted{}, domain.ErrInviteInvalid
	}
	hash := domain.HashSecret(secret)
	now := m.now()

	var (
		memberID [domain.IDBytes]byte
		tokenID  [domain.IDBytes]byte
		sessID   [domain.IDBytes]byte
		tokenRaw [domain.SecretBytes]byte
		sessRaw  [domain.SecretBytes]byte
	)
	for _, b := range [][]byte{memberID[:], tokenID[:], sessID[:], tokenRaw[:], sessRaw[:]} {
		if err := m.random.read(b); err != nil {
			return Accepted{}, err
		}
	}
	auditID, err := m.random.auditID(now)
	if err != nil {
		return Accepted{}, err
	}
	memberSecret := domain.NewSecret(domain.TokenMember, tokenRaw)
	sessionSecret := domain.NewSecret(domain.TokenSession, sessRaw)
	token := domain.Token{
		ID: domain.NewTokenID(tokenID), Kind: domain.TokenMember, Hash: memberSecret.Hash, Prefix: memberSecret.Prefix, CreatedAt: now,
	}
	session := domain.Token{
		ID: domain.NewTokenID(sessID), Kind: domain.TokenSession, Hash: sessionSecret.Hash, Prefix: sessionSecret.Prefix,
		CreatedAt: now, ExpiresAt: now.Add(domain.SessionLifetime), Parent: token.ID,
	}

	var out Accepted
	err = m.store.Update(ctx, func(tx Tx) error {
		invite, err := tx.InviteByHash(ctx, hash)
		var notFound *domain.InviteNotFoundError
		switch {
		case errors.As(err, &notFound):
			return domain.ErrInviteInvalid
		case err != nil:
			return err
		}
		if err := invite.Usable(now); err != nil {
			return err
		}
		var (
			member domain.Member
			entry  domain.AuditEntry
		)
		if invite.Member == "" {
			_, err := tx.MemberByEmail(ctx, invite.Email)
			var absent *domain.MemberNotFoundError
			switch {
			case err == nil:
				return &domain.MemberExistsError{Email: invite.Email}
			case !errors.As(err, &absent):
				return err
			}
			member = domain.Member{
				ID: domain.NewMemberID(memberID), Email: invite.Email, Name: cmp.Or(name, domain.DefaultMemberName(invite.Email)),
				Role: invite.Role, JoinedAt: now,
			}
		} else {
			member, err = currentMember(ctx, tx, invite.Member)
			var absent *domain.MemberNotFoundError
			if errors.As(err, &absent) {
				return domain.ErrInviteRevoked
			}
			if err != nil {
				return err
			}
		}
		token.Member = member.ID
		invite.UsedAt = now
		if err := tx.PutMember(ctx, member); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, token); err != nil {
			return err
		}
		if err := tx.DeleteSessions(ctx, now); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, session); err != nil {
			return err
		}
		if err := tx.PutInvite(ctx, invite); err != nil {
			return err
		}
		if invite.Member == "" {
			entry, err = domain.NewMemberJoinedAuditEntry(auditID, now, token, member, invite.ID)
		} else {
			entry, err = domain.NewMemberSignedInAgainAuditEntry(auditID, now, token, member, invite.ID)
		}
		if err != nil {
			return err
		}
		out = Accepted{Member: member, Secret: memberSecret.Text, Session: sessionSecret.Text, SessionExpires: session.ExpiresAt}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return Accepted{}, err
	}
	m.feed.Publish(TopicMembers)
	m.feed.Publish(TopicAudit)
	return out, nil
}

// Me returns the member who is asking, or false for anyone else: the
// operator and apps are no member. It is what GET /api/v1/hub says of the
// caller in "you" (ADR-0037 §8).
func (m *Members) Me(ctx context.Context, who domain.Principal) (domain.Member, bool, error) {
	if who.Kind != domain.PrincipalMember {
		return domain.Member{}, false, nil
	}
	var member domain.Member
	err := m.store.View(ctx, func(tx ReadTx) error {
		var err error
		member, err = currentMember(ctx, tx, who.Member)
		return err
	})
	if err != nil {
		return domain.Member{}, false, err
	}
	return member, true, nil
}
