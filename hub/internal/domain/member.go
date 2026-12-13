package domain

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/koopla-dev/koopla/spec/validate"
)

// Members and invites (ADR-0038 §2, §3).

// Limits of a member's fields.
const (
	// MaxEmailLength is the longest email address, as RFC 5321 allows.
	MaxEmailLength = 254
	// MaxMemberNameLength is the longest display name, in characters.
	MaxMemberNameLength = 80
	// InviteLifetime is how long an invite works.
	InviteLifetime = 7 * 24 * time.Hour
	// InviteSecretPrefix starts every invite secret.
	InviteSecretPrefix = "kpl_inv_"
)

// NewMemberID makes a member id: "mem_" and 16 hex characters.
func NewMemberID(random [IDBytes]byte) MemberID {
	return MemberID("mem_" + hex.EncodeToString(random[:]))
}

// Member is a person of the hub. Members are kept forever: removing one sets
// RemovedAt, so audit entries can still name them.
type Member struct {
	ID    MemberID
	Email string
	Name  string
	Role  Role
	// JoinedAt is when they accepted their invite.
	JoinedAt time.Time
	// RemovedAt is zero while the person is a member.
	RemovedAt time.Time
}

// Current reports whether the person is a member now.
func (m Member) Current() bool { return m.RemovedAt.IsZero() }

// AuditMember is the member behind an audit entry, as the log names them
// when it is read (ADR-0038 §7).
type AuditMember struct {
	ID    MemberID
	Name  string
	Email string
}

// InvalidRequestArea names which of the hub's bodies a request broke, and so
// which problem code it answers with: members_invalid, settings_invalid or
// notifications_invalid.
type InvalidRequestArea string

// The areas.
const (
	AreaMembers       InvalidRequestArea = "members"
	AreaSettings      InvalidRequestArea = "settings"
	AreaNotifications InvalidRequestArea = "notifications"
)

// InvalidRequestError reports a body that breaks its definition in
// hub-api.schema.json, or a value the schema can't check, such as an email
// without an @.
type InvalidRequestError struct {
	Area     InvalidRequestArea
	Problems []validate.Problem
}

func (e *InvalidRequestError) Error() string {
	return string(e.Area) + " request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrRequestNotJSON is returned when a body is not one JSON value. Errors
// that match it also match validate.ErrNotJSON.
var ErrRequestNotJSON = errors.New("the request is not JSON")

// parseRequest checks doc against the definition def of hub-api.schema.json
// and decodes it into out. An empty doc is the empty object when optional.
func parseRequest(area InvalidRequestArea, def string, doc []byte, out any) error {
	if err := validate.HubAPI(def, doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return &InvalidRequestError{Area: area, Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return fmt.Errorf("%w: %w", ErrRequestNotJSON, err)
		default:
			return fmt.Errorf("check the %s request: %w", area, err)
		}
	}
	if err := json.Unmarshal(doc, out); err != nil {
		return fmt.Errorf("decode the %s request: %w", area, err)
	}
	return nil
}

func problem(at, message string) validate.Problem {
	return validate.Problem{Code: validate.CodeSchema, At: at, Message: message}
}

// NormalizeEmail returns email lower-cased, or fails with the problem that
// says why it can't be one: 3 to 254 characters, with exactly one @ and a
// local part and a domain on each side, no spaces or control characters, and
// no first character that starts a spreadsheet formula.
func NormalizeEmail(email string) (string, error) {
	switch {
	case utf8.RuneCountInString(email) < 3 || len(email) > MaxEmailLength:
		return "", errors.New("an email address has 3 to 254 characters")
	case strings.Count(email, "@") != 1:
		return "", errors.New("an email address has exactly one @")
	}
	local, host, _ := strings.Cut(email, "@")
	if local == "" || host == "" {
		return "", errors.New("an email address has something before and after its @")
	}
	for _, r := range email {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "", errors.New("an email address has no spaces or control characters")
		}
	}
	// The audit export puts the address in a CSV cell, which a spreadsheet
	// would run as a formula if it began like one.
	if strings.ContainsRune("=+-@", rune(email[0])) {
		return "", errors.New("an email address doesn't start with =, +, - or @")
	}
	return strings.ToLower(email), nil
}

// CheckMemberName fails when name isn't 1 to 80 characters with no control
// characters.
func CheckMemberName(name string) error {
	if n := utf8.RuneCountInString(name); n < 1 || n > MaxMemberNameLength {
		return errors.New("a name has 1 to 80 characters")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return errors.New("a name has no control characters")
		}
	}
	return nil
}

// DefaultMemberName is the name a member gets when they leave it out: the
// local part of their email, cut to the longest name there is.
func DefaultMemberName(email string) string {
	local, _, _ := strings.Cut(email, "@")
	runes := []rune(local)
	if len(runes) > MaxMemberNameLength {
		runes = runes[:MaxMemberNameLength]
	}
	return string(runes)
}

// InviteRequest is the body of POST /api/v1/invites.
type InviteRequest struct {
	// Email is lower-cased.
	Email string
	Role  Role
}

// ParseInviteRequest checks the body of POST /api/v1/invites and decodes it.
// Role defaults to viewer. It returns an *InvalidRequestError, or an error
// matching ErrRequestNotJSON.
func ParseInviteRequest(doc []byte) (InviteRequest, error) {
	var d struct {
		Email string `json:"email"`
		Role  Role   `json:"role"`
	}
	if err := parseRequest(AreaMembers, "InviteRequest", doc, &d); err != nil {
		return InviteRequest{}, err
	}
	email, err := NormalizeEmail(d.Email)
	if err != nil {
		return InviteRequest{}, &InvalidRequestError{Area: AreaMembers, Problems: []validate.Problem{problem("/email", err.Error())}}
	}
	if d.Role == "" {
		d.Role = RoleViewer
	}
	return InviteRequest{Email: email, Role: d.Role}, nil
}

// ParseInviteAcceptRequest checks the body of POST /api/v1/invites/accept
// and decodes the name, which is empty when the request leaves it out. An
// empty body is the same as {}.
func ParseInviteAcceptRequest(doc []byte) (string, error) {
	if len(strings.TrimSpace(string(doc))) == 0 {
		return "", nil
	}
	var d struct {
		Name string `json:"name"`
	}
	if err := parseRequest(AreaMembers, "InviteAcceptRequest", doc, &d); err != nil {
		return "", err
	}
	if d.Name != "" {
		if err := CheckMemberName(d.Name); err != nil {
			return "", &InvalidRequestError{Area: AreaMembers, Problems: []validate.Problem{problem("/name", err.Error())}}
		}
	}
	return d.Name, nil
}

// ParseRoleRequest checks the body of PUT /api/v1/members/{id}/role and
// decodes the role.
func ParseRoleRequest(doc []byte) (Role, error) {
	var d struct {
		Role Role `json:"role"`
	}
	if err := parseRequest(AreaMembers, "RoleRequest", doc, &d); err != nil {
		return "", err
	}
	return d.Role, nil
}

// InviteID names an invite in the API: "inv_" and 16 hex characters. It is
// never the secret.
type InviteID string

// NewInviteID makes an invite id from random bytes.
func NewInviteID(random [IDBytes]byte) InviteID {
	return InviteID("inv_" + hex.EncodeToString(random[:]))
}

// Invite is a stored one-time invitation to join the hub, or, when Member is
// set, to sign in again as that member (ADR-0038 §3). The hub keeps only its
// secret's hash.
type Invite struct {
	ID InviteID
	// Hash is HashSecret of the secret.
	Hash string
	// Email is lower-cased. For a sign-in reset it is the member's.
	Email string
	Role  Role
	// Member is set for a sign-in reset: the member it signs in again.
	Member    MemberID
	CreatedBy TokenID
	CreatedAt time.Time
	ExpiresAt time.Time
	// UsedAt and RevokedAt are zero while they haven't happened.
	UsedAt    time.Time
	RevokedAt time.Time
}

// NewInviteSecret makes an invite's secret from random bytes: the prefix
// and 64 lowercase hex characters, with the hash the hub stores.
func NewInviteSecret(random [SecretBytes]byte) (secret, hash string) {
	secret = InviteSecretPrefix + hex.EncodeToString(random[:])
	return secret, HashSecret(secret)
}

// IsInviteSecret reports whether s has the form of an invite's secret.
func IsInviteSecret(s string) bool {
	digits, ok := strings.CutPrefix(s, InviteSecretPrefix)
	if !ok || len(digits) != 2*SecretBytes {
		return false
	}
	for _, r := range digits {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}

// Pending reports whether the invite can still be accepted at now.
func (i Invite) Pending(now time.Time) bool { return i.Usable(now) == nil }

// Usable fails with ErrInviteUsed, ErrInviteRevoked or ErrInviteExpired,
// in that order, unless the invite can be accepted at now.
func (i Invite) Usable(now time.Time) error {
	switch {
	case !i.UsedAt.IsZero():
		return ErrInviteUsed
	case !i.RevokedAt.IsZero():
		return ErrInviteRevoked
	case !now.Before(i.ExpiresAt):
		return ErrInviteExpired
	default:
		return nil
	}
}

// The ways an invite fails when it is accepted (ADR-0038 §10).
var (
	// ErrInviteInvalid is a secret that is malformed or unknown.
	ErrInviteInvalid = errors.New("the invite is not valid")
	// ErrInviteExpired is an invite older than InviteLifetime.
	ErrInviteExpired = errors.New("the invite has expired")
	// ErrInviteUsed is an invite that was already accepted.
	ErrInviteUsed = errors.New("the invite was already used")
	// ErrInviteRevoked is an invite an owner revoked or replaced.
	ErrInviteRevoked = errors.New("the invite was revoked")
	// ErrLastOwner is a change that would leave a hub that has had an owner
	// member without one.
	ErrLastOwner = errors.New("the hub needs at least one owner")
	// ErrSingleUserHub is a members change on a hub that has no members.
	ErrSingleUserHub = errors.New("a single-user hub has no members")
	// ErrEmailNotConfigured is the email channel on a hub without SMTP.
	ErrEmailNotConfigured = errors.New("the hub has no SMTP server set up")
	// ErrMailRefused is a mail server that answered, and refused the message.
	ErrMailRefused = errors.New("the mail server refused the message")
)

// InviteNotFoundError reports an invite id the hub doesn't have.
type InviteNotFoundError struct{ ID InviteID }

func (e *InviteNotFoundError) Error() string { return fmt.Sprintf("no invite %q", e.ID) }

// MemberNotFoundError reports a member id the hub doesn't have, or has only
// as a removed member.
type MemberNotFoundError struct{ ID MemberID }

func (e *MemberNotFoundError) Error() string { return fmt.Sprintf("no member %q", e.ID) }

// MemberExistsError reports an invite for an address a current member has.
type MemberExistsError struct{ Email string }

func (e *MemberExistsError) Error() string { return fmt.Sprintf("%s is already a member", e.Email) }

// InviteMail is what the invite email says (ADR-0038 §3).
type InviteMail struct {
	Hub       string
	Link      string
	Role      Role
	InvitedBy string
	ExpiresAt time.Time
	// Reset is true for a sign-in reset: the person is already a member.
	Reset bool
}
