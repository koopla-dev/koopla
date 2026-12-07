package validate

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// What a rule's check reads from a manifest's schemas (README §9): which
// fields a schema declares, sample values of it, and the shape of a value it
// accepts. They are Go only until a TypeScript reader of maps needs them
// (ADR-0010 §1).

// maxDepth is how deep Lookup and Samples follow nested schemas and $refs.
// It stops a recursive schema, such as a tree, from recursing forever.
const maxDepth = 8

// Samples' work follows the manifest's size, not the number of paths through
// it (ADR-0010 §5):
//   - maxExpansions is how often one $ref is expanded on a path: once, and
//     once more inside itself, so a map that reads one level into a
//     recursive schema, such as children.name, is still checked.
//   - maxSampleNodes is how many schema objects each sample may read. Shared
//     schemas fan out to millions of paths without any recursion.
const (
	maxExpansions  = 2
	maxSampleNodes = 10_000
)

// Field is what a schema declares at a path.
type Field struct {
	// Typed reports whether the value there has a declared type: "type",
	// "const" or "enum", itself or through $ref, allOf or the first branch of
	// anyOf or oneOf. Samples leave out a value that has none, so a rule
	// can't be type-checked on what reads it.
	Typed bool
	// Required are the members that an object there requires, sorted.
	Required []string
}

// Lookup reports whether the schema at pointer declares path, a list of
// member names from the root of a value. A name is declared by "properties",
// by a matching "patternProperties", or by an "additionalProperties" that is
// a schema object, read through $ref, allOf, anyOf and oneOf. Each step
// passes through arrays implicitly, as JSONata does: in items.sku, sku is a
// member of each item.
//
// Below a value whose schema has no type, nothing can be known, so Lookup
// reports any path there as declared and not typed. It returns false for a
// pointer that names no schema of the manifest.
func (m *CheckedManifest) Lookup(schema string, path []string) (Field, bool) {
	if _, ok := m.schemas[schema]; !ok {
		return Field{}, false
	}
	node, _ := jsonpointer.Resolve(m.resource, schema)
	for depth, name := range path {
		if depth >= maxDepth {
			return Field{}, true
		}
		parts := m.view(node)
		for parts.isArray() {
			if parts.items() == nil {
				return Field{}, true
			}
			parts = m.view(parts.items())
		}
		if !parts.typed() && len(parts.properties()) == 0 {
			return Field{}, true
		}
		next, ok := parts.member(name)
		if !ok {
			return Field{}, false
		}
		node = next
	}
	parts := m.view(node)
	return Field{Typed: parts.typed(), Required: parts.required()}, true
}

// Sample is one value built from a schema, to run a rule's map on.
type Sample struct {
	// Name says how the sample was built: SampleOne, SampleTwo or
	// SampleLeast.
	Name string
	// Value is the sample, as JSON.
	Value []byte
}

// The samples Samples builds (README §9).
const (
	// SampleOne has every declared property, and every array has one item.
	SampleOne = "one"
	// SampleTwo has every declared property, and every array has two items.
	SampleTwo = "two"
	// SampleLeast has only required properties, every array has its
	// minItems or one item, and a value is null wherever its type allows.
	SampleLeast = "least"
)

// Samples builds the one, two and least samples of the schema at pointer, in
// that order. Each value comes from the first of the schema's const, its
// first enum value, its first example and its default whose type fits, and
// otherwise a placeholder: "text", 1 for an integer, 1.5 for a number, true,
// or null. anyOf and oneOf take their first branch. A value whose schema has
// no type is left out, and so is a $ref already expanded twice further up
// the same path. Nesting stops at a depth of 8.
//
// It fails with an error wrapping ErrUnknownSchema for a pointer that names
// no schema of the manifest, and one wrapping ErrSampleTooLarge, with no
// samples, when a sample would read more than 10,000 schema objects.
func (m *CheckedManifest) Samples(schema string) ([]Sample, error) {
	if _, ok := m.schemas[schema]; !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownSchema, schema)
	}
	node, _ := jsonpointer.Resolve(m.resource, schema)
	var out []Sample
	for _, kind := range []sampler{{SampleOne, 1, false}, {SampleTwo, 2, false}, {SampleLeast, 0, true}} {
		s := sampling{sampler: kind, m: m, left: maxSampleNodes, open: map[string]int{}}
		v, _ := s.sample(node, 0)
		if s.over {
			return nil, fmt.Errorf("%w: the %s sample of %s reads over %d schema objects",
				ErrSampleTooLarge, kind.name, schema, maxSampleNodes)
		}
		raw, err := json.Marshal(v)
		if err != nil {
			return nil, fmt.Errorf("validate: encode the %s sample of %s: %w", kind.name, schema, err)
		}
		out = append(out, Sample{Name: kind.name, Value: raw})
	}
	return out, nil
}

// sampler builds one kind of sample.
type sampler struct {
	name string
	// items is how many items each array gets; 0 means its minItems, or 1.
	items int
	// least keeps only required properties and prefers null.
	least bool
}

// sampling builds one sample, within its budget.
type sampling struct {
	sampler
	m *CheckedManifest
	// left is how many schema objects the sample may still read.
	left int
	// over reports that the budget ran out: the sample is incomplete.
	over bool
	// open counts each $ref being expanded on the way down.
	open map[string]int
}

// sample returns a value for node, or false when it has no declared type,
// recurs through a $ref too often, or the budget has run out.
func (s *sampling) sample(node any, depth int) (any, bool) {
	if depth > maxDepth || s.over {
		return nil, false
	}
	parts := s.m.view(node)
	if s.left -= max(len(parts.schemas), 1); s.left < 0 {
		s.over = true
		return nil, false
	}
	if slices.ContainsFunc(parts.refs, func(ref string) bool { return s.open[ref] >= maxExpansions }) {
		return nil, false
	}
	for _, ref := range parts.refs {
		s.open[ref]++
	}
	defer func() {
		for _, ref := range parts.refs {
			s.open[ref]--
		}
	}()
	types := parts.types()
	if v, ok := parts.first("const"); ok {
		return v, true
	}
	if list, ok := parts.first("enum"); ok {
		if values, _ := list.([]any); len(values) > 0 {
			return values[0], true
		}
	}
	if len(types) == 0 {
		return nil, false
	}
	if list, ok := parts.first("examples"); ok {
		values, _ := list.([]any)
		for _, v := range values {
			if fits(v, types) {
				return v, true
			}
		}
	}
	if v, ok := parts.first("default"); ok && fits(v, types) {
		return v, true
	}

	typ := types[0]
	if s.least && slices.Contains(types, "null") {
		typ = "null"
	} else if typ == "null" && len(types) > 1 {
		typ = types[1]
	}
	switch typ {
	case "object":
		required := parts.required()
		obj := map[string]any{}
		for name, sub := range parts.properties() {
			if s.least && !slices.Contains(required, name) {
				continue
			}
			if v, ok := s.sample(sub, depth+1); ok {
				obj[name] = v
			}
		}
		return obj, true
	case "array":
		n := s.items
		if n == 0 {
			n = min(max(parts.minItems(), 0), 10)
			if _, ok := parts.first("minItems"); !ok {
				n = 1
			}
		}
		arr := []any{}
		for _, sub := range parts.prefixItems() {
			if len(arr) == n {
				break
			}
			v, ok := s.sample(sub, depth+1)
			if !ok {
				return arr, true
			}
			arr = append(arr, v)
		}
		// Each item is sampled on its own, so the budget counts every value
		// the sample holds.
		for items := parts.items(); items != nil && len(arr) < n; {
			v, ok := s.sample(items, depth+1)
			if !ok {
				break
			}
			arr = append(arr, v)
		}
		return arr, true
	case "string":
		return "text", true
	case "integer":
		return 1, true
	case "number":
		return 1.5, true
	case "boolean":
		return true, true
	default: // "null"
		return nil, true
	}
}

// fits reports whether a value from a schema's examples or default has one of
// the declared types.
func fits(v any, types []string) bool {
	return slices.ContainsFunc(types, func(t string) bool {
		switch x := v.(type) {
		case nil:
			return t == "null"
		case bool:
			return t == "boolean"
		case string:
			return t == "string"
		case json.Number:
			f, err := x.Float64()
			return t == "number" || (t == "integer" && err == nil && f == math.Trunc(f))
		case float64:
			return t == "number" || (t == "integer" && x == math.Trunc(x))
		case []any:
			return t == "array"
		case map[string]any:
			return t == "object"
		default:
			return false
		}
	})
}

// CheckShape checks a value against the shape of the schema at pointer: the
// schema with only the keywords that decide a value's structure. They are
// type, properties, required, additionalProperties, patternProperties, items,
// prefixItems, $ref, allOf and anyOf, with oneOf read as anyOf. Everything
// that constrains values, such as const, enum, pattern, bounds and formats,
// is dropped (README §9).
//
// It returns nil, an *InvalidError whose problems point into value, an error
// wrapping ErrNotJSON, or one wrapping ErrUnknownSchema.
func (m *CheckedManifest) CheckShape(schema string, value []byte) error {
	if _, ok := m.schemas[schema]; !ok {
		return fmt.Errorf("%w: %q", ErrUnknownSchema, schema)
	}
	sch, err := m.shape(schema)
	if err != nil {
		return err
	}
	doc, err := decode(value)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(sch.Validate(doc), nil))
}

// shape compiles the shape of the schema at pointer the first time it is
// asked for, and keeps it.
func (m *CheckedManifest) shape(schema string) (*jsonschema.Schema, error) {
	m.shapesMu.Lock()
	defer m.shapesMu.Unlock()
	if sch, ok := m.shapes[schema]; ok {
		return sch, nil
	}
	if m.shapeCompiler == nil {
		c := newCompiler()
		c.DefaultDraft(jsonschema.Draft2020)
		if err := c.AddResource(manifestResource, shapeResource(m.resource)); err != nil {
			return nil, fmt.Errorf("validate: add the manifest's shapes: %w", err)
		}
		m.shapeCompiler = c
	}
	sch, err := m.shapeCompiler.Compile(manifestResource + "#" + schema)
	if err != nil {
		return nil, fmt.Errorf("validate: compile the shape of %s: %w", schema, err)
	}
	m.shapes[schema] = sch
	return sch, nil
}

// The keywords a shape keeps, besides type, required and $ref. It keeps
// $defs and definitions too, so that every $ref still resolves.
var (
	shapeSchemaKeywords = []string{"additionalProperties", "items"}
	shapeListKeywords   = []string{"allOf", "anyOf", "prefixItems"}
	shapeMapKeywords    = []string{"$defs", "definitions", "patternProperties", "properties"}
)

// shapeResource returns the manifest resource with every schema in it
// replaced by its shape.
func shapeResource(resource map[string]any) map[string]any {
	out := map[string]any{}
	if schemas, ok := resource["schemas"].(map[string]any); ok {
		shaped := map[string]any{}
		for name, sub := range schemas {
			shaped[name] = shapeOf(sub)
		}
		out["schemas"] = shaped
	}
	for member, keys := range map[string][]string{"actions": {"input", "output"}, "events": {"payload"}} {
		entries, ok := resource[member].(map[string]any)
		if !ok {
			continue
		}
		shaped := map[string]any{}
		for name, entry := range entries {
			fields, _ := entry.(map[string]any)
			e := map[string]any{}
			for _, key := range keys {
				if sub, ok := fields[key]; ok {
					e[key] = shapeOf(sub)
				}
			}
			shaped[name] = e
		}
		out[member] = shaped
	}
	return out
}

// shapeOf returns a copy of a schema with only its shape keywords, in every
// subschema.
func shapeOf(node any) any {
	obj, ok := node.(map[string]any)
	if !ok {
		return node // a boolean schema
	}
	out := map[string]any{}
	for _, kw := range []string{"type", "required", "$ref"} {
		if v, ok := obj[kw]; ok {
			out[kw] = v
		}
	}
	for _, kw := range shapeSchemaKeywords {
		if v, ok := obj[kw]; ok {
			out[kw] = shapeOf(v)
		}
	}
	for _, kw := range shapeListKeywords {
		if list, ok := obj[kw].([]any); ok {
			out[kw] = shapeList(list)
		}
	}
	if oneOf, ok := obj["oneOf"].([]any); ok {
		if _, both := out["anyOf"]; both {
			// Both must hold, so the oneOf becomes a second anyOf under allOf.
			out["allOf"] = append(anyList(out["allOf"]), map[string]any{"anyOf": shapeList(oneOf)})
		} else {
			out["anyOf"] = shapeList(oneOf)
		}
	}
	for _, kw := range shapeMapKeywords {
		if members, ok := obj[kw].(map[string]any); ok {
			shaped := map[string]any{}
			for name, sub := range members {
				shaped[name] = shapeOf(sub)
			}
			out[kw] = shaped
		}
	}
	return out
}

func shapeList(list []any) []any {
	out := make([]any, len(list))
	for i, sub := range list {
		out[i] = shapeOf(sub)
	}
	return out
}

func anyList(v any) []any {
	list, _ := v.([]any)
	return list
}

// parts is a schema with what it inherits through $ref, allOf and the first
// branch of anyOf and oneOf: the schema objects that together say what a
// value there is, nearest first.
type parts struct {
	m       *CheckedManifest
	schemas []map[string]any
	// refs are the $refs it followed, each once.
	refs []string
}

// view collects the parts of a schema.
func (m *CheckedManifest) view(node any) parts {
	p := parts{m: m}
	p.add(node, 0)
	return p
}

func (p *parts) add(node any, depth int) {
	obj, ok := node.(map[string]any)
	if !ok || depth > maxDepth {
		return
	}
	p.schemas = append(p.schemas, obj)
	// A $ref read already adds nothing new, and reading it again could fan
	// out: an allOf of a hundred $refs to itself is 10^8 reads at depth 8.
	if ref, ok := obj["$ref"].(string); ok && !slices.Contains(p.refs, ref) {
		p.refs = append(p.refs, ref)
		if target, ok := resolveRef(p.m.resource, ref); ok {
			p.add(target, depth+1)
		}
	}
	for _, sub := range anyList(obj["allOf"]) {
		p.add(sub, depth+1)
	}
	for _, kw := range []string{"anyOf", "oneOf"} {
		if list := anyList(obj[kw]); len(list) > 0 {
			p.add(list[0], depth+1)
		}
	}
}

// first returns the nearest value of a keyword.
func (p parts) first(kw string) (any, bool) {
	for _, s := range p.schemas {
		if v, ok := s[kw]; ok {
			return v, true
		}
	}
	return nil, false
}

// types returns the nearest "type", as a list.
func (p parts) types() []string {
	v, ok := p.first("type")
	if !ok {
		return nil
	}
	switch t := v.(type) {
	case string:
		return []string{t}
	case []any:
		out := make([]string, 0, len(t))
		for _, x := range t {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func (p parts) typed() bool {
	_, hasConst := p.first("const")
	_, hasEnum := p.first("enum")
	return len(p.types()) > 0 || hasConst || hasEnum
}

func (p parts) isArray() bool {
	types := p.types()
	return len(types) > 0 && !slices.Contains(types, "object") && slices.Contains(types, "array")
}

// properties merges the "properties" of every part, the nearest first.
func (p parts) properties() map[string]any {
	out := map[string]any{}
	for _, s := range p.schemas {
		props, _ := s["properties"].(map[string]any)
		for name, sub := range props {
			if _, ok := out[name]; !ok {
				out[name] = sub
			}
		}
	}
	return out
}

// member returns the schema a member name is declared by.
func (p parts) member(name string) (any, bool) {
	if sub, ok := p.properties()[name]; ok {
		return sub, true
	}
	for _, s := range p.schemas {
		patterns, _ := s["patternProperties"].(map[string]any)
		for pattern, sub := range patterns {
			if re, err := compilePattern(pattern); err == nil && re.MatchString(name) {
				return sub, true
			}
		}
	}
	for _, s := range p.schemas {
		if sub, ok := s["additionalProperties"].(map[string]any); ok {
			return sub, true
		}
	}
	return nil, false
}

// required merges the "required" of every part, sorted.
func (p parts) required() []string {
	var out []string
	for _, s := range p.schemas {
		for _, v := range anyList(s["required"]) {
			if name, ok := v.(string); ok && !slices.Contains(out, name) {
				out = append(out, name)
			}
		}
	}
	slices.Sort(out)
	return out
}

func (p parts) items() any {
	v, _ := p.first("items")
	if _, isSchema := v.(map[string]any); isSchema {
		return v
	}
	return nil
}

func (p parts) prefixItems() []any {
	v, _ := p.first("prefixItems")
	return anyList(v)
}

func (p parts) minItems() int {
	v, _ := p.first("minItems")
	switch n := v.(type) {
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	case float64:
		return int(n)
	default:
		return 0
	}
}
