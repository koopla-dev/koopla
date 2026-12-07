package compat

import (
	"encoding/json"
	"maps"
	"math/big"
	"net/url"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// node is one schema node flattened (ADR-0020 §3.3): the node, what its
// $ref points to and its allOf branches, recursively, as one set of
// constraints.
type node struct {
	types types
	// values are the canonical JSON of the values allowed, sorted, or nil
	// for any value.
	values []string
	// properties are each declared property's schemas, from every part,
	// flattened together when compared.
	properties map[string][]any
	required   map[string]bool
	// items are the schemas of a schema-valued items, from every part.
	items  []any
	bounds bounds
	// whole holds each keyword compared whole: the canonical JSON of its
	// value in each part, sorted.
	whole map[string][]string
}

// wholeKeywords are compared as canonical JSON, without looking inside.
var wholeKeywords = []string{
	"anyOf", "oneOf", "not", "if", "then", "else", "dependentRequired", "dependentSchemas", "prefixItems",
	"contains", "minContains", "maxContains", "patternProperties", "additionalProperties", "propertyNames",
	"unevaluatedProperties", "unevaluatedItems",
}

// isWhole holds the wholeKeywords.
var isWhole = func() map[string]bool {
	out := map[string]bool{}
	for _, k := range wholeKeywords {
		out[k] = true
	}
	return out
}()

// flattener flattens the schemas of one manifest.
type flattener struct {
	doc   any // the decoded manifest, which $refs point into
	meter *meter
}

// flatten flattens schemas together, as if they were the branches of one
// allOf.
func (fl flattener) flatten(schemas []any) node {
	n := node{
		types:      anyType,
		properties: map[string][]any{},
		required:   map[string]bool{},
		whole:      map[string][]string{},
	}
	for _, s := range schemas {
		fl.add(&n, s, map[string]bool{})
	}
	for k := range n.whole {
		slices.Sort(n.whole[k])
	}
	return n
}

// add adds one part, its $ref target and its allOf branches to n. seen
// holds the $refs followed to reach it, so a cycle of $refs stops.
func (fl flattener) add(n *node, schema any, seen map[string]bool) {
	switch s := schema.(type) {
	case bool:
		if !s {
			n.types = 0
		}
		return
	case map[string]any:
		fl.addObject(n, s)
		if ref, ok := s["$ref"].(string); ok && !seen[ref] {
			seen[ref] = true
			if target, ok := fl.resolve(ref); ok {
				fl.add(n, target, seen)
			}
		}
		if branches, ok := s["allOf"].([]any); ok {
			for _, b := range branches {
				fl.add(n, b, seen)
			}
		}
	}
}

// addObject adds the keywords of one schema object, without following
// $ref or allOf.
func (fl flattener) addObject(n *node, s map[string]any) {
	values, hasValues := partValues(s)
	switch t := s["type"].(type) {
	case string:
		n.types &= typeOf(t)
	case []any:
		var ts types
		for _, name := range t {
			if name, ok := name.(string); ok {
				ts |= typeOf(name)
			}
		}
		n.types &= ts
	default:
		if hasValues {
			n.types &= typesOfValues(values)
		}
	}
	if hasValues {
		canon := make([]string, len(values))
		for i, v := range values {
			canon[i] = canonical(v)
		}
		slices.Sort(canon)
		canon = slices.Compact(canon)
		if n.values == nil {
			n.values = canon
		} else {
			n.values = intersect(n.values, canon)
		}
	}

	if props, ok := s["properties"].(map[string]any); ok {
		for name, p := range props {
			n.properties[name] = append(n.properties[name], p)
		}
	}
	if req, ok := s["required"].([]any); ok {
		for _, name := range req {
			if name, ok := name.(string); ok {
				n.required[name] = true
			}
		}
	}
	switch items := s["items"].(type) {
	case map[string]any, bool:
		n.items = append(n.items, items)
	}
	n.bounds.add(s)

	for k, v := range s {
		if !isWhole[k] || (k == "additionalProperties" && (v == true || v == false)) {
			// false is a bound, and true allows what no keyword does.
			continue
		}
		n.whole[k] = append(n.whole[k], canonical(fl.inline(v, map[string]bool{})))
	}
}

// partValues returns the values one part allows by its const and enum, and
// whether it constrains them.
func partValues(s map[string]any) ([]any, bool) {
	c, hasConst := s["const"]
	enum, hasEnum := s["enum"].([]any)
	switch {
	case hasConst && hasEnum:
		var out []any
		for _, v := range enum {
			if canonical(v) == canonical(c) {
				out = append(out, v)
			}
		}
		return out, true
	case hasConst:
		return []any{c}, true
	case hasEnum:
		return enum, true
	}
	return nil, false
}

// resolve returns the schema a manifest $ref such as "#/schemas/Invoice"
// names.
func (fl flattener) resolve(ref string) (any, bool) {
	fragment, ok := strings.CutPrefix(ref, "#")
	if !ok {
		return nil, false
	}
	ptr, err := url.PathUnescape(fragment)
	if err != nil {
		return nil, false
	}
	return jsonpointer.Resolve(fl.doc, ptr)
}

// inline replaces each $ref in v with what it names, so a keyword compared
// whole sees a change in a schema it references. A $ref already being
// replaced further up, in open, stays as it is: it marks the recursion.
// Each object and array is a node of the meter's budget.
func (fl flattener) inline(v any, open map[string]bool) any {
	switch v := v.(type) {
	case map[string]any:
		if !fl.meter.spend() {
			return v
		}
		out := make(map[string]any, len(v))
		for k, x := range v {
			out[k] = fl.inline(x, open)
		}
		if ref, ok := v["$ref"].(string); ok && !open[ref] {
			if target, ok := fl.resolve(ref); ok {
				open[ref] = true
				out["$ref"] = fl.inline(target, open)
				delete(open, ref)
			}
		}
		return out
	case []any:
		if !fl.meter.spend() {
			return v
		}
		out := make([]any, len(v))
		for i, x := range v {
			out[i] = fl.inline(x, open)
		}
		return out
	default:
		return v
	}
}

// canonical encodes a JSON value with sorted members and numbers written one
// way, so equal values encode equally: 1, 1.0 and 1e0 are one number.
func canonical(v any) string {
	var b strings.Builder
	writeCanonical(&b, v)
	return b.String()
}

func writeCanonical(b *strings.Builder, v any) {
	switch v := v.(type) {
	case map[string]any:
		b.WriteByte('{')
		for i, k := range slices.Sorted(maps.Keys(v)) {
			if i > 0 {
				b.WriteByte(',')
			}
			writeString(b, k)
			b.WriteByte(':')
			writeCanonical(b, v[k])
		}
		b.WriteByte('}')
	case []any:
		b.WriteByte('[')
		for i, x := range v {
			if i > 0 {
				b.WriteByte(',')
			}
			writeCanonical(b, x)
		}
		b.WriteByte(']')
	case json.Number:
		if f, ok := number(v); ok {
			b.WriteString(f.Text('g', -1))
		} else {
			b.WriteString(v.String())
		}
	case string:
		writeString(b, v)
	default:
		out, _ := json.Marshal(v) // nil and bool always encode
		b.Write(out)
	}
}

func writeString(b *strings.Builder, s string) {
	out, _ := json.Marshal(s) // a string always encodes
	b.Write(out)
}

// numberPrec is the precision numbers are compared at: far beyond float64,
// so two numbers a schema writes differently compare as written.
const numberPrec = 256

// number parses a JSON number exactly enough to compare.
func number(n json.Number) (*big.Float, bool) {
	f, _, err := big.ParseFloat(n.String(), 10, numberPrec, big.ToNearestEven)
	if err != nil {
		return nil, false
	}
	return f, true
}

// intersect returns the strings in both sorted lists.
func intersect(a, b []string) []string {
	out := []string{}
	for _, s := range a {
		if _, ok := slices.BinarySearch(b, s); ok {
			out = append(out, s)
		}
	}
	return out
}
