package conformance

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/mcptools"
	"github.com/koopla-dev/koopla/spec/validate"
)

// MCPResult is what a subject makes of an MCP server's tool list (README §7
// "MCP servers").
type MCPResult struct {
	// Actions is the manifest's actions object.
	Actions json.RawMessage
	// Schemas is the manifest's schemas object. Nil is none.
	Schemas json.RawMessage
	// Skipped and Relaxed are sorted as mcptools.Translation's are. Their
	// messages are one non-empty line each.
	Skipped []mcptools.Skip
	Relaxed []mcptools.Relaxed
}

// mcpCase is an mcp case as its file has it.
type mcpCase struct {
	tools, actions, schemas json.RawMessage
	skipped                 []mcpSkip
	relaxed                 []mcpRelaxed
}

// mcpSkip and mcpRelaxed are a skip and a relaxed pattern as a fixture
// writes them: without their messages.
type mcpSkip struct {
	Tool string        `json:"tool"`
	Code mcptools.Code `json:"code"`
}

type mcpRelaxed struct {
	Tool string `json:"tool"`
	At   string `json:"at"`
}

// wireTool is a tool as a fixture writes it: the members of MCP's Tool that
// README §7 reads, with no others.
type wireTool struct {
	Name         string          `json:"name"`
	Title        string          `json:"title"`
	Description  string          `json:"description"`
	InputSchema  json.RawMessage `json:"inputSchema"`
	OutputSchema json.RawMessage `json:"outputSchema"`
	Annotations  *struct {
		Title           string `json:"title"`
		ReadOnlyHint    *bool  `json:"readOnlyHint"`
		IdempotentHint  *bool  `json:"idempotentHint"`
		DestructiveHint *bool  `json:"destructiveHint"`
		OpenWorldHint   *bool  `json:"openWorldHint"`
	} `json:"annotations"`
}

func (r runner) mcp(t *testing.T, raw []byte) {
	t.Helper()

	c, err := readMCPCase(raw)
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	if r.s.Manifest != nil {
		if err := r.s.Manifest(mcpManifest(c.actions, c.schemas)); err != nil {
			t.Errorf("the subject refuses the case's actions and schemas: %v", err)
		}
	}
	if r.s.MCP != nil {
		got, err := r.s.MCP(c.tools)
		if err != nil {
			t.Fatalf("MCP: %v", err)
		}
		if err := checkMCPResult(c, got); err != nil {
			t.Error(err)
		}
	}
}

// checkMCPResult compares a subject's result with a case: the same actions
// and schemas as JSON values, the same skips and relaxed patterns in the same
// order, and each message one non-empty line.
func checkMCPResult(c mcpCase, got MCPResult) error {
	var errs []error
	for _, part := range []struct {
		name      string
		want, got json.RawMessage
	}{{"actions", c.actions, got.Actions}, {"schemas", c.schemas, got.Schemas}} {
		if !sameJSON(part.want, part.got) {
			errs = append(errs, fmt.Errorf("the %s differ:\n got: %s\nwant: %s", part.name, part.got, part.want))
		}
	}

	skipped := make([]mcpSkip, len(got.Skipped))
	var messages []string
	for i, s := range got.Skipped {
		skipped[i] = mcpSkip{Tool: s.Tool, Code: s.Code}
		messages = append(messages, s.Message)
	}
	if !slices.Equal(skipped, c.skipped) {
		errs = append(errs, fmt.Errorf("the skips differ:\n got: %s\nwant: %s", mustMarshal(skipped), mustMarshal(c.skipped)))
	}
	relaxed := make([]mcpRelaxed, len(got.Relaxed))
	for i, p := range got.Relaxed {
		relaxed[i] = mcpRelaxed{Tool: p.Tool, At: p.At}
		messages = append(messages, p.Message)
	}
	if !slices.Equal(relaxed, c.relaxed) {
		errs = append(errs, fmt.Errorf("the relaxed patterns differ:\n got: %s\nwant: %s", mustMarshal(relaxed), mustMarshal(c.relaxed)))
	}
	for _, m := range messages {
		if m == "" || strings.ContainsAny(m, "\r\n") {
			errs = append(errs, fmt.Errorf("a message must be one non-empty line, got %q", m))
		}
	}
	return errors.Join(errs...)
}

// sameJSON reports whether two JSON documents hold the same value. Nil is
// an empty object.
func sameJSON(a, b json.RawMessage) bool {
	if a == nil {
		a = json.RawMessage("{}")
	}
	if b == nil {
		b = json.RawMessage("{}")
	}
	va, errA := decode(a)
	vb, errB := decode(b)
	return errA == nil && errB == nil && reflect.DeepEqual(va, vb)
}

// mcpManifest is a manifest of an mcp app with a case's actions and schemas.
func mcpManifest(actions, schemas json.RawMessage) []byte {
	return []byte(`{"koopla": "0.1", "app": "mcp-fixture", "version": "1.0.0", "transport": {"kind": "mcp"}, "actions": ` +
		string(actions) + `, "schemas": ` + string(schemas) + `}`)
}

// readMCPCase decodes an mcp case and checks that it is well formed
// (ADR-0025 §3.6): its members, tools as MCP writes them, actions and schemas
// that make a valid manifest, every skip naming a tool with a known code,
// every relaxed pattern naming a kept tool and a schema in the manifest,
// both sorted, and each tool kept or skipped once. It checks the fixture
// with the spec's checker, not the subject.
func readMCPCase(raw []byte) (mcpCase, error) {
	c, err := fields(raw, "description", "tools", "actions", "schemas", "skipped", "relaxed")
	if err != nil {
		return mcpCase{}, err
	}
	out := mcpCase{tools: c["tools"], actions: c["actions"], schemas: c["schemas"]}

	var tools []wireTool
	if err := strictDecode(c["tools"], &tools); err != nil || tools == nil {
		return mcpCase{}, fmt.Errorf(`"tools" must be an array of tools as MCP writes them: %w`, err)
	}
	names := map[string]bool{}
	for i, tool := range tools {
		if tool.Name == "" || tool.InputSchema == nil {
			return mcpCase{}, fmt.Errorf("tool %d: a tool has a name and an inputSchema", i)
		}
		names[tool.Name] = true
	}
	var actions, schemas map[string]json.RawMessage
	if err := json.Unmarshal(c["actions"], &actions); err != nil || actions == nil {
		return mcpCase{}, fmt.Errorf(`"actions" must be an object: %w`, err)
	}
	if err := json.Unmarshal(c["schemas"], &schemas); err != nil || schemas == nil {
		return mcpCase{}, fmt.Errorf(`"schemas" must be an object: %w`, err)
	}
	manifest := mcpManifest(c["actions"], c["schemas"])
	if _, err := validate.Manifest(manifest); err != nil {
		return mcpCase{}, fmt.Errorf("the actions and schemas are not a valid manifest: %w", err)
	}
	if err := strictDecode(c["skipped"], &out.skipped); err != nil || out.skipped == nil {
		return mcpCase{}, fmt.Errorf(`"skipped" must be an array of skips: %w`, err)
	}
	if err := strictDecode(c["relaxed"], &out.relaxed); err != nil || out.relaxed == nil {
		return mcpCase{}, fmt.Errorf(`"relaxed" must be an array of relaxed patterns: %w`, err)
	}

	var errs []error
	skippedTools := map[string]bool{}
	for i, s := range out.skipped {
		if !names[s.Tool] {
			errs = append(errs, fmt.Errorf("skip %d: %q is not one of the case's tools", i, s.Tool))
		}
		if !slices.Contains(mcptools.Codes(), s.Code) {
			errs = append(errs, fmt.Errorf("skip %d: unknown code %q", i, s.Code))
		}
		if i > 0 && cmp.Or(cmp.Compare(out.skipped[i-1].Tool, s.Tool), cmp.Compare(out.skipped[i-1].Code, s.Code)) > 0 {
			errs = append(errs, fmt.Errorf("skip %d: skips are sorted by tool, then code", i))
		}
		skippedTools[s.Tool] = true
	}
	if len(actions)+len(out.skipped) != len(tools) {
		errs = append(errs, fmt.Errorf("each tool is an action or a skip: %d tools, %d actions and %d skips",
			len(tools), len(actions), len(out.skipped)))
	}
	doc, err := decode(manifest)
	if err != nil {
		return mcpCase{}, err
	}
	for i, p := range out.relaxed {
		if !names[p.Tool] || skippedTools[p.Tool] {
			errs = append(errs, fmt.Errorf("relaxed %d: %q is not one of the case's kept tools", i, p.Tool))
		}
		tokens, ok := jsonpointer.Tokens(p.At)
		if !ok || len(tokens) < 3 || tokens[len(tokens)-1] != "pattern" || (tokens[0] != "actions" && tokens[0] != "schemas") {
			errs = append(errs, fmt.Errorf("relaxed %d: at %q must point at a pattern in an action or a schema", i, p.At))
		} else if _, ok := jsonpointer.Resolve(doc, jsonpointer.New(tokens[:len(tokens)-1]...)); !ok {
			errs = append(errs, fmt.Errorf("relaxed %d: at %q is in no schema of the manifest", i, p.At))
		}
		if i > 0 && cmp.Or(cmp.Compare(out.relaxed[i-1].Tool, p.Tool), cmp.Compare(out.relaxed[i-1].At, p.At)) >= 0 {
			errs = append(errs, fmt.Errorf("relaxed %d: relaxed patterns are sorted by tool, then at, and unique", i))
		}
	}
	if err := errors.Join(errs...); err != nil {
		return mcpCase{}, err
	}
	return out, nil
}

// translateTools is the checker's MCP: spec/mcptools.
func translateTools(tools []byte) (MCPResult, error) {
	list, err := mcptools.ParseTools(tools)
	if err != nil {
		return MCPResult{}, err
	}
	tr := mcptools.Translate(list)
	actions, err := json.Marshal(tr.Actions)
	if err != nil {
		return MCPResult{}, fmt.Errorf("encode the actions: %w", err)
	}
	schemas, err := json.Marshal(tr.Schemas)
	if err != nil {
		return MCPResult{}, fmt.Errorf("encode the schemas: %w", err)
	}
	return MCPResult{Actions: actions, Schemas: schemas, Skipped: tr.Skipped, Relaxed: tr.Relaxed}, nil
}
