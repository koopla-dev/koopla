package mcp_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

func TestReadConfig(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "mcp.json")
	doc := `{
  "mcpServers": {
    "mailer": {
      "command": "node",
      "args": ["/opt/mailer/dist/main.js", "--stdio"],
      "env": { "MAILER_OUTBOX": "/var/lib/mailer/outbox.jsonl" },
      "cwd": "/opt/mailer"
    },
    "archive": { "command": "uvx", "cwd": "archive" },
    "docs": { "command": "docs-mcp" }
  }
}`
	if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}

	got, err := mcp.ReadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	want := []domain.MCPServer{
		// A relative cwd is the file's folder's, and none is the folder.
		{App: "archive", Command: "uvx", Cwd: filepath.Join(dir, "archive")},
		{App: "docs", Command: "docs-mcp", Cwd: dir},
		{
			App: "mailer", Command: "node", Args: []string{"/opt/mailer/dist/main.js", "--stdio"},
			Env: map[string]string{"MAILER_OUTBOX": "/var/lib/mailer/outbox.jsonl"}, Cwd: "/opt/mailer",
		},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ReadConfig (-want +got):\n%s", diff)
	}

	if _, err := mcp.ReadConfig(filepath.Join(dir, "missing.json")); err == nil || errors.As(err, new(*domain.MCPConfigError)) {
		t.Errorf("ReadConfig of a missing file = %v, want the file's error", err)
	}
}

func TestParseConfigRefuses(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, doc, entry, reason string
	}{
		{"not JSON", `{`, "", "not one JSON object"},
		{"two values", `{} {}`, "", "not one JSON object"},
		{"an array", `[]`, "", "not one JSON object"},
		{"another member", `{"mcpServers":{},"globalShortcut":"x"}`, "", "unknown member"},
		{"servers not an object", `{"mcpServers":[]}`, "", `"mcpServers" must be an object`},
		{"no servers member", `{}`, "", `"mcpServers" must be an object`},
		{"a url", `{"mcpServers":{"mailer":{"url":"https://mailer.example/mcp"}}}`, "mailer", "koopla pair --mcp"},
		{"another field", `{"mcpServers":{"mailer":{"command":"node","type":"stdio"}}}`, "mailer", `unknown field "type"`},
		{"no command", `{"mcpServers":{"mailer":{"args":[]}}}`, "mailer", `"command" is required`},
		{"a command that isn't a string", `{"mcpServers":{"mailer":{"command":["node"]}}}`, "mailer", `"command" must be a string`},
		{"args that aren't strings", `{"mcpServers":{"mailer":{"command":"node","args":[1]}}}`, "mailer", `"args" must be`},
		{"a null env", `{"mcpServers":{"mailer":{"command":"node","env":null}}}`, "mailer", `"env" must be`},
		{"env values that aren't strings", `{"mcpServers":{"mailer":{"command":"node","env":{"PORT":4101}}}}`, "mailer", `"env" must be`},
		{"a key that isn't an app id", `{"mcpServers":{"Mailer":{"command":"node"}}}`, "Mailer", "not an app id"},
		{"an entry that isn't an object", `{"mcpServers":{"mailer":"node"}}`, "mailer", "must be an object"},
	}
	for _, tt := range tests {
		_, err := mcp.ParseConfig([]byte(tt.doc), "/etc/koopla")
		var config *domain.MCPConfigError
		if !errors.As(err, &config) {
			t.Errorf("%s: ParseConfig = %v, want an *MCPConfigError", tt.name, err)
			continue
		}
		if config.Entry != tt.entry || !strings.Contains(config.Reason, tt.reason) {
			t.Errorf("%s: ParseConfig = %+v, want entry %q and a reason with %q", tt.name, config, tt.entry, tt.reason)
		}
	}
}

func TestNewRefusesABadServer(t *testing.T) {
	t.Parallel()
	good := domain.MCPServer{App: "mailer", Command: "node", Cwd: "/opt/mailer"}
	bad := good
	bad.Command = ""
	for _, servers := range [][]domain.MCPServer{{bad}, {good, good}} {
		if _, err := mcp.New(mcp.Options{Servers: servers}); !errors.As(err, new(*domain.MCPConfigError)) {
			t.Errorf("New(%+v) = %v, want an *MCPConfigError", servers, err)
		}
	}
}
