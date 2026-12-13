package domain

import "fmt"

// Role is what a person may do on the hub: viewer, editor or owner (ADR-0038
// §4). Roles are ordered, and each may do everything the one below it may.
type Role string

// The roles, lowest first.
const (
	// RoleViewer reads everything a person reads, and changes nothing.
	RoleViewer Role = "viewer"
	// RoleEditor changes how apps work together: rules, replays, pairing and
	// credentials.
	RoleEditor Role = "editor"
	// RoleOwner runs the hub: people, settings and notifications.
	RoleOwner Role = "owner"
)

// Roles returns every role, lowest first. Each call returns a new slice.
func Roles() []Role { return []Role{RoleViewer, RoleEditor, RoleOwner} }

// rank orders the roles. Anything that isn't a role ranks 0 and passes no
// check.
func (r Role) rank() int {
	switch r {
	case RoleViewer:
		return 1
	case RoleEditor:
		return 2
	case RoleOwner:
		return 3
	default:
		return 0
	}
}

// AtLeast reports whether r may do everything least may. A value that is not
// a role is at least nothing, and nothing is at least it.
func (r Role) AtLeast(least Role) bool {
	return r.rank() > 0 && least.rank() > 0 && r.rank() >= least.rank()
}

// ParseRole checks that s names a role. It fails with an *InvalidRoleError
// for anything else.
func ParseRole(s string) (Role, error) {
	role := Role(s)
	if role.rank() == 0 {
		return "", &InvalidRoleError{Role: s}
	}
	return role, nil
}

// InvalidRoleError reports a role that isn't viewer, editor or owner.
type InvalidRoleError struct {
	Role string
}

func (e *InvalidRoleError) Error() string {
	return fmt.Sprintf("%q is not a role: use viewer, editor or owner", e.Role)
}

// MemberID names a member in the API: "mem_" and 16 hex characters.
type MemberID string
