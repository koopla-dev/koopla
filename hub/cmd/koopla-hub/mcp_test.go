package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// stdioServerEnv set makes this test binary an MCP server over stdio
// instead of running the tests: the server --mcp-config declares in
// TestMCPConfigRunsTheServer.
const stdioServerEnv = "KOOPLA_HUB_TEST_MCP_SERVER"

func TestMain(m *testing.M) {
	if os.Getenv(stdioServerEnv) != "" {
		os.Exit(serveStdio())
	}
	os.Exit(m.Run())
}

// serveStdio serves two tools over stdin and stdout, as the mailer does,
// until stdin closes.
func serveStdio() int {
	srv := sdk.NewServer(&sdk.Implementation{Name: "mailer", Version: "0.0.1"}, nil)
	input := json.RawMessage(`{"type":"object","required":["to"],"properties":{"to":{"type":"string"}}}`)
	sent := func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "sent"}}}, nil
	}
	srv.AddTool(&sdk.Tool{Name: "send_email", InputSchema: input}, sent)
	srv.AddTool(&sdk.Tool{Name: "send_receipt", InputSchema: input}, sent)
	if err := srv.Run(context.Background(), &sdk.StdioTransport{}); err != nil {
		fmt.Fprintln(os.Stderr, "stdio server:", err)
	}
	return 0
}

// writeConfig writes an MCP config file and returns its path.
func writeConfig(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "mcp.json")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestMCPConfigRefusals: a config the hub can't run stops it before it
// opens the database, with exit 2 and the entry at fault named
// (ADR-0025 §2).
func TestMCPConfigRefusals(t *testing.T) {
	t.Parallel()
	missing := filepath.Join(t.TempDir(), "missing.json")
	for _, tt := range []struct {
		name, config string
		explains     []string
	}{
		{"a url entry", `{"mcpServers":{"mailer":{"url":"https://mailer.example/mcp"}}}`, []string{"mailer", "url"}},
		{"an unknown field", `{"mcpServers":{"mailer":{"command":"node","timeout":5}}}`, []string{"mailer", "timeout"}},
		{"a key that isn't an app id", `{"mcpServers":{"Mailer":{"command":"node"}}}`, []string{"Mailer", "app id"}},
		{"no command", `{"mcpServers":{"mailer":{"args":["main.js"]}}}`, []string{"mailer", "command"}},
		{"not JSON", `mcpServers: {}`, []string{"one JSON object"}},
		{"a missing file", "", []string{"missing.json"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			path := missing
			if tt.config != "" {
				path = writeConfig(t, tt.config)
			}
			db := filepath.Join(t.TempDir(), "hub.db")
			var stderr bytes.Buffer
			code := run(t.Context(), []string{"--listen", "127.0.0.1:0", "--db", db, "--mcp-config", path}, noEnv, nil, io.Discard, &stderr)
			if code != 2 {
				t.Errorf("run = %d, want 2; stderr:\n%s", code, stderr.String())
			}
			for _, want := range append(tt.explains, "can't start with this MCP config") {
				if !strings.Contains(stderr.String(), want) {
					t.Errorf("stderr does not name %q:\n%s", want, stderr.String())
				}
			}
			if _, err := os.Stat(db); err == nil {
				t.Error("the hub opened its database with a config it refused")
			}
		})
	}
}

// TestMCPConfigRunsTheServer: the server --mcp-config declares reaches the
// adapter, which starts it; the watch syncs its tools as the app's first
// version, the app is online, and a sync after that changes nothing.
func TestMCPConfigRunsTheServer(t *testing.T) {
	t.Parallel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	command, err := json.Marshal(exe)
	if err != nil {
		t.Fatal(err)
	}
	config := writeConfig(t, `{"mcpServers":{"mailer-local":{"command":`+string(command)+`,"env":{"`+stdioServerEnv+`":"1"}}}}`)
	h := start(t, filepath.Join(t.TempDir(), "hub.db"), "--mcp-config", config)
	defer h.stop(t)

	var app struct {
		Transport struct{ Kind, URL string }
		Presence  struct{ Status string }
		Current   struct {
			Version string
			Actions int
		}
	}
	deadline := time.Now().Add(15 * time.Second)
	for {
		status, body := h.call(t, http.MethodGet, "/api/v1/apps/mailer-local", h.token, "")
		if status == http.StatusOK {
			if err := json.Unmarshal([]byte(body), &app); err != nil {
				t.Fatal(err)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("mailer-local was never synced: %d %s", status, body)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if app.Transport.Kind != "mcp" || app.Transport.URL != "" || app.Presence.Status != "online" ||
		app.Current.Version != "1.0.0" || app.Current.Actions != 2 {
		t.Errorf("mailer-local = %+v, want an online stdio mcp app at 1.0.0 with 2 actions", app)
	}

	status, body := h.call(t, http.MethodPost, "/api/v1/apps/mailer-local/sync", h.token, "")
	if status != http.StatusOK || !strings.Contains(body, `"outcome":"unchanged"`) {
		t.Errorf("sync: %d %s, want 200 unchanged", status, body)
	}
}
