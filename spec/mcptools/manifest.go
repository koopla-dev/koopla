package mcptools

import (
	"fmt"
	"maps"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// specVersion is the manifest's koopla member.
const specVersion = "0.1"

// Manifest is the manifest a hub publishes for an MCP app with this
// translation (README §7, ADR-0025 §3.5): its actions, its schemas when it
// has any, and an mcp transport with url, or none for a stdio server when
// url is "". It has no events and no group. The JSON is compact, with
// members sorted by name, so the same arguments give the same bytes. It
// returns an error wrapping a *validate.InvalidError when app, version or
// url break the spec.
func (t Translation) Manifest(app, version, url string) ([]byte, error) {
	actions := map[string]any{}
	for name, a := range t.Actions {
		actions[name] = a
	}
	schemas := map[string]any{}
	for name, s := range t.Schemas {
		schemas[name] = s
	}
	doc := mustMarshal(manifestHead(app, version, url, actions, schemas))
	if _, err := validate.Manifest(doc); err != nil {
		return nil, fmt.Errorf("mcptools: the manifest of %s@%s: %w", app, version, err)
	}
	return doc, nil
}

// manifestHead is a manifest of an mcp app with actions and schemas, the
// latter left out when empty.
func manifestHead(app, version, url string, actions, schemas map[string]any) map[string]any {
	transport := map[string]any{"kind": "mcp"}
	if url != "" {
		transport["url"] = url
	}
	doc := map[string]any{
		"koopla":    specVersion,
		"app":       app,
		"version":   version,
		"transport": transport,
		"actions":   actions,
	}
	if len(schemas) > 0 {
		doc["schemas"] = maps.Clone(schemas)
	}
	return doc
}

// dropPattern deletes the pattern keyword at a JSON Pointer in doc.
func dropPattern(doc map[string]any, at string) {
	tokens, _ := jsonpointer.Tokens(at)
	parent, _ := jsonpointer.Resolve(doc, jsonpointer.New(tokens[:len(tokens)-1]...))
	if schema, ok := parent.(map[string]any); ok {
		delete(schema, tokens[len(tokens)-1])
	}
}
