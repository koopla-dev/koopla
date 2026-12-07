// The compat/ fixtures test Compare through spec/conformance. These tests
// cover each rule of ADR-0020 §3–5 on its own, at both ends, and what a
// fixture can't: errors, reasons and determinism.
package compat_test

import (
	"errors"
	"fmt"
	"io/fs"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/mapping"
	"github.com/koopla-dev/koopla/spec/validate"
)

// manifest checks a manifest of the app invoicer with the given members,
// such as `"actions": {…}`.
func manifest(t *testing.T, app, version, members string) *validate.CheckedManifest {
	t.Helper()

	doc := fmt.Sprintf(`{"koopla": "0.1", "app": %q, "version": %q,
		"transport": {"kind": "http", "url": "https://%s.example/koopla"}, %s}`, app, version, app, members)
	m, err := validate.Manifest([]byte(doc))
	if err != nil {
		t.Fatalf("Manifest(%s): %v", doc, err)
	}
	return m
}

// compare compares two versions of invoicer, without rules.
func compare(t *testing.T, before, after string) compat.Report {
	t.Helper()

	r, err := compat.Compare(manifest(t, "invoicer", "1.0.0", before), manifest(t, "invoicer", "2.0.0", after), nil)
	if err != nil {
		t.Fatalf("Compare: %v", err)
	}
	return r
}

// summary writes each finding as "code effect at path", path joined by dots.
func summary(r compat.Report) []string {
	out := []string{}
	for _, f := range r.Findings {
		out = append(out, strings.TrimSpace(fmt.Sprintf("%s %s %s %s", f.Code, f.Effect, f.At, strings.Join(f.Path, "."))))
	}
	return out
}

// inOut is a manifest whose action act has schema at the end: its input
// ("input") or its output ("output").
func inOut(end, schema string) string {
	if end == "input" {
		return fmt.Sprintf(`"actions": {"act": {"input": %s, "output": {"type": "object"}}}`, schema)
	}
	return fmt.Sprintf(`"actions": {"act": {"input": {"type": "object"}, "output": %s}}`, schema)
}

// field is a schema of an object with one property x, required when
// required is true.
func field(x string, required bool) string {
	req := ""
	if required {
		req = `, "required": ["x"]`
	}
	return fmt.Sprintf(`{"type": "object", "properties": {"x": %s}%s}`, x, req)
}

// TestChanges checks every code at an input and at an output, wider,
// narrower and neither (ADR-0020 §3–4).
func TestChanges(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name          string
		before, after string
		// input and output are the findings at each end, as summary writes
		// them without at.
		input, output []string
		reason        string
	}{
		{
			name:   "a wider type",
			before: field(`{"type": "integer"}`, false), after: field(`{"type": "number"}`, false),
			input: []string{"type_changed safe x"}, output: []string{"type_changed breaking x"},
			reason: "integer → number",
		},
		{
			name:   "a narrower type",
			before: field(`{"type": ["string", "null"]}`, false), after: field(`{"type": "string"}`, false),
			input: []string{"type_changed breaking x"}, output: []string{"type_changed safe x"},
			reason: "string or null → string",
		},
		{
			name:   "another type",
			before: field(`{"type": "string"}`, false), after: field(`{"type": "integer"}`, false),
			input: []string{"type_changed breaking x"}, output: []string{"type_changed breaking x"},
			reason: "string → integer",
		},
		{
			name:   "an integer is a number",
			before: field(`{"type": ["integer", "number"]}`, false), after: field(`{"type": "number"}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "no type is any type",
			before: field(`{}`, false), after: field(`{"type": "string"}`, false),
			input: []string{"type_changed breaking x"}, output: []string{"type_changed safe x"},
			reason: "any type → string",
		},
		{
			name:   "an enum's types",
			before: field(`{"enum": ["a", 1]}`, false), after: field(`{"type": ["string", "integer"], "enum": ["a", 1]}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "more values",
			before: field(`{"enum": ["a", "b"]}`, false), after: field(`{"enum": ["a", "b", "c"]}`, false),
			input: []string{"values_changed safe x"}, output: []string{"values_changed breaking x"},
			reason: `"c" added`,
		},
		{
			name:   "fewer values",
			before: field(`{"type": "string", "enum": ["a", "b"]}`, false), after: field(`{"type": "string", "const": "a"}`, false),
			input: []string{"values_changed breaking x"}, output: []string{"values_changed safe x"},
			reason: `"b" removed`,
		},
		{
			name:   "other values",
			before: field(`{"type": "string", "enum": ["a", "b"]}`, false), after: field(`{"type": "string", "enum": ["a", "c"]}`, false),
			input: []string{"values_changed breaking x"}, output: []string{"values_changed breaking x"},
			reason: `"b" removed, "c" added`,
		},
		{
			name:   "any value",
			before: field(`{"type": "string", "enum": ["a"]}`, false), after: field(`{"type": "string"}`, false),
			input: []string{"values_changed safe x"}, output: []string{"values_changed breaking x"},
			reason: `"a" → any value`,
		},
		{
			name:   "the same numbers, written another way",
			before: field(`{"enum": [1, 2.5]}`, false), after: field(`{"enum": [1.0, 25e-1]}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "an inclusive bound is wider",
			before: field(`{"type": "number", "exclusiveMinimum": 0}`, false), after: field(`{"type": "number", "minimum": 0}`, false),
			input: []string{"constraint_changed safe x"}, output: []string{"constraint_changed breaking x"},
			reason: "minimum > 0 → ≥ 0",
		},
		{
			name:   "a lower maximum is narrower",
			before: field(`{"type": "number", "maximum": 10}`, false), after: field(`{"type": "number", "exclusiveMaximum": 10}`, false),
			input: []string{"constraint_changed breaking x"}, output: []string{"constraint_changed safe x"},
			reason: "maximum ≤ 10 → < 10",
		},
		{
			name:   "the tightest lower bound counts",
			before: field(`{"type": "number", "minimum": 2, "exclusiveMinimum": 1}`, false), after: field(`{"type": "number", "minimum": 2}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "the tightest upper bound counts",
			before: field(`{"type": "number", "maximum": 5, "exclusiveMaximum": 5}`, false), after: field(`{"type": "number", "exclusiveMaximum": 5}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "a bound added",
			before: field(`{"type": "string"}`, false), after: field(`{"type": "string", "maxLength": 3}`, false),
			input: []string{"constraint_changed breaking x"}, output: []string{"constraint_changed safe x"},
			reason: "maxLength none → 3",
		},
		{
			name:   "every bound wider",
			before: field(`{"type": "array", "minItems": 2, "maxItems": 3, "uniqueItems": true}`, false),
			after:  field(`{"type": "array", "minItems": 1, "maxItems": 4}`, false),
			input:  []string{"constraint_changed safe x"}, output: []string{"constraint_changed breaking x"},
			reason: "minItems 2 → 1, maxItems 3 → 4, uniqueItems true → false",
		},
		{
			name:   "a mixed change of bounds",
			before: field(`{"type": "string", "minLength": 1, "maxLength": 5}`, false),
			after:  field(`{"type": "string", "minLength": 2, "maxLength": 10}`, false),
			input:  []string{"constraint_changed breaking x"}, output: []string{"constraint_changed breaking x"},
			reason: "minLength 1 → 2, maxLength 5 → 10",
		},
		{
			name:   "closed to more properties",
			before: field(`{"type": "object", "maxProperties": 3}`, false),
			after:  field(`{"type": "object", "maxProperties": 3, "minProperties": 1, "additionalProperties": false}`, false),
			input:  []string{"constraint_changed breaking x"}, output: []string{"constraint_changed safe x"},
			reason: "minProperties none → 1, additionalProperties true → false",
		},
		{
			name:   "a new pattern",
			before: field(`{"type": "string"}`, false), after: field(`{"type": "string", "pattern": "^[A-Z]{3}$"}`, false),
			input: []string{"constraint_changed breaking x"}, output: []string{"constraint_changed breaking x"},
			reason: `pattern none → "^[A-Z]{3}$"`,
		},
		{
			name:   "another multipleOf",
			before: field(`{"type": "number", "multipleOf": 2}`, false), after: field(`{"type": "number", "multipleOf": 4}`, false),
			input: []string{"constraint_changed breaking x"}, output: []string{"constraint_changed breaking x"},
			reason: "multipleOf 2 → 4",
		},
		{
			name:   "a keyword compared whole",
			before: field(`{"type": "string"}`, false), after: field(`{"type": "string", "not": {"const": ""}}`, false),
			input: []string{"schema_changed breaking x"}, output: []string{"schema_changed breaking x"},
			reason: "not added",
		},
		{
			name:   "a field removed",
			before: field(`{"type": "string"}`, false), after: `{"type": "object"}`,
			input: []string{"field_removed breaking x"}, output: []string{"field_removed breaking x"},
			reason: "removed",
		},
		{
			name:   "an optional field added",
			before: `{"type": "object"}`, after: field(`{"type": "string"}`, false),
			input: []string{"field_added safe x"}, output: []string{"field_added safe x"},
			reason: "added",
		},
		{
			name:   "a required field added",
			before: `{"type": "object"}`, after: field(`{"type": "string"}`, true),
			input: []string{"field_added breaking x"}, output: []string{"field_added safe x"},
			reason: "added, required",
		},
		{
			name:   "a field now required",
			before: field(`{"type": "string"}`, false), after: field(`{"type": "string"}`, true),
			input: []string{"required_added breaking x"}, output: []string{"required_added safe x"},
			reason: "now required",
		},
		{
			name:   "an undeclared name now required",
			before: `{"type": "object"}`, after: `{"type": "object", "required": ["x"]}`,
			input: []string{"required_added breaking x"}, output: []string{"required_added safe x"},
			reason: "now required",
		},
		{
			name:   "a field no longer required",
			before: field(`{"type": "string"}`, true), after: field(`{"type": "string"}`, false),
			input: []string{"required_removed safe x"}, output: []string{"required_removed breaking x"},
			reason: "no longer required",
		},
		{
			name:   "a change at the root",
			before: `{"type": "object"}`, after: `{"type": "object", "minProperties": 1}`,
			input: []string{"constraint_changed breaking"}, output: []string{"constraint_changed safe"},
		},
		{
			name: "annotations",
			before: field(`{"type": "string", "title": "X", "description": "x", "examples": ["a"], "default": "a",
				"deprecated": false, "readOnly": false, "writeOnly": false, "$comment": "x", "format": "email",
				"contentEncoding": "base64", "contentMediaType": "text/plain", "contentSchema": {}}`, false),
			after: field(`{"type": "string", "x-unknown": true}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "allOf flattens into one node",
			before: `{"type": "object", "allOf": [{"properties": {"x": {"type": "string"}}}, {"required": ["x"]}]}`,
			after:  field(`{"type": "string"}`, true),
			input:  []string{}, output: []string{},
		},
		{
			name:   "a property declared in two parts",
			before: `{"type": "object", "properties": {"x": {"type": "number"}}, "allOf": [{"properties": {"x": {"maximum": 5}}}]}`,
			after:  field(`{"type": "number", "maximum": 5}`, false),
			input:  []string{}, output: []string{},
		},
		{
			name:   "types intersect across parts",
			before: `{"type": "object", "properties": {"x": {"type": ["string", "null"], "allOf": [{"type": "string"}]}}}`,
			after:  field(`{"type": "string"}`, false),
			input:  []string{}, output: []string{},
		},
		{
			name:   "a true schema is any value",
			before: field(`true`, false), after: field(`{}`, false),
			input: []string{}, output: []string{},
		},
		{
			name:   "a false schema is nothing",
			before: field(`false`, false), after: field(`{"type": "string"}`, false),
			input: []string{"type_changed safe x"}, output: []string{"type_changed breaking x"},
			reason: "nothing → string",
		},
		{
			name:   "array items share the array's path",
			before: field(`{"type": "array", "items": {"type": "string"}}`, false),
			after:  field(`{"type": "array", "items": {"type": "integer"}}`, false),
			input:  []string{"type_changed breaking x"}, output: []string{"type_changed breaking x"},
			reason: "string → integer",
		},
		{
			name:   "fields of items",
			before: field(`{"type": "array", "items": {"type": "object", "properties": {"qty": {"type": "integer"}}}}`, false),
			after:  field(`{"type": "array", "items": {"type": "object", "properties": {"qty": {"type": "number"}}}}`, false),
			input:  []string{"type_changed safe x.qty"}, output: []string{"type_changed breaking x.qty"},
		},
		{
			name:   "an array and its items merge",
			before: field(`{"type": "array", "maxItems": 5, "items": {"type": "integer", "maximum": 5}}`, false),
			after:  field(`{"type": "array", "maxItems": 3, "items": {"type": "integer", "maximum": 9}}`, false),
			input:  []string{"constraint_changed breaking x"}, output: []string{"constraint_changed breaking x"},
			reason: "maxItems 5 → 3; maximum ≤ 5 → ≤ 9",
		},
		{
			name:   "items no longer constrained",
			before: field(`{"type": "array", "items": {"type": "string"}}`, false),
			after:  field(`{"type": "array"}`, false),
			input:  []string{"type_changed safe x"}, output: []string{"type_changed breaking x"},
			reason: "string → any type",
		},
	}
	for _, tt := range tests {
		for _, end := range []string{"input", "output"} {
			t.Run(tt.name+" in an "+end, func(t *testing.T) {
				t.Parallel()

				r := compare(t, inOut(end, tt.before), inOut(end, tt.after))
				want := tt.input
				if end == "output" {
					want = tt.output
				}
				if diff := cmp.Diff(atEnd(want, end), summary(r)); diff != "" {
					t.Errorf("findings (-want +got):\n%s", diff)
				}
				if tt.reason != "" && len(r.Findings) > 0 && r.Findings[0].Reason != tt.reason {
					t.Errorf("reason = %q, want %q", r.Findings[0].Reason, tt.reason)
				}
			})
		}
	}
}

// atEnd adds the action's input or output to each "code effect path".
func atEnd(findings []string, end string) []string {
	out := []string{}
	for _, f := range findings {
		parts := strings.SplitN(f, " ", 3)
		parts = slices.Insert(parts, 2, "/actions/act/"+end)
		out = append(out, strings.TrimSpace(strings.Join(parts, " ")))
	}
	return out
}

func TestActionsAndEvents(t *testing.T) {
	t.Parallel()

	const (
		act   = `"act": {"input": {"type": "object"}, "output": {"type": "object"}}`
		other = `"other": {"input": {"type": "object"}, "output": {"type": "object"}}`
		paid  = `"invoice.paid": {"payload": {"type": "object"}}`
		sent  = `"invoice.sent": {"payload": {"type": "object"}}`
	)
	r := compare(t,
		fmt.Sprintf(`"actions": {%s}, "events": {%s}`, act, paid),
		fmt.Sprintf(`"actions": {%s}, "events": {%s}`, other, sent))
	want := []string{
		"action_removed breaking /actions/act",
		"action_added safe /actions/other",
		"event_removed breaking /events/invoice.paid",
		"event_added safe /events/invoice.sent",
	}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
	for _, f := range r.Findings {
		if want := map[compat.Effect]string{compat.Breaking: "removed", compat.Safe: "added"}[f.Effect]; f.Reason != want {
			t.Errorf("%s: reason = %q, want %q", f.Code, f.Reason, want)
		}
	}
}

// TestNonSchemaMembers: only actions, events and the schemas they reach are
// compared (ADR-0020 §3).
func TestNonSchemaMembers(t *testing.T) {
	t.Parallel()

	before := manifest(t, "invoicer", "1.0.0", `"description": "a", "actions": {"act": {"description": "a",
		"input": {"type": "object"}, "output": {"type": "object"}, "idempotent": true, "timeoutMs": 1000}},
		"schemas": {"Unused": {"type": "string"}}`)
	after := manifest(t, "invoicer", "1.1.0", `"description": "b", "actions": {"act": {"description": "b",
		"input": {"type": "object"}, "output": {"type": "object"}, "idempotent": false, "timeoutMs": 2000}},
		"schemas": {"Unused": {"type": "integer"}}`)
	r, err := compat.Compare(before, after, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Findings) != 0 {
		t.Errorf("findings = %q, want none", summary(r))
	}
}

func TestSharedSchemas(t *testing.T) {
	t.Parallel()

	members := func(amount string) string {
		return fmt.Sprintf(`"actions": {"act": {"input": {"type": "object"}, "output": {"$ref": "#/schemas/Invoice"}}},
			"events": {"invoice.paid": {"payload": {"type": "object", "properties": {
				"invoice": {"$ref": "#/schemas/Invoice"}, "amount": {"$ref": "#/schemas/Invoice/properties/amount"}}}}},
			"schemas": {"Invoice": {"type": "object", "properties": {"amount": %s}}}`, amount)
	}
	r := compare(t, members(`{"type": "number"}`), members(`{"type": "string"}`))
	want := []string{
		"type_changed breaking /actions/act/output amount",
		"type_changed breaking /events/invoice.paid/payload amount",
		"type_changed breaking /events/invoice.paid/payload invoice.amount",
	}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
}

// TestRefInsideAKeywordComparedWhole: a keyword compared whole reads the
// schemas its $refs name, so a change in one is not missed.
func TestRefInsideAKeywordComparedWhole(t *testing.T) {
	t.Parallel()

	members := func(id string) string {
		return fmt.Sprintf(`"actions": {"act": {"input": {"type": "object", "properties": {
			"x": {"anyOf": [{"$ref": "#/schemas/Id"}, {"type": "null"}]}}}, "output": {"type": "object"}}},
			"schemas": {"Id": %s}`, id)
	}
	r := compare(t, members(`{"type": "string"}`), members(`{"type": "integer"}`))
	want := []string{"schema_changed breaking /actions/act/input x"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
	if r.Findings[0].Reason != "anyOf changed" {
		t.Errorf("reason = %q, want %q", r.Findings[0].Reason, "anyOf changed")
	}
}

// tree is a recursive schema: a node has a name and child nodes.
func tree(name string) string {
	return fmt.Sprintf(`"actions": {"act": {"input": {"type": "object"}, "output": {"$ref": "#/schemas/Tree"}}},
		"schemas": {"Tree": {"type": "object", "properties": {
			"name": {"type": %q}, "children": {"type": "array", "items": {"$ref": "#/schemas/Tree"}}}}}`, name)
}

func TestRecursiveSchema(t *testing.T) {
	t.Parallel()

	if r := compare(t, tree("string"), tree("string")); len(r.Findings) != 0 {
		t.Errorf("an unchanged recursive schema: findings = %q, want none", summary(r))
	}

	// The change is reported once, where the recursion starts, not again
	// under children (ADR-0020 §3.5).
	r := compare(t, tree("string"), tree("integer"))
	want := []string{"type_changed breaking /actions/act/output name"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
}

// category is a payload that refers to itself twice: its parent and its
// children are categories.
func category(extra string) string {
	return fmt.Sprintf(`"events": {"category.changed": {"payload": {"$ref": "#/schemas/Category"}}},
		"schemas": {"Category": {"type": "object", "properties": {"name": {"type": "string"}%s,
			"parent": {"$ref": "#/schemas/Category"},
			"children": {"type": "array", "items": {"$ref": "#/schemas/Category"}}}}}`, extra)
}

func TestRecursiveSchemaWithFanOut(t *testing.T) {
	t.Parallel()

	r := compare(t, category(""), category(`, "slug": {"type": "string"}`))
	want := []string{"field_added safe /events/category.changed/payload slug"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
}

// wide is a recursive schema with a fan-out of n: each of its n properties
// is the schema itself.
func wide(n int, extra string) string {
	props := make([]string, n)
	for i := range props {
		props[i] = fmt.Sprintf(`"p%d": {"$ref": "#/schemas/Tree"}`, i)
	}
	return fmt.Sprintf(`"actions": {"act": {"input": {"$ref": "#/schemas/Tree"}, "output": {"type": "object"}}},
		"schemas": {"Tree": {"type": "object", "properties": {%s%s}}}`, strings.Join(props, ", "), extra)
}

func TestWideRecursiveSchema(t *testing.T) {
	t.Parallel()

	start := time.Now()
	r := compare(t, wide(10, ""), wide(10, `, "z": {"type": "string"}`))
	if took := time.Since(start); took > 2*time.Second {
		t.Errorf("Compare took %s", took)
	}
	want := []string{"field_added safe /actions/act/input z"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
}

// TestRecursiveRefInsideAKeywordComparedWhole: a keyword compared whole
// resolves each $ref once on the way down, so a recursive one ends.
func TestRecursiveRefInsideAKeywordComparedWhole(t *testing.T) {
	t.Parallel()

	members := func(leaf string) string {
		refs := strings.Repeat(`, {"$ref": "#/schemas/T"}`, 10)
		return fmt.Sprintf(`"actions": {"act": {"input": {"type": "object", "properties": {"x": {"$ref": "#/schemas/T"}}},
			"output": {"type": "object"}}},
			"schemas": {"T": {"anyOf": [{"type": %q}%s]}}`, leaf, refs)
	}
	start := time.Now()
	r := compare(t, members("string"), members("integer"))
	if took := time.Since(start); took > 2*time.Second {
		t.Errorf("Compare took %s", took)
	}
	want := []string{"schema_changed breaking /actions/act/input x"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
	if same := compare(t, members("string"), members("string")); len(same.Findings) != 0 {
		t.Errorf("an unchanged schema: findings = %q, want none", summary(same))
	}
}

// layers are six shared schemas, L0 to L6, with no recursion, that still
// reach 10^6 paths: each layer has ten properties of the next.
func layers(leaf string) string {
	const levels = 6
	var b strings.Builder
	for l := range levels {
		props := make([]string, 10)
		for i := range props {
			props[i] = fmt.Sprintf(`"p%d": {"$ref": "#/schemas/L%d"}`, i, l+1)
		}
		fmt.Fprintf(&b, `"L%d": {"type": "object", "properties": {%s}}, `, l, strings.Join(props, ", "))
	}
	fmt.Fprintf(&b, `"L%d": {"type": %q}`, levels, leaf)
	return b.String()
}

// layered is an action whose input is L0 of layers.
func layered(leaf string) string {
	return fmt.Sprintf(`"actions": {"act": {"input": {"$ref": "#/schemas/L0"}, "output": {"type": "object"}}},
		"schemas": {%s}`, layers(leaf))
}

// TestTooLargeToCompare: past a budget of nodes, the checker stops and
// reports one breaking schema_changed at the root, by §4's caution.
func TestTooLargeToCompare(t *testing.T) {
	t.Parallel()

	start := time.Now()
	r := compare(t, layered("string"), layered("integer"))
	// About 0.1 s; the bound only catches a walk that no budget stops, as
	// -race and a busy machine make it several times slower.
	if took := time.Since(start); took > 20*time.Second {
		t.Errorf("Compare took %s", took)
	}
	want := []string{"schema_changed breaking /actions/act/input"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Fatalf("findings (-want +got):\n%s", diff)
	}
	if r.Findings[0].Reason != "too large to compare node by node" {
		t.Errorf("reason = %q", r.Findings[0].Reason)
	}

	if same := compare(t, layered("string"), layered("string")); len(same.Findings) != 0 {
		t.Errorf("an unchanged schema: findings = %q, want none", summary(same))
	}
}

// TestManyPlacesShareASchema: the budget is each input's, output's and
// payload's, so sixty outputs that share a schema of hundreds of nodes keep
// their fine-grained findings (ADR-0020 §3.5).
func TestManyPlacesShareASchema(t *testing.T) {
	t.Parallel()

	members := func(extra string) string {
		fields := make([]string, 150)
		for i := range fields {
			fields[i] = fmt.Sprintf(`"f%d": {"type": "object", "properties": {"a": {"type": "string"}, "b": {"type": "number"}}}`, i)
		}
		actions := make([]string, 60)
		for i := range actions {
			actions[i] = fmt.Sprintf(`"act%02d": {"input": {"type": "object"}, "output": {"$ref": "#/schemas/Big"}}`, i)
		}
		return fmt.Sprintf(`"actions": {%s}, "schemas": {"Big": {"type": "object", "properties": {%s%s}}}`,
			strings.Join(actions, ", "), strings.Join(fields, ", "), extra)
	}
	r := compare(t, members(""), members(`, "z": {"type": "string"}`))
	if r.Breaking() {
		t.Error("Breaking() = true, want false")
	}
	if len(r.Findings) != 60 {
		t.Fatalf("got %d findings, want 60", len(r.Findings))
	}
	for _, f := range r.Findings {
		if f.Code != compat.CodeFieldAdded || f.Effect != compat.Safe || !slices.Equal(f.Path, []string{"z"}) {
			t.Errorf("finding %s %s %s %v, want a safe field_added at z", f.Code, f.Effect, f.At, f.Path)
		}
	}
}

// TestManyLargeChanges: each walk past its own budget is coarse, and the
// total stays bounded however many there are.
func TestManyLargeChanges(t *testing.T) {
	t.Parallel()

	many := func(leaf string) string {
		return fmt.Sprintf(`"events": {%s}, "schemas": {%s}`, eventsOf(12), layers(leaf))
	}
	start := time.Now()
	r := compare(t, many("string"), many("integer"))
	// About 0.3 s; see TestTooLargeToCompare for the bound.
	if took := time.Since(start); took > 20*time.Second {
		t.Errorf("Compare took %s", took)
	}
	if len(r.Findings) != 12 {
		t.Fatalf("got %d findings, want one per event", len(r.Findings))
	}
	for _, f := range r.Findings {
		if f.Code != compat.CodeSchemaChanged || len(f.Path) != 0 {
			t.Errorf("finding %s at %s %v, want a schema_changed at the root", f.Code, f.At, f.Path)
		}
	}
}

// eventsOf is n events whose payload is the layered schema L0.
func eventsOf(n int) string {
	events := make([]string, n)
	for i := range events {
		events[i] = fmt.Sprintf(`"e.n%02d": {"payload": {"$ref": "#/schemas/L0"}}`, i)
	}
	return strings.Join(events, ", ")
}

// TestDeeperThan8 compares what lies below a depth of 8 as canonical JSON.
func TestDeeperThan8(t *testing.T) {
	t.Parallel()

	nest := func(leaf string) string {
		s := leaf
		for range 10 {
			s = fmt.Sprintf(`{"type": "object", "properties": {"a": %s}}`, s)
		}
		return inOut("input", s)
	}
	r := compare(t, nest(`{"type": "string"}`), nest(`{"type": "integer"}`))
	want := []string{"schema_changed breaking /actions/act/input " + strings.Repeat("a.", 8) + "a"}
	if diff := cmp.Diff(want, summary(r)); diff != "" {
		t.Errorf("findings (-want +got):\n%s", diff)
	}
	if r.Findings[0].Reason != "changed below a depth of 8" {
		t.Errorf("reason = %q", r.Findings[0].Reason)
	}

	same := compare(t, nest(`{"type": "string", "description": "a"}`), nest(`{"type": "string", "description": "a"}`))
	if len(same.Findings) != 0 {
		t.Errorf("an unchanged deep schema: findings = %q, want none", summary(same))
	}
}

func TestDifferentApps(t *testing.T) {
	t.Parallel()

	members := inOut("input", `{"type": "object"}`)
	_, err := compat.Compare(manifest(t, "invoicer", "1.0.0", members), manifest(t, "shop", "1.0.0", members), nil)
	if !errors.Is(err, compat.ErrDifferentApps) {
		t.Errorf("Compare = %v, want ErrDifferentApps", err)
	}
}

// TestSameReportTwice: Compare is pure, so two runs give equal reports.
func TestSameReportTwice(t *testing.T) {
	t.Parallel()

	before, err := validate.Manifest(fixture(t, "manifests/valid/invoicer.json"))
	if err != nil {
		t.Fatal(err)
	}
	after := manifest(t, "invoicer", "2.0.0", `"actions": {"other": {"input": {"type": "object", "properties": {
		"b": {"type": "string"}, "a": {"type": "integer"}}, "required": ["b", "a"]}, "output": {"type": "object"}}}`)
	rules := []compat.Rule{
		{ID: "b", Call: compat.Ref{App: "invoicer", Name: "create_invoice"}, Map: compile(t, map[string]string{"amount": "$.total"})},
		{ID: "a", On: compat.Ref{App: "invoicer", Name: "invoice.paid"}, Map: compile(t, map[string]string{"x": "$string($)"})},
	}
	first, err := compat.Compare(before, after, rules)
	if err != nil {
		t.Fatal(err)
	}
	for range 10 {
		again, err := compat.Compare(before, after, rules)
		if err != nil {
			t.Fatal(err)
		}
		if diff := cmp.Diff(first, again); diff != "" {
			t.Fatalf("a second run differs (-first +again):\n%s", diff)
		}
	}
	if len(first.Findings) < 3 {
		t.Errorf("findings = %q, want several", summary(first))
	}
}

func TestReport(t *testing.T) {
	t.Parallel()

	r := compat.Report{Findings: []compat.Finding{
		{Code: compat.CodeFieldAdded, Effect: compat.Safe, Rules: []compat.Use{{Rule: "c"}}},
		{Code: compat.CodeFieldRemoved, Effect: compat.Breaking},
		{Code: compat.CodeTypeChanged, Effect: compat.Breaking, Rules: []compat.Use{{Rule: "b"}, {Rule: "a"}}},
		{Code: compat.CodeRequiredAdded, Effect: compat.Breaking, Rules: []compat.Use{{Rule: "b"}}},
	}}
	if !r.Breaking() {
		t.Error("Breaking() = false, want true")
	}
	if diff := cmp.Diff([]string{"a", "b"}, r.Affected()); diff != "" {
		t.Errorf("Affected() (-want +got):\n%s", diff)
	}
	if !r.Findings[0].Used() || r.Findings[1].Used() {
		t.Error("Used() is wrong")
	}

	safe := compat.Report{Findings: r.Findings[:1]}
	if safe.Breaking() || len(safe.Affected()) != 0 || safe.Affected() == nil {
		t.Errorf("a safe report: Breaking() = %t, Affected() = %#v", safe.Breaking(), safe.Affected())
	}
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func compile(t *testing.T, fields map[string]string) *mapping.Mapping {
	t.Helper()

	m, err := mapping.Compile(fields)
	if err != nil {
		t.Fatal(err)
	}
	return m
}
