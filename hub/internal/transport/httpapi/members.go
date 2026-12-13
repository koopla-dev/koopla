package httpapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and bodies of members and invites (ADR-0038 §3, §8):
// MemberList, InviteRequest, InviteCreated, InviteAcceptRequest,
// InviteAccepted and RoleRequest in hub-api.schema.json.

type memberBody struct {
	ID        string  `json:"id"`
	Email     string  `json:"email"`
	Name      string  `json:"name"`
	Role      string  `json:"role"`
	JoinedAt  string  `json:"joinedAt"`
	RemovedAt *string `json:"removedAt"`
}

func memberOf(m domain.Member) memberBody {
	return memberBody{
		ID: string(m.ID), Email: m.Email, Name: m.Name, Role: string(m.Role),
		JoinedAt: timestamp(m.JoinedAt), RemovedAt: optionalTimestamp(m.RemovedAt),
	}
}

type inviteBody struct {
	ID        string  `json:"id"`
	Email     string  `json:"email"`
	Role      string  `json:"role"`
	CreatedAt string  `json:"createdAt"`
	ExpiresAt string  `json:"expiresAt"`
	Member    *string `json:"member"`
}

func inviteOf(i domain.Invite) inviteBody {
	out := inviteBody{
		ID: string(i.ID), Email: i.Email, Role: string(i.Role),
		CreatedAt: timestamp(i.CreatedAt), ExpiresAt: timestamp(i.ExpiresAt),
	}
	if i.Member != "" {
		member := string(i.Member)
		out.Member = &member
	}
	return out
}

type memberListBody struct {
	Members []memberBody `json:"members"`
	Invites []inviteBody `json:"invites"`
}

type inviteCreatedBody struct {
	Invite     inviteBody `json:"invite"`
	Link       string     `json:"link"`
	Emailed    bool       `json:"emailed"`
	EmailError string     `json:"emailError,omitempty"`
}

type inviteAcceptedBody struct {
	Secret string     `json:"secret"`
	Member memberBody `json:"member"`
}

// members answers GET /api/v1/members.
func (a *api) listMembers(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	list, err := a.members.List(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := memberListBody{Members: make([]memberBody, len(list.Members)), Invites: make([]inviteBody, len(list.Invites))}
	for i, m := range list.Members {
		out.Members[i] = memberOf(m)
	}
	for i, inv := range list.Invites {
		out.Invites[i] = inviteOf(inv)
	}
	writeJSON(w, http.StatusOK, out)
}

func inviteCreated(c core.CreatedInvite) inviteCreatedBody {
	return inviteCreatedBody{Invite: inviteOf(c.Invite), Link: c.Link, Emailed: c.Emailed, EmailError: string(c.EmailError)}
}

// createInvite answers POST /api/v1/invites with 201.
func (a *api) createInvite(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseInviteRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	created, err := a.members.Invite(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Location", "/api/v1/invites/"+string(created.Invite.ID))
	writeJSON(w, http.StatusCreated, inviteCreated(created))
}

// revokeInvite answers DELETE /api/v1/invites/{id} with 204.
func (a *api) revokeInvite(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.members.RevokeInvite(r.Context(), who, domain.InviteID(r.PathValue("id"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// acceptInvite answers POST /api/v1/invites/accept with 201 and the session
// cookie. It is public: the invite's secret in Authorization: Bearer is the
// credential. The body may be left out.
func (a *api) acceptInvite(w http.ResponseWriter, r *http.Request) {
	secret, fromCookie := credential(r)
	if fromCookie || !domain.IsInviteSecret(secret) {
		a.fail(w, r, domain.ErrInviteInvalid)
		return
	}
	var body []byte
	if r.ContentLength != 0 {
		var ok bool
		if body, ok = a.readBodyUpTo(w, r, 4<<10); !ok {
			return
		}
	}
	name, err := domain.ParseInviteAcceptRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	accepted, err := a.members.Accept(r.Context(), secret, name)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	addSessionCookie(w, r, accepted.Session)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, inviteAcceptedBody{Secret: accepted.Secret, Member: memberOf(accepted.Member)})
}

// setMemberRole answers PUT /api/v1/members/{id}/role.
func (a *api) setMemberRole(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	role, err := domain.ParseRoleRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	member, err := a.members.SetRole(r.Context(), who, domain.MemberID(r.PathValue("id")), role)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, memberOf(member))
}

// removeMember answers DELETE /api/v1/members/{id} with 204.
func (a *api) removeMember(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.members.Remove(r.Context(), who, domain.MemberID(r.PathValue("id"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// resetSignIn answers POST /api/v1/members/{id}/sign-in-reset with 201.
func (a *api) resetSignIn(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if _, err := io.Copy(io.Discard, http.MaxBytesReader(w, r.Body, maxBody)); err != nil {
		a.fail(w, r, err)
		return
	}
	created, err := a.members.ResetSignIn(r.Context(), who, domain.MemberID(r.PathValue("id")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Location", "/api/v1/invites/"+string(created.Invite.ID))
	writeJSON(w, http.StatusCreated, inviteCreated(created))
}

// membersProblem maps the errors of members and invites (ADR-0038 §10).
func membersProblem(err error) (problem, bool) {
	var (
		request    *domain.InvalidRequestError
		noInvite   *domain.InviteNotFoundError
		noMember   *domain.MemberNotFoundError
		memberMail *domain.MemberExistsError
	)
	switch {
	case errors.As(err, &request):
		return invalidRequestProblem(request), true
	case errors.Is(err, domain.ErrInviteInvalid):
		return newProblem(http.StatusBadRequest, "invite_invalid",
			"The invite is not valid",
			"Check the link: it is the whole address, including everything after the #. Ask the owner who invited you for a new one."), true
	case errors.Is(err, domain.ErrInviteExpired):
		return newProblem(http.StatusGone, "invite_expired",
			"The invite has expired",
			"An invite works for 7 days. Ask the owner who invited you for a new one."), true
	case errors.Is(err, domain.ErrInviteUsed):
		return newProblem(http.StatusGone, "invite_used",
			"The invite was already used",
			"An invite works once. If that was you, sign in with your member token. Otherwise ask an owner for a new invite."), true
	case errors.Is(err, domain.ErrInviteRevoked):
		return newProblem(http.StatusGone, "invite_revoked",
			"The invite was revoked",
			"An owner revoked this invite, or invited the same address again, so only the newest link works. Ask for a new one."), true
	case errors.As(err, &noInvite):
		return newProblem(http.StatusNotFound, "invite_not_found",
			"Invite not found",
			fmt.Sprintf("The hub has no invite %q.", noInvite.ID)), true
	case errors.As(err, &noMember):
		return newProblem(http.StatusNotFound, "member_not_found",
			"Member not found",
			fmt.Sprintf("The hub has no member %q.", noMember.ID)), true
	case errors.As(err, &memberMail):
		return newProblem(http.StatusConflict, "member_exists",
			"Already a member",
			fmt.Sprintf("%s is a member already. To give them a new way in, reset their sign-in.", memberMail.Email)), true
	case errors.Is(err, domain.ErrLastOwner):
		return newProblem(http.StatusConflict, "last_owner",
			"The hub needs an owner",
			"This would leave the hub without an owner. Make someone else an owner first."), true
	case errors.Is(err, domain.ErrSingleUserHub):
		return newProblem(http.StatusConflict, "single_user_hub",
			"This hub has no members",
			"A hub started with --home serves one person on loopback, so there is nobody to invite. Run a team hub with --db instead."), true
	case errors.Is(err, domain.ErrEmailNotConfigured):
		return newProblem(http.StatusConflict, "email_not_configured",
			"Email isn't set up",
			"The email channel needs the hub's SMTP server: start the hub with KOOPLA_SMTP_URL and KOOPLA_SMTP_FROM."), true
	default:
		return problem{}, false
	}
}

// invalidRequestProblem is the 422 of a body that breaks its definition.
func invalidRequestProblem(e *domain.InvalidRequestError) problem {
	var p problem
	switch e.Area {
	case domain.AreaMembers:
		p = newProblem(http.StatusUnprocessableEntity, "members_invalid",
			"The request is invalid",
			"The request breaks InviteRequest, InviteAcceptRequest or RoleRequest in hub-api.schema.json. Nothing was changed.")
	case domain.AreaSettings:
		p = newProblem(http.StatusUnprocessableEntity, "settings_invalid",
			"The settings are invalid",
			"The request breaks SettingsRequest in hub-api.schema.json. Nothing was changed.")
	case domain.AreaNotifications:
		p = newProblem(http.StatusUnprocessableEntity, "notifications_invalid",
			"The notification settings are invalid",
			"The request breaks NotificationChannelRequest in hub-api.schema.json. Nothing was changed.")
	}
	p.Problems = problemItems(e.Problems)
	return p
}
