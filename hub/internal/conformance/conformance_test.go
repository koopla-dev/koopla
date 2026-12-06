// Package conformance runs the hub against the shared fixtures in spec/fixtures
// (ADR-0004 §5). Until the hub has its own code for a kind, the spec checker
// stands in for it, marked with the issue that replaces it.
package conformance_test

import (
	"testing"

	"github.com/koopla-dev/koopla/spec/conformance"
)

func TestHub(t *testing.T) {
	t.Parallel()

	checker := conformance.Checker()
	conformance.Run(t, conformance.Subject{
		// TODO(BORG-393): the hub's manifest registry decodes and refuses manifests itself.
		Manifest: checker.Manifest,
		// TODO(BORG-395): the hub's call transport checks calls and payloads itself.
		Call:    checker.Call,
		Payload: checker.Payload,
		// BORG-407 adds Compare with the compatibility checker.
	})
}
