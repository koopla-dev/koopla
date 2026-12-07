// The fixtures in spec/fixtures test the checker through spec/conformance.
// These tests cover what a fixture can't: errors other than problems, and the
// places where Go deliberately differs from TypeScript.
package validate_test

import (
	"bytes"
	"errors"
	"io/fs"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

func invoicer(t *testing.T) []byte {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, "manifests/valid/invoicer.json")
	if err != nil {
		t.Fatalf("read the invoicer fixture: %v", err)
	}
	return raw
}

// withInput is a valid manifest whose one action has the given input schema.
func withInput(input string) []byte {
	return []byte(`{
		"koopla": "0.1", "app": "forms", "version": "1.0.0",
		"transport": {"kind": "websocket"},
		"actions": {"submit": {"input": ` + input + `, "output": true}}
	}`)
}

func problems(t *testing.T, err error) []validate.Problem {
	t.Helper()

	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidError", err)
	}
	return invalid.Problems
}

func TestNotJSON(t *testing.T) {
	t.Parallel()

	m, err := validate.Manifest(invoicer(t))
	if err != nil {
		t.Fatalf("Manifest(invoicer): %v", err)
	}
	for name, err := range map[string]error{
		"Manifest":       func() error { _, err := validate.Manifest([]byte(`{"koopla":`)); return err }(),
		"Call":           validate.Call([]byte(`{} {}`)),
		"Event":          validate.Event([]byte(`{"event":`)),
		"Rule":           validate.Rule([]byte(`rule: x`)),
		"Manifest.Check": m.Check(validate.ActionInput("void_invoice"), []byte(`{id: 1}`)),
	} {
		if !errors.Is(err, validate.ErrNotJSON) {
			t.Errorf("%s: got %v, want ErrNotJSON", name, err)
		}
	}
}

func TestCheckUnknownSchema(t *testing.T) {
	t.Parallel()

	m, err := validate.Manifest(invoicer(t))
	if err != nil {
		t.Fatalf("Manifest(invoicer): %v", err)
	}
	for _, schema := range []string{
		validate.ActionInput("send_reminder"),
		validate.EventPayload("invoice.voided"),
		"/schemas/Invoice", // a shared schema is not an input, output or payload
	} {
		if err := m.Check(schema, []byte(`{}`)); !errors.Is(err, validate.ErrUnknownSchema) {
			t.Errorf("Check(%q): got %v, want ErrUnknownSchema", schema, err)
		}
	}
}

func TestSchemaPointers(t *testing.T) {
	t.Parallel()

	got := []string{
		validate.ActionInput("create_invoice"),
		validate.ActionOutput("create_invoice"),
		validate.EventPayload("invoice.paid"),
	}
	want := []string{"/actions/create_invoice/input", "/actions/create_invoice/output", "/events/invoice.paid/payload"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("pointers (-want +got):\n%s", diff)
	}
}

func TestInvalidErrorSaysWhatAndWhere(t *testing.T) {
	t.Parallel()

	_, err := validate.Manifest([]byte(`{
		"koopla": "0.1", "app": "Invoicer", "version": "1.2",
		"transport": {"kind": "websocket"}
	}`))
	want := `invalid: schema at "/app": must be lowercase letters and digits joined by single hyphens, starting with a letter, such as crm-sync (and 1 more)`
	if err == nil || err.Error() != want {
		t.Errorf("Error() = %v, want %q", err, want)
	}
}

func TestProblemsAreStable(t *testing.T) {
	t.Parallel()

	// transport.kind fails the const of all three transports, and the url
	// fails in every branch. The validator walks objects in map order.
	doc := []byte(`{
		"koopla": "0.1", "app": "a", "version": "1.0.0",
		"transport": {"kind": "ftp", "url": "ftp://a.example"},
		"actions": {"aB": {"input": {"type": "object"}, "output": true}, "cD": true}
	}`)
	_, err := validate.Manifest(doc)
	first := problems(t, err)
	for i := 1; i < len(first); i++ {
		if a, b := first[i-1], first[i]; a == b || a.At > b.At {
			t.Errorf("problems %d and %d are out of order or equal: %v, %v", i-1, i, a, b)
		}
	}
	for range 20 {
		_, err := validate.Manifest(doc)
		if diff := cmp.Diff(first, problems(t, err)); diff != "" {
			t.Fatalf("problems differ between runs (-first +now):\n%s", diff)
		}
	}
}

// TODO(BORG-435): once the upstream fix for santhosh-tekuri/jsonschema#276 is
// released, this problem is at "/Bad", as it is in TypeScript.
func TestPropertyNamesInAnAppSchemaAreReportedAtTheRoot(t *testing.T) {
	t.Parallel()

	m, err := validate.Manifest(withInput(`{"type": "object", "propertyNames": {"pattern": "^[a-z]+$"}}`))
	if err != nil {
		t.Fatalf("Manifest: %v", err)
	}
	got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"ok": 1, "Bad": 2}`)))
	want := []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "invalid propertyName 'Bad'"}}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("problems (-want +got):\n%s", diff)
	}
}

func TestASchemaGoCannotCompileIsAProblem(t *testing.T) {
	t.Parallel()

	// Lookahead is valid in an ECMA-262 pattern but not in Go's regexp.
	_, err := validate.Manifest(withInput(`{"type": "object", "properties": {"id": {"pattern": "^(?!x)"}}}`))
	got := problems(t, err)
	if len(got) != 1 || got[0].Code != validate.CodeSchema || got[0].At != "/actions/submit/input" {
		t.Errorf("problems = %v, want one schema problem at /actions/submit/input", got)
	}
}

func TestDocumentIsTheCheckedBytes(t *testing.T) {
	t.Parallel()

	raw := invoicer(t)
	m, err := validate.Manifest(raw)
	if err != nil {
		t.Fatal(err)
	}
	got := m.Document()
	if !bytes.Equal(got, raw) {
		t.Fatalf("Document() = %s, want the bytes Manifest checked", got)
	}

	got[0] = 'x'
	raw[1] = 'x'
	if doc := m.Document(); doc[0] != '{' || doc[1] == 'x' {
		t.Error("the document shares memory with its caller")
	}
}
