package domain

import (
	"errors"
	"fmt"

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
