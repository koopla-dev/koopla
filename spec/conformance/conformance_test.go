package conformance_test

import (
	"testing"

	"github.com/koopla-dev/koopla/spec/conformance"
)

// TestChecker runs spec/validate against every fixture. It is the reference
// every other implementation is compared with.
func TestChecker(t *testing.T) {
	t.Parallel()

	conformance.Run(t, conformance.Checker())
}

// TestCallSig runs spec/callsig against every signature fixture. It is the
// reference the hub and the SDK sign and verify with.
func TestCallSig(t *testing.T) {
	t.Parallel()

	conformance.Run(t, conformance.CallSig())
}
