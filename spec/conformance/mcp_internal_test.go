package conformance

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec/mcptools"
)

// The mcp cases these tests edit: one relaxed pattern in an action and one
// in a schema, and three skips.
const (
	droppedPattern = "mcp/dropped-pattern.json"
	nameCollision  = "mcp/name-collision.json"
)

func skipsOf(c map[string]any) []any { return c["skipped"].([]any) }

func relaxedOf(c map[string]any) []any { return c["relaxed"].([]any) }

func TestReadMCPCaseRefusesMalformedCases(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, fixture string
		edit          func(c map[string]any)
		want          string
	}{
		{"a member missing", droppedPattern, func(c map[string]any) { delete(c, "relaxed") }, `missing field "relaxed"`},
		{"an unknown member", droppedPattern, func(c map[string]any) { c["manifest"] = "x" }, `unknown field "manifest"`},
		{"a tool member MCP hasn't", droppedPattern, func(c map[string]any) {
			c["tools"].([]any)[0].(map[string]any)["input_schema"] = map[string]any{}
		}, "as MCP writes them"},
		{"a tool without an input schema", droppedPattern, func(c map[string]any) {
			delete(c["tools"].([]any)[0].(map[string]any), "inputSchema")
		}, "a name and an inputSchema"},
		{"an invalid action", droppedPattern, func(c map[string]any) {
			c["actions"].(map[string]any)["signUp"] = c["actions"].(map[string]any)["sign_up"]
		}, "not a valid manifest"},
		{"a skip of no tool", nameCollision, func(c map[string]any) {
			skipsOf(c)[0].(map[string]any)["tool"] = "nobody"
		}, `"nobody" is not one of the case's tools`},
		{"an unknown code", nameCollision, func(c map[string]any) {
			skipsOf(c)[0].(map[string]any)["code"] = "renamed"
		}, `unknown code "renamed"`},
		{"a message", nameCollision, func(c map[string]any) {
			skipsOf(c)[0].(map[string]any)["message"] = "collides"
		}, `unknown field "message"`},
		{"skips out of order", nameCollision, func(c map[string]any) {
			s := skipsOf(c)
			s[0], s[2] = s[2], s[0]
		}, "skips are sorted"},
		{"a tool neither kept nor skipped", nameCollision, func(c map[string]any) {
			c["skipped"] = skipsOf(c)[1:]
		}, "each tool is an action or a skip"},
		{"a relaxed pattern of a skipped tool", nameCollision, func(c map[string]any) {
			c["relaxed"] = []any{map[string]any{"tool": "sendReceipt", "at": "/actions/send_email/input/pattern"}}
		}, "not one of the case's kept tools"},
		{"a relaxed pattern that isn't one", droppedPattern, func(c map[string]any) {
			relaxedOf(c)[0].(map[string]any)["at"] = "/actions/sign_up/input/properties/email"
		}, "must point at a pattern"},
		{"a relaxed pattern in no schema", droppedPattern, func(c map[string]any) {
			relaxedOf(c)[1].(map[string]any)["at"] = "/schemas/sign_up_Name/pattern"
		}, "is in no schema"},
		{"relaxed patterns out of order", droppedPattern, func(c map[string]any) {
			r := relaxedOf(c)
			r[0], r[1] = r[1], r[0]
		}, "relaxed patterns are sorted"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			_, err := readMCPCase(editCase(t, tt.fixture, tt.edit))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("readMCPCase = %v, want an error containing %q", err, tt.want)
			}
		})
	}
}

func TestCheckMCPResult(t *testing.T) {
	t.Parallel()

	c, err := readMCPCase(editCase(t, droppedPattern, func(map[string]any) {}))
	if err != nil {
		t.Fatal(err)
	}
	// result is the case as a subject would give it, with its keys in
	// another order and messages.
	result := func() MCPResult {
		var actions, schemas map[string]any
		if err := json.Unmarshal(c.actions, &actions); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(c.schemas, &schemas); err != nil {
			t.Fatal(err)
		}
		r := MCPResult{Actions: []byte(mustMarshal(actions)), Schemas: []byte(mustMarshal(schemas))}
		for _, p := range c.relaxed {
			r.Relaxed = append(r.Relaxed, mcptools.Relaxed{Tool: p.Tool, At: p.At, Message: "a lookahead"})
		}
		return r
	}

	if err := checkMCPResult(c, result()); err != nil {
		t.Errorf("checkMCPResult refuses the case itself: %v", err)
	}

	tests := []struct {
		name string
		edit func(r *MCPResult)
		want string
	}{
		{"no schemas", func(r *MCPResult) { r.Schemas = nil }, "the schemas differ"},
		{"another action", func(r *MCPResult) { r.Actions = []byte(`{}`) }, "the actions differ"},
		{"a skip", func(r *MCPResult) {
			r.Skipped = []mcptools.Skip{{Tool: "sign_up", Code: mcptools.CodeSchema, Message: "no"}}
		}, "the skips differ"},
		{"a relaxed pattern missing", func(r *MCPResult) { r.Relaxed = r.Relaxed[1:] }, "the relaxed patterns differ"},
		{"an empty message", func(r *MCPResult) { r.Relaxed[0].Message = "" }, "one non-empty line"},
		{"a message of two lines", func(r *MCPResult) { r.Relaxed[1].Message = "a\nlookahead" }, "one non-empty line"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			r := result()
			tt.edit(&r)
			if err := checkMCPResult(c, r); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("checkMCPResult = %v, want an error containing %q", err, tt.want)
			}
		})
	}
}
