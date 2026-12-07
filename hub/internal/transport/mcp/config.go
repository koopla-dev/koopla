package mcp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// ReadConfig reads the hub's MCP config file (koopla-hub --mcp-config): the
// mcpServers format MCP hosts share, so a block copied from one works
// (ADR-0025 §2). A cwd that is missing or relative is taken from the
// file's folder. Any error but the file's own is a *domain.MCPConfigError
// naming the entry at fault, which stops the hub with exit 2.
func ReadConfig(path string) ([]domain.MCPServer, error) {
	data, err := os.ReadFile(path) //nolint:gosec // G304: the operator names the file with --mcp-config
	if err != nil {
		return nil, fmt.Errorf("read the MCP config: %w", err)
	}
	dir, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		return nil, fmt.Errorf("read the MCP config: %w", err)
	}
	return ParseConfig(data, dir)
}

// entryFields are the members an entry may have. A url is refused: HTTP
// servers are paired, never configured, so each kind has one way in.
var entryFields = []string{"args", "command", "cwd", "env"}

// ParseConfig reads an MCP config's bytes, with dir, an absolute path, as
// the folder a cwd is relative to. It returns the servers sorted by app id,
// each checked with domain.MCPServer.Check, or a *domain.MCPConfigError.
func ParseConfig(data []byte, dir string) ([]domain.MCPServer, error) {
	var file map[string]json.RawMessage
	if err := strict(data, &file); err != nil || file == nil {
		return nil, &domain.MCPConfigError{Reason: "the file is not one JSON object"}
	}
	for key := range file {
		if key != "mcpServers" {
			return nil, &domain.MCPConfigError{Reason: fmt.Sprintf("unknown member %q: the file holds only \"mcpServers\"", key)}
		}
	}
	var entries map[string]json.RawMessage
	if err := strict(file["mcpServers"], &entries); err != nil || entries == nil {
		return nil, &domain.MCPConfigError{Reason: `"mcpServers" must be an object of servers by app id`}
	}

	servers := make([]domain.MCPServer, 0, len(entries))
	for _, key := range slices.Sorted(maps.Keys(entries)) {
		s, err := parseEntry(key, entries[key], dir)
		if err != nil {
			return nil, err
		}
		servers = append(servers, s)
	}
	return servers, nil
}

func parseEntry(key string, raw json.RawMessage, dir string) (domain.MCPServer, error) {
	bad := func(format string, args ...any) error {
		return &domain.MCPConfigError{Entry: key, Reason: fmt.Sprintf(format, args...)}
	}
	var fields map[string]json.RawMessage
	if err := strict(raw, &fields); err != nil || fields == nil {
		return domain.MCPServer{}, bad("an entry must be an object")
	}
	for name := range fields {
		switch {
		case name == "url":
			return domain.MCPServer{}, bad(`"url" is not allowed: pair an HTTP server with koopla pair --mcp <url>`)
		case !slices.Contains(entryFields, name):
			return domain.MCPServer{}, bad("unknown field %q: an entry has only command, args, env and cwd", name)
		}
	}

	s := domain.MCPServer{App: domain.AppID(key), Cwd: dir}
	if err := member(fields, "command", &s.Command); err != nil {
		return domain.MCPServer{}, bad(`"command" must be a string`)
	}
	if err := member(fields, "args", &s.Args); err != nil {
		return domain.MCPServer{}, bad(`"args" must be an array of strings`)
	}
	if err := member(fields, "env", &s.Env); err != nil {
		return domain.MCPServer{}, bad(`"env" must be an object of strings`)
	}
	var cwd string
	if err := member(fields, "cwd", &cwd); err != nil {
		return domain.MCPServer{}, bad(`"cwd" must be a string`)
	}
	if cwd != "" {
		s.Cwd = cwd
		if !filepath.IsAbs(cwd) {
			s.Cwd = filepath.Join(dir, cwd)
		}
	}
	if err := s.Check(); err != nil {
		return domain.MCPServer{}, err
	}
	return s, nil
}

// member decodes fields[name] into v, when present. null is refused.
func member(fields map[string]json.RawMessage, name string, v any) error {
	raw, ok := fields[name]
	if !ok {
		return nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return fmt.Errorf("%s is null", name)
	}
	return strict(raw, v)
}

// strict decodes exactly one JSON value.
func strict(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return fmt.Errorf("more than one JSON value")
	}
	return nil
}
