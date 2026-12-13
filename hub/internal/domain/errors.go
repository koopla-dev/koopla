package domain

import (
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// InvalidManifestError reports a manifest that breaks the spec. Problems are
// the checker's, unchanged, so clients see the codes and pointers the
// fixtures use.
type InvalidManifestError struct {
	Problems []validate.Problem
}

func (e *InvalidManifestError) Error() string {
	return "manifest " + e.Unwrap().Error()
}

// Unwrap returns the checker's error, so the conformance runner and other
// callers can match it with errors.As.
func (e *InvalidManifestError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// ErrNotJSON is returned when a manifest is not one JSON value. Errors that
// match it also match validate.ErrNotJSON.
var ErrNotJSON = errors.New("the manifest is not JSON")

// VersionConflictError reports a publish of a version the app already
// published with a different document. A version never changes.
type VersionConflictError struct {
	App     AppID
	Version string
}

func (e *VersionConflictError) Error() string {
	return fmt.Sprintf("%s %s is already published with a different manifest", e.App, e.Version)
}

// NotFoundError reports an app, or one version of an app, that the hub does
// not have. Version is empty when the app itself is missing.
type NotFoundError struct {
	App     AppID
	Version string
}

func (e *NotFoundError) Error() string {
	if e.Version == "" {
		return fmt.Sprintf("app %q not found", e.App)
	}
	return fmt.Sprintf("manifest %s %s not found", e.App, e.Version)
}

// ErrUnauthenticated is returned for a request whose credential is missing,
// malformed, unknown, revoked or expired. The cases are not told apart: that
// would help only an attacker (ADR-0007 §8).
var ErrUnauthenticated = errors.New("not authenticated")

// ForbiddenError reports a principal that may not do what it asked. Scope is
// the scope that would have allowed it; App is the app the request acts for,
// which is not the principal's; Role is the least role that would have
// allowed it (ADR-0037 §10). With none set, the request needs the operator.
type ForbiddenError struct {
	Scope Scope
	App   AppID
	Role  Role
}

func (e *ForbiddenError) Error() string {
	switch {
	case e.Scope != "":
		return fmt.Sprintf("forbidden: needs the %s scope", e.Scope)
	case e.App != "":
		return fmt.Sprintf("forbidden: cannot act for app %q", e.App)
	case e.Role != "":
		return fmt.Sprintf("forbidden: needs the %s role", e.Role)
	default:
		return "forbidden: needs the operator"
	}
}

// The ways an exchange of a pairing code fails because of the code.
var (
	// ErrPairingCodeInvalid is a code that is malformed or unknown.
	ErrPairingCodeInvalid = errors.New("the pairing code is not valid")
	// ErrPairingCodeExpired is a code older than PairingCodeLifetime.
	ErrPairingCodeExpired = errors.New("the pairing code has expired")
	// ErrPairingCodeUsed is a code that was already exchanged.
	ErrPairingCodeUsed = errors.New("the pairing code was already used")
)

// TooManyAttemptsError reports that the hub's budget of failed pairing
// exchanges is used up. RetryAfter is when the next attempt is allowed.
type TooManyAttemptsError struct {
	RetryAfter time.Duration
}

func (e *TooManyAttemptsError) Error() string {
	return fmt.Sprintf("too many failed pairing attempts: retry after %s", e.RetryAfter)
}

// InvalidScopeError reports a scope the hub does not grant, or an
// actions:call:<app> whose app the hub does not have.
type InvalidScopeError struct {
	Scope string
}

func (e *InvalidScopeError) Error() string {
	return fmt.Sprintf("%q is not a scope this hub grants", e.Scope)
}

// TokenNotFoundError reports a token the hub does not have. ID is empty when
// the lookup was by hash.
type TokenNotFoundError struct {
	ID TokenID
}

func (e *TokenNotFoundError) Error() string {
	return fmt.Sprintf("token %q not found", e.ID)
}

// PairingCodeNotFoundError reports a pairing code the hub does not have. ID
// is empty when the lookup was by hash.
type PairingCodeNotFoundError struct {
	ID PairingCodeID
}

func (e *PairingCodeNotFoundError) Error() string {
	return fmt.Sprintf("pairing code %q not found", e.ID)
}

// SignInLinkNotFoundError reports a sign-in link the hub does not have, or
// no longer has (ADR-0036 §9). Links are looked up by hash only, so it names
// nothing.
type SignInLinkNotFoundError struct{}

func (e *SignInLinkNotFoundError) Error() string { return "sign-in link not found" }
