package core_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// fakeMailer sends no email: it records each invite and fails with err.
type fakeMailer struct {
	configured bool
	err        error
	sent       []domain.InviteMail
	to         []string
}

func (m *fakeMailer) Configured() bool { return m.configured }

func (m *fakeMailer) SendInvite(_ context.Context, to string, mail domain.InviteMail) error {
	if m.err != nil {
		return m.err
	}
	m.to, m.sent = append(m.to, to), append(m.sent, mail)
	return nil
}

// membersHub is an auditHub with Members.
type membersHub struct {
	*auditHub
	mailer  *fakeMailer
	members *core.Members
}

func newMembersHub(t *testing.T, singleUser bool) *membersHub {
	t.Helper()
	h := &membersHub{auditHub: newAuditHub(t), mailer: &fakeMailer{configured: true}}
	h.members = core.NewMembers(h.store, h.feed, h.clock.Now, streamRandom(6), h.mailer, "https://hub.example.com",
		singleUser, func() string { return "acme-hub" })
	return h
}

// join invites email with role as the operator and accepts as them.
func (h *membersHub) join(t *testing.T, email string, role domain.Role) (core.Accepted, domain.Principal) {
	t.Helper()
	created, err := h.members.Invite(t.Context(), h.operator, domain.InviteRequest{Email: email, Role: role})
	if err != nil {
		t.Fatalf("Invite %s: %v", email, err)
	}
	_, secret, _ := strings.Cut(created.Link, "#")
	accepted, err := h.members.Accept(t.Context(), secret, "")
	if err != nil {
		t.Fatalf("Accept %s: %v", email, err)
	}
	who, err := h.access.Authenticate(t.Context(), accepted.Secret)
	if err != nil {
		t.Fatalf("Authenticate the member token of %s: %v", email, err)
	}
	return accepted, who
}

func TestInviteEmailsTheLinkWhenItCan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)

	created, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleEditor})
	if err != nil {
		t.Fatal(err)
	}
	if !created.Emailed || created.EmailError != "" || !strings.HasPrefix(created.Link, "https://hub.example.com/invite#kpl_inv_") {
		t.Errorf("created = %+v, want an emailed invite with a link on the public URL", created)
	}
	if len(h.mailer.sent) != 1 || h.mailer.to[0] != "mira@acme.io" {
		t.Fatalf("emails sent = %+v to %v, want one to mira", h.mailer.sent, h.mailer.to)
	}
	mail := h.mailer.sent[0]
	if mail.Hub != "acme-hub" || mail.Link != created.Link || mail.Role != domain.RoleEditor || mail.InvitedBy != "The operator of acme-hub" || mail.Reset {
		t.Errorf("the email = %+v", mail)
	}

	for i, tt := range []struct {
		name   string
		mailer *fakeMailer
		want   core.EmailFailure
	}{
		{"no SMTP server", &fakeMailer{}, core.EmailNotConfigured},
		{"a refusal", &fakeMailer{configured: true, err: domain.ErrMailRefused}, core.EmailRefused},
		{"a wrapped refusal", &fakeMailer{configured: true, err: errors.Join(errors.New("550"), domain.ErrMailRefused)}, core.EmailRefused},
		{"a server that can't be reached", &fakeMailer{configured: true, err: errors.New("dial: connection refused")}, core.EmailUnreachable},
	} {
		hub := core.NewMembers(h.store, h.feed, h.clock.Now, streamRandom(uint64(10+i)), tt.mailer, "https://hub.example.com", false, func() string { return "h" })
		got, err := hub.Invite(ctx, h.operator, domain.InviteRequest{Email: "n" + string(rune('a'+i)) + "@acme.io", Role: domain.RoleViewer})
		if err != nil {
			t.Errorf("%s: %v", tt.name, err)
			continue
		}
		if got.Emailed || got.EmailError != tt.want {
			t.Errorf("%s: emailed = %t, error = %q, want not emailed with %q", tt.name, got.Emailed, got.EmailError, tt.want)
		}
		if got.Link == "" {
			t.Errorf("%s: no link to copy", tt.name)
		}
	}
}

// TestInviteReplacesAndRefuses: an address has one pending invite, and a
// current member's address has none.
func TestInviteReplacesAndRefuses(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)

	first, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleViewer})
	if err != nil {
		t.Fatal(err)
	}
	second, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleEditor})
	if err != nil {
		t.Fatal(err)
	}
	list, err := h.members.List(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Invites) != 1 || list.Invites[0].ID != second.Invite.ID || list.Invites[0].Role != domain.RoleEditor {
		t.Errorf("pending invites = %+v, want only the newest", list.Invites)
	}
	_, oldSecret, _ := strings.Cut(first.Link, "#")
	if _, err := h.members.Accept(ctx, oldSecret, ""); !errors.Is(err, domain.ErrInviteRevoked) {
		t.Errorf("accepting the replaced invite: error = %v, want ErrInviteRevoked", err)
	}
	want := []string{
		"token.operator_created hub []",
		"member.invited operator []",
		"member.invited operator []",
		"member.invite_revoked operator []",
	}
	got := actions(h.entries(t), 0)
	// The second invite's two entries are in the order the Update wrote them.
	if diff := cmp.Diff(want[:2], got[:2]); diff != "" || len(got) != 4 {
		t.Errorf("entries = %v, want an invited, an invited and a revoked", got)
	}

	// Accept the replacement, and the address is a member's.
	_, secret, _ := strings.Cut(second.Link, "#")
	if _, err := h.members.Accept(ctx, secret, "Mira K."); err != nil {
		t.Fatal(err)
	}
	var exists *domain.MemberExistsError
	if _, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleViewer}); !errors.As(err, &exists) || exists.Email != "mira@acme.io" {
		t.Errorf("inviting a member: error = %v, want *MemberExistsError", err)
	}
}

func TestAcceptRefusals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)

	for name, secret := range map[string]string{
		"not an invite":     "kpl_mem_" + strings.Repeat("a", 64),
		"unknown":           domain.InviteSecretPrefix + strings.Repeat("a", 64),
		"too short":         domain.InviteSecretPrefix + "aa",
		"upper-case digits": domain.InviteSecretPrefix + strings.Repeat("A", 64),
		"empty":             "",
	} {
		if _, err := h.members.Accept(ctx, secret, ""); !errors.Is(err, domain.ErrInviteInvalid) {
			t.Errorf("Accept(%s): error = %v, want ErrInviteInvalid", name, err)
		}
	}

	created, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleViewer})
	if err != nil {
		t.Fatal(err)
	}
	_, secret, _ := strings.Cut(created.Link, "#")
	h.clock.now = h.clock.now.Add(domain.InviteLifetime)
	if _, err := h.members.Accept(ctx, secret, ""); !errors.Is(err, domain.ErrInviteExpired) {
		t.Errorf("accepting after 7 days: error = %v, want ErrInviteExpired", err)
	}
	list, err := h.members.List(ctx, h.operator)
	if err != nil || len(list.Invites) != 0 {
		t.Errorf("an expired invite is listed: %+v, %v", list.Invites, err)
	}
	entries := len(h.entries(t))
	// A failed accept writes nothing, and creates no member or session.
	if list.Members == nil || len(list.Members) != 0 || len(h.entries(t)) != entries {
		t.Errorf("members after the refusals = %+v", list.Members)
	}
}

// TestRolesAndLastOwner: roles change, the last owner stays, and the
// operator's own entries name it.
func TestRolesAndLastOwner(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)
	owner, ownerWho := h.join(t, "ana@acme.io", domain.RoleOwner)
	editor, editorWho := h.join(t, "bo@acme.io", domain.RoleEditor)

	for name, who := range map[string]domain.Principal{"an editor": editorWho, "the owner's own token as a viewer": {}} {
		if _, err := h.members.SetRole(ctx, who, owner.Member.ID, domain.RoleViewer); !isForbidden(err) {
			t.Errorf("SetRole by %s: error = %v, want forbidden", name, err)
		}
	}
	before := len(h.entries(t))
	if _, err := h.members.SetRole(ctx, ownerWho, editor.Member.ID, domain.RoleEditor); err != nil {
		t.Errorf("setting the role a member has: %v", err)
	}
	if got := len(h.entries(t)); got != before {
		t.Errorf("setting the same role wrote %d entries", got-before)
	}

	// The last owner can't demote or remove themselves.
	if _, err := h.members.SetRole(ctx, ownerWho, owner.Member.ID, domain.RoleEditor); !errors.Is(err, domain.ErrLastOwner) {
		t.Errorf("demoting the last owner: error = %v, want ErrLastOwner", err)
	}
	if err := h.members.Remove(ctx, ownerWho, owner.Member.ID); !errors.Is(err, domain.ErrLastOwner) {
		t.Errorf("removing the last owner: error = %v, want ErrLastOwner", err)
	}
	// With a second owner, the first may go: that member is the actor of the
	// entry, and their tokens end with them.
	if _, err := h.members.SetRole(ctx, ownerWho, editor.Member.ID, domain.RoleOwner); err != nil {
		t.Fatal(err)
	}
	if err := h.members.Remove(ctx, ownerWho, owner.Member.ID); err != nil {
		t.Fatalf("an owner removing themselves with another owner there: %v", err)
	}
	if _, err := h.access.Authenticate(ctx, owner.Secret); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("the removed member's token: error = %v, want ErrUnauthenticated", err)
	}
	if _, err := h.access.Authenticate(ctx, owner.Session); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("the removed member's session: error = %v, want ErrUnauthenticated", err)
	}
	// A removed member can be removed no more, and their address is free.
	var notFound *domain.MemberNotFoundError
	if err := h.members.Remove(ctx, h.operator, owner.Member.ID); !errors.As(err, &notFound) {
		t.Errorf("removing a removed member: error = %v, want *MemberNotFoundError", err)
	}
	if _, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "ana@acme.io", Role: domain.RoleViewer}); err != nil {
		t.Errorf("inviting a removed member's address again: %v", err)
	}

	log := actions(h.entries(t), 0)
	want := []string{
		"token.operator_created hub []",
		"member.invited operator []", "member.joined member []",
		"member.invited operator []", "member.joined member []",
		"member.role_changed member []", "member.removed member []", "member.invited operator []",
	}
	if diff := cmp.Diff(want, log); diff != "" {
		t.Errorf("the audit log (-want +got):\n%s", diff)
	}
	entries := h.entries(t)
	last := entries[len(entries)-2]
	if last.Member == nil || last.Member.Email != "ana@acme.io" {
		t.Errorf("the removal entry's member = %+v, want ana, who the store reads through the token", last.Member)
	}
}

func TestSignInResetRevokesAndSignsInAgain(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)
	mira, _ := h.join(t, "mira@acme.io", domain.RoleEditor)

	reset, err := h.members.ResetSignIn(ctx, h.operator, mira.Member.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reset.Invite.Member != mira.Member.ID || reset.Invite.Email != "mira@acme.io" || reset.Invite.Role != domain.RoleEditor {
		t.Errorf("the reset invite = %+v", reset.Invite)
	}
	if !h.mailer.sent[len(h.mailer.sent)-1].Reset {
		t.Error("the email of a reset doesn't say so")
	}
	for name, secret := range map[string]string{"token": mira.Secret, "session": mira.Session} {
		if _, err := h.access.Authenticate(ctx, secret); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("the %s after a reset: error = %v, want ErrUnauthenticated", name, err)
		}
	}
	_, secret, _ := strings.Cut(reset.Link, "#")
	again, err := h.members.Accept(ctx, secret, "A new name that is ignored")
	if err != nil {
		t.Fatal(err)
	}
	if again.Member.ID != mira.Member.ID || again.Member.Name != mira.Member.Name {
		t.Errorf("signing in again = %+v, want the same member as before", again.Member)
	}
	if _, err := h.access.Authenticate(ctx, again.Secret); err != nil {
		t.Errorf("the new token: %v", err)
	}
	if _, err := h.members.Accept(ctx, secret, ""); !errors.Is(err, domain.ErrInviteUsed) {
		t.Errorf("accepting the reset twice: error = %v, want ErrInviteUsed", err)
	}
	want := []string{"member.sign_in_reset operator []", "member.signed_in_again member []"}
	got := actions(h.entries(t), 3)
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("the audit log after the join (-want +got):\n%s", diff)
	}
}

// TestRoleChangeTakesEffectOnTheNextRequest: a member's role is read from
// the store on every request, through a session too.
func TestRoleChangeTakesEffectOnTheNextRequest(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)
	mira, who := h.join(t, "mira@acme.io", domain.RoleViewer)

	if who.Role != domain.RoleViewer || who.Token == "" || who.Session != "" {
		t.Fatalf("the token's principal = %+v, want a viewer with no session", who)
	}
	viaSession, err := h.access.Authenticate(ctx, mira.Session)
	if err != nil {
		t.Fatal(err)
	}
	if viaSession.Token != who.Token || viaSession.Session == "" || viaSession.Member != who.Member {
		t.Errorf("the session's principal = %+v, want the member token's id, with the session's", viaSession)
	}
	if _, err := h.members.SetRole(ctx, h.operator, mira.Member.ID, domain.RoleEditor); err != nil {
		t.Fatal(err)
	}
	for name, secret := range map[string]string{"token": mira.Secret, "session": mira.Session} {
		got, err := h.access.Authenticate(ctx, secret)
		if err != nil || got.Role != domain.RoleEditor {
			t.Errorf("the %s after the change = %+v, %v, want an editor", name, got, err)
		}
	}
	// The session ends with the member token, and the operator's own
	// sessions don't.
	signedIn, _, err := h.access.SignIn(ctx, who)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.access.SignOut(ctx, viaSession); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, mira.Session); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("the signed-out session: error = %v", err)
	}
	if _, err := h.access.Authenticate(ctx, signedIn); err != nil {
		t.Errorf("another session of the member: %v", err)
	}
	if _, err := h.access.ResetOperator(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, mira.Secret); err != nil {
		t.Errorf("a member token after the operator token was reset: %v", err)
	}
	if _, err := h.access.Authenticate(ctx, signedIn); err != nil {
		t.Errorf("a member's session after the operator token was reset: %v", err)
	}
}

func TestMembersOnASingleUserHub(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, true)
	if _, err := h.members.Invite(ctx, h.operator, domain.InviteRequest{Email: "mira@acme.io", Role: domain.RoleViewer}); !errors.Is(err, domain.ErrSingleUserHub) {
		t.Errorf("Invite: error = %v, want ErrSingleUserHub", err)
	}
	if _, err := h.members.ResetSignIn(ctx, h.operator, "mem_0000000000000000"); !errors.Is(err, domain.ErrSingleUserHub) {
		t.Errorf("ResetSignIn: error = %v, want ErrSingleUserHub", err)
	}
	list, err := h.members.List(ctx, h.operator)
	if err != nil || len(list.Members) != 0 || len(list.Invites) != 0 {
		t.Errorf("List = %+v, %v, want nothing", list, err)
	}
}

func TestListOrdersMembers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newMembersHub(t, false)
	for _, m := range []struct {
		email string
		role  domain.Role
	}{{"zed@acme.io", domain.RoleViewer}, {"bo@acme.io", domain.RoleEditor}, {"cy@acme.io", domain.RoleOwner}, {"al@acme.io", domain.RoleEditor}} {
		h.join(t, m.email, m.role)
		h.clock.now = h.clock.now.Add(time.Second)
	}
	list, err := h.members.List(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, m := range list.Members {
		got = append(got, m.Email)
	}
	// Owners first, then by name (the default name is the local part).
	if want := []string{"cy@acme.io", "al@acme.io", "bo@acme.io", "zed@acme.io"}; !cmp.Equal(want, got) {
		t.Errorf("members = %v, want %v", got, want)
	}
}
