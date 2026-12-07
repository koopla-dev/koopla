// Package conformance runs an implementation against the shared fixtures in
// spec/fixtures (ADR-0004 §4). It is test support: only _test.go files import
// it.
//
// A package's conformance test hands Run the code under test:
//
//	func TestConformance(t *testing.T) {
//		conformance.Run(t, conformance.Subject{Manifest: checkManifest})
//	}
package conformance

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// Subject is the code under test. Leave a field nil for a kind the package
// does not handle. The functions run in parallel subtests, so they must be
// safe for concurrent use.
//
// Manifest, Call and Payload return nil to accept their input and an error to
// refuse it. The error must be, or wrap, a *validate.InvalidError, whose
// problems the runner compares with the fixture's expected error. Verify
// refuses with an error that is, or wraps, a *callsig.VerifyError.
type Subject struct {
	// Manifest checks a manifest.
	Manifest func(doc []byte) error
	// Call checks one JSON-RPC message of an action call.
	Call func(doc []byte) error
	// Payload checks value against the schema at a JSON Pointer into the
	// manifest: an action's input or output, or an event's payload.
	Payload func(manifest []byte, schema string, value []byte) error
	// Compare compares two versions of a manifest and checks the change
	// against rules, each a rule document (README §6).
	Compare func(before, after []byte, rules [][]byte) (compat.Report, error)
	// Event checks the message an app sends to publish an event.
	Event func(doc []byte) error
	// Rule checks a rule's document.
	Rule func(doc []byte) error
	// Mapping checks a rule against the manifests of the hub's apps (README
	// §9). Its problems point into the rule.
	Mapping func(rule []byte, manifests [][]byte) error
	// Sign signs a call to an app (README §7): it returns the
	// webhook-signature for a "whsk_" secret key, the app id as endpoint,
	// the call id, the timestamp and the body.
	Sign func(secretKey, endpoint, id string, timestamp time.Time, body []byte) (string, error)
	// Verify checks a call's signature headers and body for an app, against
	// the hub's "whpk_" public keys, on the app's clock.
	Verify func(publicKeys []string, endpoint string, headers http.Header, body []byte, now time.Time) error
	// MCP makes the actions and schemas of an MCP server whose tools/list
	// result holds tools, a JSON array of tools as MCP writes them, and
	// lists the tools it skips and the patterns it drops (README §7 "MCP
	// servers"). The hub's subject serves the tools from an MCP server,
	// syncs it, and reads the manifest and the McpSync back.
	MCP func(tools []byte) (MCPResult, error)
}

// Run checks s against every fixture of the kinds it handles, one subtest per
// fixture, named after the fixture's path under spec/fixtures.
//
// Compat cases run when s has Manifest or Compare, and check that each case
// is well formed (ADR-0020 §6–7). Manifest checks that both sides are valid,
// and Compare must report exactly the case's findings, in order, each with
// a one-line reason, and the folder's verdict. Payload
// cases also check their manifest with Manifest, when s has it, and so do
// mapping cases. Mapping cases also check their rule with Rule. Valid
// signature cases run when s has Sign or Verify, and invalid ones when it has
// Verify. MCP cases run when s has Manifest or MCP, and check that each case
// is well formed (ADR-0025 §3.6). Manifest checks the case's actions and
// schemas, and MCP must give exactly them, the case's skips and its relaxed
// patterns, in order, each with a one-line message.
func Run(t *testing.T, s Subject) {
	t.Helper()

	if s.Manifest == nil && s.Call == nil && s.Payload == nil && s.Compare == nil &&
		s.Event == nil && s.Rule == nil && s.Mapping == nil && s.Sign == nil && s.Verify == nil && s.MCP == nil {
		t.Fatal("conformance: the subject handles no kind of fixture")
	}
	files, err := listFixtures(spec.Fixtures)
	if err != nil {
		t.Fatalf("conformance: spec/fixtures breaks the layout of ADR-0004 §3:\n%v", err)
	}

	r := runner{s: s}
	cases := []struct {
		folder string
		when   bool
		check  func(t *testing.T, raw []byte)
	}{
		{"manifests/valid", s.Manifest != nil, func(t *testing.T, raw []byte) { accepts(t, s.Manifest(raw)) }},
		{"manifests/invalid", s.Manifest != nil, r.invalidManifest},
		{"calls/valid", s.Call != nil, func(t *testing.T, raw []byte) { accepts(t, s.Call(raw)) }},
		{"calls/invalid", s.Call != nil, r.invalidCall},
		{"payloads/valid", s.Payload != nil, r.validPayload},
		{"payloads/invalid", s.Payload != nil, r.invalidPayload},
		{"compat/breaking", s.Manifest != nil || s.Compare != nil, r.compat(breaking)},
		{"compat/safe", s.Manifest != nil || s.Compare != nil, r.compat(safe)},
		{"events/valid", s.Event != nil, func(t *testing.T, raw []byte) { accepts(t, s.Event(raw)) }},
		{"events/invalid", s.Event != nil, r.invalidEvent},
		{"rules/valid", s.Rule != nil, func(t *testing.T, raw []byte) { accepts(t, s.Rule(raw)) }},
		{"rules/invalid", s.Rule != nil, r.invalidRule},
		{"mappings/valid", s.Mapping != nil, r.validMapping},
		{"mappings/invalid", s.Mapping != nil, r.invalidMapping},
		{"signatures/valid", s.Sign != nil || s.Verify != nil, r.validSignature},
		{"signatures/invalid", s.Verify != nil, r.invalidSignature},
		{"mcp", s.Manifest != nil || s.MCP != nil, r.mcp},
	}
	for _, c := range cases {
		if !c.when {
			continue
		}
		for _, name := range files[c.folder] {
			t.Run(name, func(t *testing.T) {
				t.Parallel()

				raw, err := fs.ReadFile(spec.Fixtures, name)
				if err != nil {
					t.Fatalf("read %s: %v", name, err)
				}
				c.check(t, raw)
			})
		}
	}
}

type runner struct{ s Subject }

func (r runner) invalidManifest(t *testing.T, raw []byte) {
	t.Helper()
	invalidDocument(t, raw, r.s.Manifest, validate.CodeSchema, validate.CodeUnresolvedRef, validate.CodeInputNotObject, validate.CodePatternNotPortable)
}

func (r runner) invalidCall(t *testing.T, raw []byte) {
	t.Helper()
	invalidDocument(t, raw, r.s.Call, validate.CodeSchema)
}

func invalidDocument(t *testing.T, raw []byte, check func([]byte) error, codes ...validate.Code) {
	t.Helper()

	c, err := fields(raw, "description", "error", "document")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	want, err := expectedError(c["error"], c["document"], codes...)
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	refuses(t, check(c["document"]), want)
}

func (r runner) validPayload(t *testing.T, raw []byte) {
	t.Helper()

	c, err := fields(raw, "description", "manifest", "schema", "value")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	manifest, schema := r.payloadTarget(t, c)
	accepts(t, r.s.Payload(manifest, schema, c["value"]))
}

func (r runner) invalidPayload(t *testing.T, raw []byte) {
	t.Helper()

	c, err := fields(raw, "description", "manifest", "schema", "value", "error")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	want, err := expectedError(c["error"], c["value"], validate.CodeSchema)
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	manifest, schema := r.payloadTarget(t, c)
	refuses(t, r.s.Payload(manifest, schema, c["value"]), want)
}

// payloadTarget reads the manifest fixture a payload case names and checks
// that its schema pointer names an input, output or payload in it.
func (r runner) payloadTarget(t *testing.T, c map[string]json.RawMessage) (manifest []byte, schema string) {
	t.Helper()

	var name string
	if err := json.Unmarshal(c["manifest"], &name); err != nil || !strings.HasPrefix(name, "manifests/valid/") {
		t.Fatalf(`fixture: "manifest" must be the path of a fixture in manifests/valid/, got %s`, c["manifest"])
	}
	if err := json.Unmarshal(c["schema"], &schema); err != nil || !payloadSchema.MatchString(schema) {
		t.Fatalf(`fixture: "schema" must point at an action's input or output or an event's payload, got %s`, c["schema"])
	}
	manifest, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatalf("fixture: read its manifest: %v", err)
	}
	doc, err := decode(manifest)
	if err != nil {
		t.Fatalf("fixture: %s: %v", name, err)
	}
	if _, ok := jsonpointer.Resolve(doc, schema); !ok {
		t.Fatalf("fixture: %s has no schema at %s", name, schema)
	}
	if r.s.Manifest != nil {
		if err := r.s.Manifest(manifest); err != nil {
			t.Fatalf("the subject refuses the case's manifest %s: %v", name, err)
		}
	}
	return manifest, schema
}

// accepts fails the test unless the subject accepted its input.
func accepts(t *testing.T, err error) {
	t.Helper()

	if err != nil {
		t.Errorf("the subject refuses a valid fixture:\n%s", describe(err))
	}
}

// refuses fails the test unless the subject refused its input with a problem
// that has the expected code and location. Other problems may come with it.
func refuses(t *testing.T, err error, want expected) {
	t.Helper()

	if err == nil {
		t.Fatalf("the subject accepts an invalid fixture; want %s at %q", want.Code, want.At)
	}
	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("the subject refuses with %T, which is not a *validate.InvalidError: %v", err, err)
	}
	if !slices.ContainsFunc(invalid.Problems, func(p validate.Problem) bool {
		return p.Code == want.Code && p.At == want.At
	}) {
		t.Errorf("no problem is %s at %q; the subject reports:\n%s", want.Code, want.At, describe(err))
	}
}

func describe(err error) string {
	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		return err.Error()
	}
	var b strings.Builder
	for _, p := range invalid.Problems {
		fmt.Fprintf(&b, "  %s\n", p)
	}
	return b.String()
}

// Checker is the subject backed by spec/validate. A package uses its fields as
// stand-ins for the kinds it has no code of its own for yet (ADR-0004 §5),
// each marked with the issue that replaces it.
func Checker() Subject {
	return Subject{
		Manifest: func(doc []byte) error {
			_, err := validate.Manifest(doc)
			return err
		},
		Call:    validate.Call,
		Event:   validate.Event,
		Rule:    validate.Rule,
		Mapping: checkMapping,
		Compare: compareVersions,
		MCP:     translateTools,
		Payload: func(manifest []byte, schema string, value []byte) error {
			m, err := validate.Manifest(manifest)
			if err != nil {
				return fmt.Errorf("the payload's manifest: %w", err)
			}
			return m.Check(schema, value)
		},
	}
}
