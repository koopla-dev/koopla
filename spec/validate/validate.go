// Package validate checks Koopla documents against the spec: manifests,
// calls, event messages, rules, values against a manifest's own schemas
// (ADR-0004 §4), and the bodies of the hub's API (ADR-0008 §5).
//
// It is the only Go code that uses the JSON Schema validator. Every problem
// it reports has a code and a JSON Pointer, normalised by the rules of
// ADR-0004 §1 so that Go and TypeScript report the same locations.
package validate

import (
	"bytes"
	"fmt"
	"slices"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

const (
	manifestSchemaID = "https://koopla.dev/spec/0.1/manifest.schema.json"
	callSchemaID     = "https://koopla.dev/spec/0.1/call.schema.json"
	eventSchemaID    = "https://koopla.dev/spec/0.1/event.schema.json"
	ruleSchemaID     = "https://koopla.dev/spec/0.1/rule.schema.json"
	hubAPISchemaID   = "https://koopla.dev/spec/0.1/hub-api.schema.json"
	// manifestResource is the URL a manifest's schemas are compiled under, so
	// "#/schemas/Invoice" resolves against the manifest (ADR-0003 §3).
	manifestResource = "koopla:manifest"
)

// specSchemas compiles the embedded spec schemas once. They are fixed at
// build time, so a failure is a bug in spec/, not in the caller's input.
var specSchemas = sync.OnceValue(func() compiledSpec {
	c := newCompiler()
	for id, raw := range map[string][]byte{
		manifestSchemaID: spec.ManifestSchema,
		callSchemaID:     spec.CallSchema,
		eventSchemaID:    spec.EventSchema,
		ruleSchemaID:     spec.RuleSchema,
	} {
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
		if err != nil {
			panic(fmt.Sprintf("validate: embedded %s: %v", id, err))
		}
		if err := c.AddResource(id, doc); err != nil {
			panic(fmt.Sprintf("validate: embedded %s: %v", id, err))
		}
	}
	return compiledSpec{
		manifest: c.MustCompile(manifestSchemaID),
		call:     c.MustCompile(callSchemaID),
		event:    c.MustCompile(eventSchemaID),
		rule:     c.MustCompile(ruleSchemaID),
	}
})

type compiledSpec struct{ manifest, call, event, rule *jsonschema.Schema }

// hubAPISchemas compiles every body that hub-api.schema.json defines, by its
// name in $defs. Like specSchemas, a failure is a bug in spec/.
var hubAPISchemas = sync.OnceValue(func() map[string]*jsonschema.Schema {
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(spec.HubAPISchema))
	if err != nil {
		panic(fmt.Sprintf("validate: embedded %s: %v", hubAPISchemaID, err))
	}
	c := newCompiler()
	if err := c.AddResource(hubAPISchemaID, doc); err != nil {
		panic(fmt.Sprintf("validate: embedded %s: %v", hubAPISchemaID, err))
	}
	root, _ := doc.(map[string]any)
	defs, _ := root["$defs"].(map[string]any)
	out := make(map[string]*jsonschema.Schema, len(defs))
	for name := range defs {
		out[name] = c.MustCompile(hubAPISchemaID + "#" + jsonpointer.New("$defs", name))
	}
	return out
})

// Manifest checks a manifest against manifest.schema.json and the three
// checks of README §5. It returns an *InvalidError listing every problem, an error
// wrapping ErrNotJSON, or the manifest with its schemas compiled.
//
// The §5 checks run only on a manifest that passes the JSON Schema.
func Manifest(data []byte) (*CheckedManifest, error) {
	doc, err := decode(data)
	if err != nil {
		return nil, err
	}
	if err := invalid(schemaProblems(specSchemas().manifest.Validate(doc), manifestMessages())); err != nil {
		return nil, err
	}
	manifest, _ := doc.(map[string]any) // the schema requires an object
	if err := invalid(manifestChecks(manifest)); err != nil {
		return nil, err
	}
	m, err := compileManifest(manifest)
	if err != nil {
		return nil, err
	}
	m.document = slices.Clone(data)
	return m, nil
}

// Call checks one JSON-RPC message of an action call against call.schema.json.
// It returns nil, an *InvalidError, or an error wrapping ErrNotJSON.
func Call(data []byte) error {
	doc, err := decode(data)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(specSchemas().call.Validate(doc), nil))
}

// Event checks the message an app sends to publish an event against
// event.schema.json (README §4). It returns nil, an *InvalidError, or an error
// wrapping ErrNotJSON. Whether the app declares the event, and whether the
// payload matches it, is the job of the app's CheckedManifest.
func Event(data []byte) error {
	doc, err := decode(data)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(specSchemas().event.Validate(doc), nil))
}

// Rule checks a rule against rule.schema.json (README §9). It returns nil, an
// *InvalidError, or an error wrapping ErrNotJSON. Its map is checked against
// the apps' manifests by spec/mapping.
func Rule(data []byte) error {
	doc, err := decode(data)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(specSchemas().rule.Validate(doc), nil))
}

// HubAPI checks one body of the hub's API, or one message of its live stream,
// against the definition named def in hub-api.schema.json, such as "Hub" or
// "StreamMessage". It returns nil, an *InvalidError, an error wrapping
// ErrNotJSON, or one wrapping ErrUnknownDefinition.
func HubAPI(def string, doc []byte) error {
	sch, ok := hubAPISchemas()[def]
	if !ok {
		return fmt.Errorf("%w: %q", ErrUnknownDefinition, def)
	}
	v, err := decode(doc)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(sch.Validate(v), nil))
}

// CheckedManifest is a manifest that passed every check, with the schemas of
// its actions and events compiled. It is safe for concurrent use.
type CheckedManifest struct {
	document []byte                        // as Manifest checked it
	schemas  map[string]*jsonschema.Schema // by JSON Pointer into the manifest
	// resource holds the manifest's schemas, actions and events, as they
	// were compiled. Lookup, Samples and CheckShape read it.
	resource map[string]any

	shapesMu      sync.Mutex
	shapeCompiler *jsonschema.Compiler
	shapes        map[string]*jsonschema.Schema // by JSON Pointer, compiled when first used
}

// Document returns the manifest as Manifest checked it, byte for byte. The
// caller owns the slice.
func (m *CheckedManifest) Document() []byte { return slices.Clone(m.document) }

// Check checks a value against one of the manifest's schemas, named by its
// JSON Pointer: see ActionInput, ActionOutput and EventPayload. It returns
// nil, an *InvalidError whose problems point into value, an error wrapping
// ErrNotJSON, or one wrapping ErrUnknownSchema.
func (m *CheckedManifest) Check(schema string, value []byte) error {
	sch, ok := m.schemas[schema]
	if !ok {
		return fmt.Errorf("%w: %q", ErrUnknownSchema, schema)
	}
	doc, err := decode(value)
	if err != nil {
		return err
	}
	return invalid(schemaProblems(sch.Validate(doc), nil))
}

// ActionInput is the JSON Pointer of an action's input schema.
func ActionInput(action string) string { return jsonpointer.New("actions", action, "input") }

// ActionOutput is the JSON Pointer of an action's output schema.
func ActionOutput(action string) string { return jsonpointer.New("actions", action, "output") }

// EventPayload is the JSON Pointer of an event's payload schema.
func EventPayload(event string) string { return jsonpointer.New("events", event, "payload") }

// compileManifest compiles every input, output and payload against a resource
// built from the manifest's schemas, actions and events. The whole manifest is
// never loaded as a schema, because a top-level $schema would change its
// dialect (ADR-0003 §3).
func compileManifest(manifest map[string]any) (*CheckedManifest, error) {
	resource := map[string]any{}
	for _, member := range []string{"schemas", "actions", "events"} {
		if v, ok := manifest[member]; ok {
			resource[member] = v
		}
	}

	c := newCompiler()
	c.DefaultDraft(jsonschema.Draft2020)
	if err := c.AddResource(manifestResource, resource); err != nil {
		return nil, fmt.Errorf("validate: add the manifest's schemas: %w", err)
	}

	m := &CheckedManifest{
		schemas:  map[string]*jsonschema.Schema{},
		resource: resource,
		shapes:   map[string]*jsonschema.Schema{},
	}
	var problems []Problem
	for _, s := range manifestSchemas(manifest) {
		if strings.HasPrefix(s.at, "/schemas/") {
			continue // compiled when an action or event uses them
		}
		sch, err := c.Compile(manifestResource + "#" + s.at)
		if err != nil {
			// The schema passed the meta-schema and the §5 checks but this
			// validator still can't use it. Patterns never get here: check 3
			// refuses every pattern compilePattern can't compile.
			problems = append(problems, Problem{Code: CodeSchema, At: s.at, Message: err.Error()})
			continue
		}
		m.schemas[s.at] = sch
	}
	if err := invalid(problems); err != nil {
		return nil, err
	}
	return m, nil
}

func decode(data []byte) (any, error) {
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNotJSON, err)
	}
	return doc, nil
}
