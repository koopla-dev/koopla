package domain

import "time"

// The audit entries of members and invites (ADR-0037 §7). None involves an
// app.
const (
	AuditMemberInvited       AuditAction = "member.invited"
	AuditMemberInviteRevoked AuditAction = "member.invite_revoked"
	AuditMemberJoined        AuditAction = "member.joined"
	AuditMemberSignedInAgain AuditAction = "member.signed_in_again"
	AuditMemberSignInReset   AuditAction = "member.sign_in_reset"
	AuditMemberRoleChanged   AuditAction = "member.role_changed"
	AuditMemberRemoved       AuditAction = "member.removed"
)

// NewMemberInvitedAuditEntry is the entry of an invite created by who.
func NewMemberInvitedAuditEntry(id AuditID, at time.Time, who Principal, invite Invite) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditMemberInvited, nil, struct {
		Invite    InviteID `json:"invite"`
		Email     string   `json:"email"`
		Role      Role     `json:"role"`
		ExpiresAt string   `json:"expiresAt"`
	}{invite.ID, invite.Email, invite.Role, FormatAuditTime(invite.ExpiresAt)})
}

// NewMemberInviteRevokedAuditEntry is the entry of an invite revoked by who.
// replacedBy is the invite that took its place, or "" for none.
func NewMemberInviteRevokedAuditEntry(id AuditID, at time.Time, who Principal, invite Invite, replacedBy InviteID) (AuditEntry, error) {
	var replaced *InviteID
	if replacedBy != "" {
		replaced = &replacedBy
	}
	return newAuditEntry(id, at, who, AuditMemberInviteRevoked, nil, struct {
		Invite     InviteID  `json:"invite"`
		Email      string    `json:"email"`
		ReplacedBy *InviteID `json:"replacedBy"`
	}{invite.ID, invite.Email, replaced})
}

// NewMemberJoinedAuditEntry is the entry of a person who accepted invite and
// became member, with token as their credential. The new member is its
// actor.
func NewMemberJoinedAuditEntry(id AuditID, at time.Time, token Token, member Member, invite InviteID) (AuditEntry, error) {
	who := Principal{Kind: PrincipalMember, Member: member.ID, Role: member.Role, Token: token.ID}
	return newAuditEntry(id, at, who, AuditMemberJoined, nil, struct {
		Member MemberID `json:"member"`
		Email  string   `json:"email"`
		Name   string   `json:"name"`
		Role   Role     `json:"role"`
		Invite InviteID `json:"invite"`
	}{member.ID, member.Email, member.Name, member.Role, invite})
}

// NewMemberSignedInAgainAuditEntry is the entry of a member who accepted a
// sign-in reset and got a new token.
func NewMemberSignedInAgainAuditEntry(id AuditID, at time.Time, token Token, member Member, invite InviteID) (AuditEntry, error) {
	who := Principal{Kind: PrincipalMember, Member: member.ID, Role: member.Role, Token: token.ID}
	return newAuditEntry(id, at, who, AuditMemberSignedInAgain, nil, struct {
		Member MemberID `json:"member"`
		Invite InviteID `json:"invite"`
	}{member.ID, invite})
}

// NewMemberSignInResetAuditEntry is the entry of a reset by who: the tokens
// it revoked, and the invite that signs the member in again.
func NewMemberSignInResetAuditEntry(id AuditID, at time.Time, who Principal, member Member, invite InviteID, revoked []TokenID) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditMemberSignInReset, nil, struct {
		Member  MemberID  `json:"member"`
		Email   string    `json:"email"`
		Invite  InviteID  `json:"invite"`
		Revoked []TokenID `json:"revoked"`
	}{member.ID, member.Email, invite, nonNilTokens(revoked)})
}

// NewMemberRoleChangedAuditEntry is the entry of who changing member's role
// to after.
func NewMemberRoleChangedAuditEntry(id AuditID, at time.Time, who Principal, member Member, after Role) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditMemberRoleChanged, nil, struct {
		Member MemberID `json:"member"`
		Email  string   `json:"email"`
		Before Role     `json:"before"`
		After  Role     `json:"after"`
	}{member.ID, member.Email, member.Role, after})
}

// NewMemberRemovedAuditEntry is the entry of who removing member, and the
// tokens that went with them.
func NewMemberRemovedAuditEntry(id AuditID, at time.Time, who Principal, member Member, revoked []TokenID) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditMemberRemoved, nil, struct {
		Member  MemberID  `json:"member"`
		Email   string    `json:"email"`
		Role    Role      `json:"role"`
		Revoked []TokenID `json:"revoked"`
	}{member.ID, member.Email, member.Role, nonNilTokens(revoked)})
}

func nonNilTokens(t []TokenID) []TokenID {
	if t == nil {
		return []TokenID{}
	}
	return t
}

// The settings.changed entries of the hub's own settings (ADR-0037 §7).
const (
	AuditHubNameSetting   = "hub.name"
	AuditRetentionSetting = "events.retention"
)

// NewSettingChangedAuditEntry is the entry of who changing one setting.
// Before and After are the values as they were and are: a name, or days.
func NewSettingChangedAuditEntry(id AuditID, at time.Time, who Principal, change SettingChange) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditSettingsChanged, nil, struct {
		Setting string `json:"setting"`
		Before  any    `json:"before"`
		After   any    `json:"after"`
	}{change.Setting, change.Before, change.After})
}

// NewChannelChangedAuditEntry is the entry of who setting a notification
// channel up. It records each side's switch, kinds and the URL's origin,
// never the URL (ADR-0037 §7).
func NewChannelChangedAuditEntry(id AuditID, at time.Time, who Principal, channel Channel, before, after ChannelConfig) (AuditEntry, error) {
	return newAuditEntry(id, at, who, AuditSettingsChanged, nil, struct {
		Setting string       `json:"setting"`
		Before  ChannelAudit `json:"before"`
		After   ChannelAudit `json:"after"`
	}{AuditChannelSetting(channel), before.Audit(), after.Audit()})
}
