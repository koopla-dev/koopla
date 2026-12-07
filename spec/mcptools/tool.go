// Package mcptools turns an MCP server's tool list into the actions and
// schemas of a Koopla manifest (README §7 "MCP servers", ADR-0025 §3).
//
// It is pure: the same list, in any order, gives the same Translation, with
// no I/O and no clock. It reads tools, not the MCP protocol: the hub's MCP
// adapter lists them, and only it imports an MCP SDK.
package mcptools

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

// Tool is one entry of a tools/list result, as the server sent it.
type Tool struct {
	Name string
	// Title is the tool's title, or its annotations' title when it has none.
	Title       string
	Description string
	// InputSchema is the tool's inputSchema, as JSON. Nil reads as null.
	InputSchema json.RawMessage
	// OutputSchema is the tool's outputSchema, as JSON, or nil when it has
	// none.
	OutputSchema json.RawMessage
	ReadOnly     bool // annotations.readOnlyHint
	Idempotent   bool // annotations.idempotentHint
}

// ErrNotToolList is returned when ParseTools is given anything but a JSON
// array of tools.
var ErrNotToolList = errors.New("mcptools: not a list of MCP tools")

// wireTool is a tool as MCP writes it. Members it doesn't name, such as
// icons, execution or _meta, are ignored.
type wireTool struct {
	Name         string          `json:"name"`
	Title        string          `json:"title"`
	Description  string          `json:"description"`
	InputSchema  json.RawMessage `json:"inputSchema"`
	OutputSchema json.RawMessage `json:"outputSchema"`
	Annotations  struct {
		Title          string `json:"title"`
		ReadOnlyHint   bool   `json:"readOnlyHint"`
		IdempotentHint bool   `json:"idempotentHint"`
	} `json:"annotations"`
}

// ParseTools reads the tools member of a tools/list result: a JSON array of
// tools as MCP writes them. An outputSchema of null is no output schema. It
// returns an error wrapping ErrNotToolList for anything else.
func ParseTools(data []byte) ([]Tool, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	var wire []wireTool
	if err := dec.Decode(&wire); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNotToolList, err)
	}
	if dec.More() || wire == nil {
		return nil, fmt.Errorf("%w: want one JSON array", ErrNotToolList)
	}
	tools := make([]Tool, len(wire))
	for i, w := range wire {
		tools[i] = Tool{
			Name:         w.Name,
			Title:        w.Title,
			Description:  w.Description,
			InputSchema:  w.InputSchema,
			OutputSchema: w.OutputSchema,
			ReadOnly:     w.Annotations.ReadOnlyHint,
			Idempotent:   w.Annotations.IdempotentHint,
		}
		if tools[i].Title == "" {
			tools[i].Title = w.Annotations.Title
		}
		if bytes.Equal(bytes.TrimSpace(w.OutputSchema), []byte("null")) {
			tools[i].OutputSchema = nil
		}
	}
	return tools, nil
}
