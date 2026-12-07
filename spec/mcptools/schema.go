package mcptools

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// defKeywords hold a schema's shared definitions: 2020-12's and draft-07's.
var defKeywords = []string{"$defs", "definitions"}

// normaliser rewrites one tool's input and output schemas for a manifest
// (README §7, ADR-0025 §3.2): it drops $schema at the root, moves the root's
// definitions into schemas as <action>_<name>, moves a root a $ref names
// to <action>_input or <action>_output, copies any other subschema a $ref
// names to <action>_<its pointer's segments>, and points every local $ref
// at its schema. It leaves what the spec refuses, such as a remote $ref or
// $id, for the checker to report.
type normaliser struct {
	action string
	// schemas are the schemas the tool adds, by name. A name given to
	// schemas that differ is a clash.
	schemas map[string][]any
	// skip is the first reason the tool is not an action.
	skip *Skip
}

func newNormaliser(action string) *normaliser {
	return &normaliser{action: action, schemas: map[string][]any{}}
}

func (n *normaliser) fail(code Code, format string, args ...any) {
	if n.skip == nil {
		n.skip = &Skip{Code: code, Message: fmt.Sprintf(format, args...)}
	}
}

// side is one of a tool's schemas on its way into the manifest.
type side struct {
	*normaliser
	// name is the tool's member: "inputSchema" or "outputSchema".
	name string
	// pristine is the schema as the tool has it. Pointers resolve in it.
	pristine any
	// defs names the schema each root definition moves to, by keyword, then
	// definition name.
	defs map[string]map[string]string
	// root is where the root moves when a $ref names it, or "".
	root string
	// copies names the schema each copied subschema moves to, by pointer.
	copies map[string]string
	// pending are the schemas still to rewrite, with their names.
	pending []named
}

type named struct {
	name   string
	schema any
}

// schema normalises the tool's input or output schema, end being "input"
// or "output", and returns what the action's member holds.
func (n *normaliser) schema(end string, raw json.RawMessage) any {
	s := &side{normaliser: n, name: end + "Schema", defs: map[string]map[string]string{}, copies: map[string]string{}}
	doc, err := decode(raw)
	if err != nil {
		n.fail(CodeSchema, "%s is not JSON: %v", s.name, err)
		return nil
	}
	s.pristine, _ = decode(raw)
	root, ok := doc.(map[string]any)
	if !ok {
		return doc // the checker refuses what isn't an object schema
	}
	delete(root, "$schema")
	s.unsupported(root)

	for _, kw := range defKeywords {
		members, ok := root[kw].(map[string]any)
		if !ok {
			continue
		}
		delete(root, kw)
		s.defs[kw] = map[string]string{}
		for _, name := range slices.Sorted(maps.Keys(members)) {
			s.defs[kw][name] = n.action + "_" + schemaToken(name)
			s.pending = append(s.pending, named{s.defs[kw][name], members[name]})
		}
	}

	var out any = root
	if s.refersToRoot() {
		s.root = n.action + "_" + end
		s.pending = append(s.pending, named{s.root, root})
		out = map[string]any{"$ref": schemaRef(s.root)}
	} else {
		s.rewrite(root)
	}
	for i := 0; i < len(s.pending); i++ { // rewriting may copy more
		p := s.pending[i]
		s.rewrite(p.schema)
		n.schemas[p.name] = append(n.schemas[p.name], p.schema)
	}
	return out
}

// unsupported refuses the keywords whose meaning differs between draft-07
// and 2020-12, wherever they are.
func (s *side) unsupported(root map[string]any) {
	validate.WalkSchema(root, "", func(schema map[string]any, at string) {
		if _, ok := schema["items"].([]any); ok {
			s.fail(CodeKeywordUnsupported, `%s%s has "items" as an array, which JSON Schema 2020-12 reads as one schema`, s.name, at)
		}
		for _, kw := range []string{"additionalItems", "dependencies"} {
			if _, ok := schema[kw]; ok {
				s.fail(CodeKeywordUnsupported, `%s%s has %q, which JSON Schema 2020-12 doesn't read`, s.name, at, kw)
			}
		}
	})
}

// refersToRoot reports whether a $ref anywhere in the schema names its
// root.
func (s *side) refersToRoot() bool {
	found := false
	validate.WalkSchema(s.pristine, "", func(schema map[string]any, _ string) {
		if ref, ok := schema["$ref"].(string); ok {
			ptr, local := localPointer(ref)
			found = found || (local && ptr == "")
		}
	})
	return found
}

// rewrite points every local $ref in schema at its schema in the manifest.
func (s *side) rewrite(schema any) {
	validate.WalkSchema(schema, "", func(schema map[string]any, _ string) {
		if ref, ok := schema["$ref"].(string); ok {
			schema["$ref"] = s.target(ref)
		}
	})
}

// target is what a $ref becomes in the manifest. A $ref that is not local
// stays as it is.
func (s *side) target(ref string) string {
	ptr, ok := localPointer(ref)
	if !ok {
		return ref
	}
	if ptr == "" {
		return schemaRef(s.root)
	}
	tokens, _ := jsonpointer.Tokens(ptr)
	if len(tokens) >= 2 {
		if name, ok := s.defs[tokens[0]][tokens[1]]; ok {
			rest := jsonpointer.New(tokens[2:]...)
			return schemaRef(name) + strings.ReplaceAll(rest, "%", "%25")
		}
	}
	if name, ok := s.copies[ptr]; ok {
		return schemaRef(name)
	}
	sub, ok := jsonpointer.Resolve(s.pristine, ptr)
	if !ok {
		s.fail(CodeUnresolvedRef, "%s's $ref %q names nothing in it", s.name, ref)
		return ref
	}
	parts := make([]string, len(tokens))
	for i, tok := range tokens {
		parts[i] = schemaToken(tok)
	}
	name := s.action + "_" + strings.Join(parts, "_")
	s.copies[ptr] = name
	s.pending = append(s.pending, named{name, clone(sub)})
	return schemaRef(name)
}

// done returns the schemas the tool adds, or why it is not an action: a name
// too long, or given to two schemas that differ.
func (n *normaliser) done() (map[string]any, *Skip) {
	out := map[string]any{}
	for _, name := range slices.Sorted(maps.Keys(n.schemas)) {
		all := n.schemas[name]
		switch {
		case len(name) > maxName:
			n.fail(CodeSchemaNameInvalid, "the schema name %s is longer than %d characters", name, maxName)
		case slices.ContainsFunc(all[1:], func(s any) bool { return !bytes.Equal(mustMarshal(s), mustMarshal(all[0])) }):
			n.fail(CodeSchemaNameInvalid, "two different schemas of the tool would both be named %s", name)
		}
		out[name] = all[0]
	}
	if n.skip != nil {
		return nil, n.skip
	}
	return out, nil
}

// localPointer returns the JSON Pointer a $ref names in its own document,
// such as "/$defs/Address" for "#/$defs/Address", or false for a $ref to
// another document or an anchor.
func localPointer(ref string) (string, bool) {
	fragment, ok := strings.CutPrefix(ref, "#")
	if !ok {
		return "", false
	}
	ptr, err := url.PathUnescape(fragment)
	if err != nil || (ptr != "" && !strings.HasPrefix(ptr, "/")) {
		return "", false
	}
	return ptr, true
}

func schemaRef(name string) string { return "#/schemas/" + name }

// decode reads one JSON value, keeping numbers as they are written. Nil is
// null.
func decode(raw json.RawMessage) (any, error) {
	if raw == nil {
		return nil, nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	if dec.More() {
		return nil, errors.New("decode: more than one JSON value")
	}
	return v, nil
}

// clone copies a value decoded from JSON.
func clone(v any) any {
	switch v := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, e := range v {
			out[k] = clone(e)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, e := range v {
			out[i] = clone(e)
		}
		return out
	default:
		return v
	}
}
