package validate_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec/validate"
)

// withPayload is a valid manifest whose one event has the given payload
// schema, and whose shared schemas are schemas.
func withPayload(t *testing.T, payload, schemas string) *validate.CheckedManifest {
	t.Helper()

	if schemas == "" {
		schemas = "{}"
	}
	m, err := validate.Manifest([]byte(`{
		"koopla": "0.1", "app": "forms", "version": "1.0.0",
		"transport": {"kind": "websocket"},
		"events": {"form.sent": {"payload": ` + payload + `}},
		"schemas": ` + schemas + `
	}`))
	if err != nil {
		t.Fatalf("Manifest: %v", err)
	}
	return m
}

var sent = validate.EventPayload("form.sent")

func TestLookup(t *testing.T) {
	t.Parallel()

	m := withPayload(t, `{
		"type": "object",
		"required": ["order"],
		"properties": {
			"order": {"$ref": "#/schemas/Order"},
			"meta": {},
			"tags": {"type": "object", "additionalProperties": {"type": "string"}},
			"codes": {"type": "object", "patternProperties": {"^x-": {"type": "string"}}}
		},
		"allOf": [{"properties": {"total": {"type": "number"}}}]
	}`, `{
		"Order": {
			"type": "object",
			"required": ["id", "lines"],
			"properties": {
				"id": {"type": "string"},
				"lines": {"type": "array", "items": {"$ref": "#/schemas/Order/$defs/Line"}},
				"status": {"enum": ["open", "paid"]}
			},
			"$defs": {"Line": {"type": "object", "properties": {"sku": {"type": "string"}, "any": true}}}
		}
	}`)

	for name, tc := range map[string]struct {
		path  []string
		want  validate.Field
		found bool
	}{
		"the root":                       {nil, validate.Field{Typed: true, Required: []string{"order"}}, true},
		"through $ref":                   {[]string{"order", "id"}, validate.Field{Typed: true}, true},
		"required through $ref":          {[]string{"order"}, validate.Field{Typed: true, Required: []string{"id", "lines"}}, true},
		"through allOf":                  {[]string{"total"}, validate.Field{Typed: true}, true},
		"into arrays":                    {[]string{"order", "lines", "sku"}, validate.Field{Typed: true}, true},
		"enum counts as a type":          {[]string{"order", "status"}, validate.Field{Typed: true}, true},
		"a value with no type":           {[]string{"order", "lines", "any"}, validate.Field{}, true},
		"below a value with no type":     {[]string{"meta", "anything", "deeper"}, validate.Field{}, true},
		"additionalProperties declares":  {[]string{"tags", "color"}, validate.Field{Typed: true}, true},
		"patternProperties declares":     {[]string{"codes", "x-ref"}, validate.Field{Typed: true}, true},
		"a name no pattern matches":      {[]string{"codes", "ref"}, validate.Field{}, false},
		"a misspelled field":             {[]string{"order", "idd"}, validate.Field{}, false},
		"a member of a string":           {[]string{"order", "id", "length"}, validate.Field{}, false},
		"a misspelled field in an array": {[]string{"order", "lines", "skuu"}, validate.Field{}, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got, ok := m.Lookup(sent, tc.path)
			if ok != tc.found {
				t.Fatalf("Lookup(%v) found = %v, want %v", tc.path, ok, tc.found)
			}
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("Lookup(%v) (-want +got):\n%s", tc.path, diff)
			}
		})
	}

	if _, ok := m.Lookup(validate.EventPayload("form.lost"), nil); ok {
		t.Error("Lookup found a payload the manifest doesn't declare")
	}
}

func samples(t *testing.T, m *validate.CheckedManifest) map[string]any {
	t.Helper()

	list, err := m.Samples(sent)
	if err != nil {
		t.Fatalf("Samples: %v", err)
	}
	out := map[string]any{}
	for _, s := range list {
		var v any
		if err := json.Unmarshal(s.Value, &v); err != nil {
			t.Fatalf("sample %s is not JSON: %v", s.Name, err)
		}
		out[s.Name] = v
	}
	return out
}

func TestSamples(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		payload, schemas string
		want             map[string]any
	}{
		"placeholders for each type": {
			payload: `{"type": "object", "required": ["s", "i", "n", "b", "z"], "properties": {
				"s": {"type": "string"}, "i": {"type": "integer"}, "n": {"type": "number"},
				"b": {"type": "boolean"}, "z": {"type": "null"}}}`,
			want: all(map[string]any{"s": "text", "i": 1.0, "n": 1.5, "b": true, "z": nil}),
		},
		"const, enum, examples and default, in that order": {
			payload: `{"type": "object", "required": ["c", "e", "x", "d", "bad"], "properties": {
				"c": {"type": "string", "const": "C", "enum": ["E"]},
				"e": {"type": "string", "enum": ["E", "F"], "examples": ["X"]},
				"x": {"type": "string", "examples": [3, "X"], "default": "D"},
				"d": {"type": "integer", "default": 7},
				"bad": {"type": "integer", "examples": [1.5], "default": "seven"}}}`,
			want: all(map[string]any{"c": "C", "e": "E", "x": "X", "d": 7.0, "bad": 1.0}),
		},
		"arrays have one, two, and minItems or one item": {
			payload: `{"type": "object", "required": ["a", "m"], "properties": {
				"a": {"type": "array", "items": {"type": "string"}},
				"m": {"type": "array", "minItems": 3, "items": {"type": "integer"}},
				"z": {"type": "array", "minItems": 0, "items": {"type": "integer"}}}}`,
			want: map[string]any{
				"one":   map[string]any{"a": []any{"text"}, "m": []any{1.0}, "z": []any{1.0}},
				"two":   map[string]any{"a": []any{"text", "text"}, "m": []any{1.0, 1.0}, "z": []any{1.0, 1.0}},
				"least": map[string]any{"a": []any{"text"}, "m": []any{1.0, 1.0, 1.0}},
			},
		},
		"least keeps required properties and prefers null": {
			payload: `{"type": "object", "required": ["r", "n"], "properties": {
				"r": {"type": "string"}, "o": {"type": "string"},
				"n": {"type": ["string", "null"]}}}`,
			want: map[string]any{
				"one":   map[string]any{"r": "text", "o": "text", "n": "text"},
				"two":   map[string]any{"r": "text", "o": "text", "n": "text"},
				"least": map[string]any{"r": "text", "n": nil},
			},
		},
		"oneOf and anyOf take their first branch": {
			payload: `{"type": "object", "required": ["o", "a"], "properties": {
				"o": {"oneOf": [{"type": "integer"}, {"type": "string"}]},
				"a": {"anyOf": [{"type": "boolean"}, {"type": "string"}]}}}`,
			want: all(map[string]any{"o": 1.0, "a": true}),
		},
		"a value with no type is left out": {
			payload: `{"type": "object", "required": ["t", "u"], "properties": {"t": {"type": "string"}, "u": {}}}`,
			want:    all(map[string]any{"t": "text"}),
		},
		"through $ref and allOf": {
			payload: `{"allOf": [{"$ref": "#/schemas/Base"}], "required": ["extra"], "properties": {"extra": {"type": "boolean"}}}`,
			schemas: `{"Base": {"type": "object", "required": ["id"], "properties": {"id": {"type": "string"}}}}`,
			want:    all(map[string]any{"id": "text", "extra": true}),
		},
		"nesting stops at depth 8": {
			payload: `{"$ref": "#/schemas/L0"}`,
			schemas: chain(10),
			want:    all(nest(8)),
		},
		"a recursive $ref unrolls once": {
			payload: `{"$ref": "#/schemas/Node"}`,
			schemas: `{"Node": {"type": "object", "required": ["next"], "properties": {"next": {"$ref": "#/schemas/Node"}}}}`,
			want:    all(nest(1)),
		},
		"mutual recursion unrolls each $ref once": {
			payload: `{"$ref": "#/schemas/A"}`,
			schemas: `{
				"A": {"type": "object", "required": ["name", "b"], "properties": {"name": {"type": "string"}, "b": {"$ref": "#/schemas/B"}}},
				"B": {"type": "object", "required": ["id", "a"], "properties": {"id": {"type": "integer"}, "a": {"$ref": "#/schemas/A"}}}
			}`,
			want: all(map[string]any{"name": "text", "b": map[string]any{
				"id": 1.0, "a": map[string]any{"name": "text", "b": map[string]any{"id": 1.0}},
			}}),
		},
		"a recursive array keeps one level of items": {
			payload: `{"$ref": "#/schemas/Category"}`,
			schemas: `{"Category": {"type": "object", "required": ["name", "children"], "properties": {
				"name": {"type": "string"},
				"children": {"type": "array", "items": {"$ref": "#/schemas/Category"}}}}}`,
			want: map[string]any{
				"one":   map[string]any{"name": "text", "children": []any{category}},
				"two":   map[string]any{"name": "text", "children": []any{category, category}},
				"least": map[string]any{"name": "text", "children": []any{category}},
			},
		},
		"a $ref that allOf repeats is read once": {
			payload: `{"$ref": "#/schemas/S"}`,
			schemas: `{"S": {"type": "object", "required": ["x"], "properties": {"x": {"type": "string"}}, "allOf": ` +
				repeat(`{"$ref": "#/schemas/S"}`, 100) + `}}`,
			want: all(map[string]any{"x": "text"}),
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got := samples(t, withPayload(t, tc.payload, tc.schemas))
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("Samples (-want +got):\n%s", diff)
			}
		})
	}
}

// all is the same object as every sample.
func all(v map[string]any) map[string]any {
	return map[string]any{"one": v, "two": v, "least": v}
}

// nest is an object with next nested n levels deep.
func nest(n int) map[string]any {
	if n == 0 {
		return map[string]any{}
	}
	return map[string]any{"next": nest(n - 1)}
}

// category is a Category whose children are left out where they recur a
// second time: an empty array.
var category = map[string]any{"name": "text", "children": []any{}}

// chain is n shared schemas, L0 to L(n-1), each requiring next, the one
// after it, and the last an empty object: nesting with no recursion.
func chain(n int) string {
	links := make([]string, n)
	for i := range n {
		next := fmt.Sprintf(`{"$ref": "#/schemas/L%d"}`, i+1)
		if i == n-1 {
			next = `{"type": "object"}`
		}
		links[i] = fmt.Sprintf(`"L%d": {"type": "object", "required": ["next"], "properties": {"next": %s}}`, i, next)
	}
	return "{" + strings.Join(links, ", ") + "}"
}

// repeat is a JSON array of n copies of item.
func repeat(item string, n int) string {
	return "[" + strings.TrimSuffix(strings.Repeat(item+",", n), ",") + "]"
}

// fanOut is a schema named name with n properties, p0 to p(n-1), each
// holding of.
func fanOut(name string, n int, of string) string {
	props := make([]string, n)
	for i := range n {
		props[i] = fmt.Sprintf(`"p%d": %s`, i, of)
	}
	return fmt.Sprintf(`%q: {"type": "object", "properties": {%s}}`, name, strings.Join(props, ", "))
}

// quickly fails the test unless f returns within a second. Each case
// would otherwise run for hours: they fan out to at least 10^8 paths.
func quickly(t *testing.T, f func()) {
	t.Helper()

	done := make(chan struct{})
	go func() {
		defer close(done)
		f()
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("still running after a second")
	}
}

func TestSamplesTreeFanOut(t *testing.T) {
	t.Parallel()

	m := withPayload(t, `{"$ref": "#/schemas/Tree"}`, "{"+fanOut("Tree", 10, `{"$ref": "#/schemas/Tree"}`)+"}")
	var got map[string]any
	quickly(t, func() { got = samples(t, m) })

	leaves := map[string]any{}
	for i := range 10 {
		leaves[fmt.Sprintf("p%d", i)] = map[string]any{}
	}
	want := map[string]any{"one": leaves, "two": leaves, "least": map[string]any{}}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Samples (-want +got):\n%s", diff)
	}
}

func TestSamplesTooLarge(t *testing.T) {
	t.Parallel()

	var shared []string
	for i := range 8 {
		shared = append(shared, fanOut(fmt.Sprintf("S%d", i), 10, fmt.Sprintf(`{"$ref": "#/schemas/S%d"}`, i+1)))
	}
	shared = append(shared, `"S8": {"type": "string"}`)
	arrays := `{"type": "integer"}`
	for range 8 {
		arrays = `{"type": "array", "minItems": 10, "items": ` + arrays + `}`
	}

	for name, tc := range map[string]struct{ payload, schemas string }{
		"shared schemas that fan out": {`{"$ref": "#/schemas/S0"}`, "{" + strings.Join(shared, ", ") + "}"},
		"arrays of ten in arrays":     {arrays, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			m := withPayload(t, tc.payload, tc.schemas)
			var (
				got []validate.Sample
				err error
			)
			quickly(t, func() { got, err = m.Samples(sent) })
			if !errors.Is(err, validate.ErrSampleTooLarge) {
				t.Errorf("got %v, want ErrSampleTooLarge", err)
			}
			if got != nil {
				t.Errorf("got %d samples with the error, want none", len(got))
			}
		})
	}
}

func TestLookupRepeatedRef(t *testing.T) {
	t.Parallel()

	m := withPayload(t, `{"$ref": "#/schemas/S"}`, `{"S": {"type": "object", "properties": {"x": {"type": "string"}}, "allOf": `+
		repeat(`{"$ref": "#/schemas/S"}`, 100)+`}}`)
	var (
		got validate.Field
		ok  bool
	)
	quickly(t, func() { got, ok = m.Lookup(sent, []string{"x"}) })
	if !ok || !got.Typed {
		t.Errorf("Lookup(x) = %v, %v; want typed and found", got, ok)
	}
}

func TestSamplesUnknownSchema(t *testing.T) {
	t.Parallel()

	_, err := withPayload(t, `true`, "").Samples(validate.EventPayload("form.lost"))
	if !errors.Is(err, validate.ErrUnknownSchema) {
		t.Errorf("got %v, want ErrUnknownSchema", err)
	}
}

func TestCheckShape(t *testing.T) {
	t.Parallel()

	m := withPayload(t, `{
		"type": "object",
		"required": ["id", "lines"],
		"additionalProperties": false,
		"properties": {
			"id": {"type": "string", "pattern": "^ord_", "minLength": 9, "format": "uuid"},
			"status": {"enum": ["open"], "const": "open"},
			"amount": {"type": "number", "minimum": 10, "multipleOf": 5},
			"lines": {"type": "array", "minItems": 3, "uniqueItems": true, "contains": {"const": 1},
				"items": {"$ref": "#/schemas/Line"}},
			"pair": {"type": "array", "prefixItems": [{"type": "string"}, {"type": "integer"}]},
			"either": {"oneOf": [{"type": "string"}, {"type": "integer"}]},
			"meta": {"type": "object", "not": {"required": ["x"]}, "patternProperties": {"^n_": {"type": "number"}},
				"if": {"required": ["a"]}, "then": {"required": ["b"]}, "dependentRequired": {"a": ["c"]}}
		}
	}`, `{"Line": {"type": "object", "required": ["sku"], "properties": {"sku": {"type": "string", "maxLength": 1}}}}`)

	for name, tc := range map[string]struct {
		value string
		at    []string // the problems' locations; none means valid
	}{
		"value constraints are dropped": {
			value: `{"id": "x", "status": "closed", "amount": 3, "lines": [{"sku": "long"}, {"sku": "long"}],
				"meta": {"x": 1, "a": 1}}`,
		},
		"type":                 {value: `{"id": 1, "lines": []}`, at: []string{"/id"}},
		"required":             {value: `{"id": "x"}`, at: []string{""}},
		"additionalProperties": {value: `{"id": "x", "lines": [], "extra": 1}`, at: []string{"/extra"}},
		"items through $ref":   {value: `{"id": "x", "lines": [{}]}`, at: []string{"/lines/0"}},
		"prefixItems":          {value: `{"id": "x", "lines": [], "pair": ["a", "b"]}`, at: []string{"/pair/1"}},
		"oneOf as anyOf":       {value: `{"id": "x", "lines": [], "either": true}`, at: []string{"/either", "/either"}},
		"patternProperties":    {value: `{"id": "x", "lines": [], "meta": {"n_1": "one"}}`, at: []string{"/meta/n_1"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			err := m.CheckShape(sent, []byte(tc.value))
			if len(tc.at) == 0 {
				if err != nil {
					t.Fatalf("CheckShape: %v", err)
				}
				return
			}
			var got []string
			for _, p := range problems(t, err) {
				got = append(got, p.At)
			}
			if diff := cmp.Diff(tc.at, got); diff != "" {
				t.Errorf("problems at (-want +got):\n%s", diff)
			}
		})
	}

	if err := m.CheckShape(validate.EventPayload("form.lost"), []byte(`{}`)); !errors.Is(err, validate.ErrUnknownSchema) {
		t.Errorf("an unknown schema: got %v, want ErrUnknownSchema", err)
	}
	if err := m.CheckShape(sent, []byte(`{`)); !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrNotJSON", err)
	}
}
