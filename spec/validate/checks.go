package validate

import (
	"fmt"
	"slices"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// Keywords whose values are subschemas in JSON Schema 2020-12. Other members
// of a schema, such as the names under properties or the values of const and
// enum, are data, so a "$ref" there is not a reference.
var (
	subschemaKeywords = []string{
		"additionalProperties", "contains", "contentSchema", "else", "if", "items",
		"not", "propertyNames", "then", "unevaluatedItems", "unevaluatedProperties",
	}
	subschemaListKeywords = []string{"allOf", "anyOf", "oneOf", "prefixItems"}
	subschemaMapKeywords  = []string{
		"$defs", "definitions", "dependencies", "dependentSchemas", "patternProperties", "properties",
	}
)

// manifestChecks runs the three checks of README §5 that JSON Schema can't
// express. The manifest has already passed manifest.schema.json.
func manifestChecks(manifest map[string]any) []Problem {
	var problems []Problem

	for _, s := range manifestSchemas(manifest) {
		WalkSchema(s.schema, s.at, func(schema map[string]any, at string) {
			if ref, ok := schema["$ref"].(string); ok {
				if _, ok := resolveRef(manifest, ref); !ok {
					problems = append(problems, Problem{
						Code:    CodeUnresolvedRef,
						At:      at + "/$ref",
						Message: fmt.Sprintf("%q names no schema in the manifest", ref),
					})
				}
			}
			problems = append(problems, patternProblems(schema, at)...)
		})
	}

	actions, _ := manifest["actions"].(map[string]any)
	for _, name := range sortedKeys(actions) {
		input, _ := actions[name].(map[string]any)["input"].(map[string]any)
		if _, ok := input["type"]; ok {
			continue // the schema allows only "object" here
		}
		ref, _ := input["$ref"].(string)
		target, ok := resolveRef(manifest, ref)
		if !ok {
			continue // reported as unresolved_ref above
		}
		if obj, _ := target.(map[string]any); obj["type"] != "object" {
			problems = append(problems, Problem{
				Code:    CodeInputNotObject,
				At:      jsonpointer.New("actions", name, "input"),
				Message: fmt.Sprintf(`the input's $ref %q names a schema without "type": "object"`, ref),
			})
		}
	}

	return problems
}

// patternProblems runs check 3 on one schema: its pattern and the names
// under its patternProperties.
func patternProblems(schema map[string]any, at string) []Problem {
	var problems []Problem
	check := func(pattern, at string) {
		if _, err := translatePattern(pattern); err != nil {
			problems = append(problems, Problem{Code: CodePatternNotPortable, At: at, Message: err.Error()})
		}
	}
	if pattern, ok := schema["pattern"].(string); ok {
		check(pattern, at+"/pattern")
	}
	patterns, _ := schema["patternProperties"].(map[string]any)
	for _, name := range sortedKeys(patterns) {
		check(name, at+jsonpointer.New("patternProperties", name))
	}
	return problems
}

type located struct {
	schema any
	at     string
}

// manifestSchemas lists the schemas of a manifest that passed its JSON
// Schema: every action's input and output, every event's payload and every
// shared schema, in a stable order.
func manifestSchemas(manifest map[string]any) []located {
	var out []located
	actions, _ := manifest["actions"].(map[string]any)
	for _, name := range sortedKeys(actions) {
		action, _ := actions[name].(map[string]any)
		out = append(out,
			located{action["input"], jsonpointer.New("actions", name, "input")},
			located{action["output"], jsonpointer.New("actions", name, "output")},
		)
	}
	events, _ := manifest["events"].(map[string]any)
	for _, name := range sortedKeys(events) {
		event, _ := events[name].(map[string]any)
		out = append(out, located{event["payload"], jsonpointer.New("events", name, "payload")})
	}
	schemas, _ := manifest["schemas"].(map[string]any)
	for _, name := range sortedKeys(schemas) {
		out = append(out, located{schemas[name], jsonpointer.New("schemas", name)})
	}
	return out
}

// WalkSchema calls visit for schema and every subschema in it, depth first,
// each with its JSON Pointer: at, then the keywords that lead to it. It reads
// subschemas where JSON Schema 2020-12 has them, so names under properties
// and values under const or enum are never visited, and it skips boolean
// schemas. visit may change the schema it is given before WalkSchema reads
// its subschemas, such as to rewrite a $ref or drop a keyword.
func WalkSchema(schema any, at string, visit func(schema map[string]any, at string)) {
	obj, ok := schema.(map[string]any)
	if !ok {
		return // a boolean schema has no subschemas
	}
	visit(obj, at)
	for _, kw := range subschemaKeywords {
		if sub, ok := obj[kw]; ok {
			WalkSchema(sub, at+jsonpointer.New(kw), visit)
		}
	}
	for _, kw := range subschemaListKeywords {
		list, _ := obj[kw].([]any)
		for i, sub := range list {
			WalkSchema(sub, at+jsonpointer.New(kw, fmt.Sprint(i)), visit)
		}
	}
	for _, kw := range subschemaMapKeywords {
		members, _ := obj[kw].(map[string]any)
		for _, name := range sortedKeys(members) {
			// dependencies also holds lists of names; WalkSchema skips them.
			WalkSchema(members[name], at+jsonpointer.New(kw, name), visit)
		}
	}
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
