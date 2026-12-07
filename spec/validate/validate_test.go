// The fixtures in spec/fixtures test the checker through spec/conformance.
// These tests cover what a fixture can't: errors other than problems, and the
// places where Go deliberately differs from TypeScript.
package validate_test

import (
	"bytes"
	"encoding/json"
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

// A name that breaks propertyNames in an app's own schema is at the member,
// as in TypeScript, wherever the object is (BORG-478). v6.0.3 of the
// validator could report it at a member it checked later (#276; ADR-0004 §1
// pins a fixed build), so each case has other members after the object, and
// runs often enough for Go's map order to visit them in every order.
func TestPropertyNamesInAnAppSchemaAreReportedAtTheMember(t *testing.T) {
	t.Parallel()

	names := `{"type": "object", "propertyNames": {"pattern": "^[a-z]+$"}}`
	tree := `{"type": "object", "additionalProperties": {"$ref": "#/schemas/Tree"}, "propertyNames": {"pattern": "^[a-z]+$"}}`
	tests := []struct {
		name, input, value string
		want               []string
	}{
		{"at the top", names, `{"ok": 1, "Bad": 2}`, []string{"/Bad"}},
		{"an empty name at the top", `{"type": "object", "propertyNames": {"minLength": 1}}`, `{"": 1}`, []string{"/"}},
		{
			"in a member, with members after it",
			`{"type": "object", "properties": {"a": ` + names + `, "b": {"type": "object"}, "c": {"type": "object"}}}`,
			`{"a": {"Bad": 1}, "b": {"x": 1}, "c": {"y": 1}}`,
			[]string{"/a/Bad"},
		},
		{
			"in two objects at the same depth",
			`{"type": "object", "additionalProperties": ` + names + `}`,
			`{"a": {"Bad": 1}, "b": {"ok": 1}, "c": {"Bad": 1}}`,
			[]string{"/a/Bad", "/c/Bad"},
		},
		{
			"through a $ref and an array",
			`{"type": "object", "properties": {"list": {"type": "array", "items": {"$ref": "#/schemas/Names"}}}}`,
			`{"list": [{"ok": 1}, {"Bad": 1}, {"ok": 2}]}`,
			[]string{"/list/1/Bad"},
		},
		{
			"deeper than the validator's first slice",
			`{"type": "object", "properties": {"tree": {"$ref": "#/schemas/Tree"}}}`,
			`{"tree": {"a": {"b": {"c": {"d": {"e": {"f": {"g": {"h": {"Bad": {}}, "i": {}}}}}}}}}}`,
			[]string{"/tree/a/b/c/d/e/f/g/h/Bad"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			m, err := validate.Manifest([]byte(`{
				"koopla": "0.1", "app": "forms", "version": "1.0.0",
				"transport": {"kind": "websocket"},
				"actions": {"submit": {"input": ` + tt.input + `, "output": true}},
				"schemas": {"Names": ` + names + `, "Tree": ` + tree + `}
			}`))
			if err != nil {
				t.Fatalf("Manifest: %v", err)
			}
			for range 20 {
				var got []string
				for _, p := range problems(t, m.Check(validate.ActionInput("submit"), []byte(tt.value))) {
					got = append(got, p.At)
				}
				if diff := cmp.Diff(tt.want, got); diff != "" {
					t.Fatalf("locations (-want +got):\n%s", diff)
				}
			}
		})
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

func TestWalkSchemaVisitsSubschemasOnly(t *testing.T) {
	t.Parallel()

	var schema any
	if err := json.Unmarshal([]byte(`{
		"properties": {"$ref": {"const": {"type": "data"}}, "a/b": true},
		"items": {"$ref": "#/schemas/Item"},
		"anyOf": [{"type": "string"}, false],
		"$defs": {"Tag": {"enum": [{"properties": {}}]}},
		"dependencies": {"a": ["b"]}
	}`), &schema); err != nil {
		t.Fatal(err)
	}
	var got []string
	validate.WalkSchema(schema, "/actions/tag/input", func(_ map[string]any, at string) {
		got = append(got, at)
	})
	want := []string{
		"/actions/tag/input",
		"/actions/tag/input/items",
		"/actions/tag/input/anyOf/0",
		"/actions/tag/input/$defs/Tag",
		"/actions/tag/input/properties/$ref",
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("WalkSchema visits (-want +got):\n%s", diff)
	}
}

func TestWalkSchemaReadsWhatVisitLeaves(t *testing.T) {
	t.Parallel()

	schema := map[string]any{"$defs": map[string]any{"A": map[string]any{}}, "not": map[string]any{}}
	var got []string
	validate.WalkSchema(schema, "", func(s map[string]any, at string) {
		delete(s, "$defs")
		got = append(got, at)
	})
	if diff := cmp.Diff([]string{"", "/not"}, got); diff != "" {
		t.Errorf("WalkSchema visits (-want +got):\n%s", diff)
	}
}
