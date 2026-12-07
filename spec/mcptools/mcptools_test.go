// The mcp/ fixtures test Translate through spec/conformance. These tests
// cover what a fixture can't: ActionName on its own, the order of the list,
// reading a tools/list result, the manifest, and that the fixture sets agree.
package mcptools_test

import (
	"encoding/json"
	"errors"
	"io/fs"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/mcptools"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestActionName(t *testing.T) {
	t.Parallel()

	tests := []struct{ tool, want string }{
		// README §7's table.
		{"send_receipt", "send_receipt"},
		{"sendReceipt", "send_receipt"},
		{"search-docs", "search_docs"},
		{"files.read", "files_read"},
		{"HTTPGet", "http_get"},
		{"get__item", "get_item"},
		// Each step on its own.
		{"getHTTPResponse", "get_http_response"},
		{"v2Beta", "v2_beta"},
		{"ABC", "abc"},
		{"_private_", "private"},
		{"a.-b", "a_b"},
		{"Ünïcode", "n_code"},
		{strings.Repeat("a", 64), strings.Repeat("a", 64)},
	}
	for _, tt := range tests {
		got, ok := mcptools.ActionName(tt.tool)
		if !ok || got != tt.want {
			t.Errorf("ActionName(%q) = %q, %t; want %q, true", tt.tool, got, ok, tt.want)
		}
	}
}

func TestActionNameRefuses(t *testing.T) {
	t.Parallel()

	for _, tool := range []string{
		"",                       // empty
		"---",                    // nothing left
		"2fa_verify",             // starts with a digit
		"_9lives",                // starts with a digit once trimmed
		strings.Repeat("a", 65),  // too long
		strings.Repeat("aB", 33), // too long once the underscores are in
		strings.Repeat("é", 3),   // nothing left
	} {
		if got, ok := mcptools.ActionName(tool); ok || got != "" {
			t.Errorf("ActionName(%q) = %q, %t; want \"\", false", tool, got, ok)
		}
	}
}

// tools reads a fixture's tools.
func fixtureTools(t *testing.T, name string) []mcptools.Tool {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		Tools json.RawMessage `json:"tools"`
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	tools, err := mcptools.ParseTools(c.Tools)
	if err != nil {
		t.Fatalf("ParseTools(%s): %v", name, err)
	}
	return tools
}

// TestTranslateIgnoresOrder translates every fixture's list in many orders.
func TestTranslateIgnoresOrder(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "mcp/*.json")
	if err != nil || len(names) == 0 {
		t.Fatalf("no mcp fixtures: %v", err)
	}
	r := rand.New(rand.NewPCG(1, 2)) //nolint:gosec // a fixed shuffle for a test, not a secret
	for _, name := range names {
		tools := fixtureTools(t, name)
		want := mcptools.Translate(tools)
		for range 8 {
			shuffled := slices.Clone(tools)
			r.Shuffle(len(shuffled), func(i, j int) { shuffled[i], shuffled[j] = shuffled[j], shuffled[i] })
			if diff := cmp.Diff(want, mcptools.Translate(shuffled)); diff != "" {
				t.Errorf("%s: Translate depends on the order of the list (-first +shuffled):\n%s", name, diff)
				break
			}
		}
	}
}

func TestTranslateDoesNotChangeItsInput(t *testing.T) {
	t.Parallel()

	tools := fixtureTools(t, "mcp/defs.json")
	before := slices.Clone(tools)
	for i := range before {
		before[i].InputSchema = slices.Clone(tools[i].InputSchema)
	}
	mcptools.Translate(tools)
	if diff := cmp.Diff(before, tools); diff != "" {
		t.Errorf("Translate changed its input (-before +after):\n%s", diff)
	}
}

func TestParseTools(t *testing.T) {
	t.Parallel()

	got, err := mcptools.ParseTools([]byte(`[
		{"name": "search", "title": "Search", "description": "Search the docs",
		 "inputSchema": {"type": "object"}, "outputSchema": {"type": "object"},
		 "annotations": {"title": "Ignored", "readOnlyHint": true, "destructiveHint": false},
		 "icons": [], "_meta": {"x": 1}},
		{"name": "send", "inputSchema": {"type": "object"}, "outputSchema": null,
		 "annotations": {"title": "Send", "idempotentHint": true}}
	]`))
	if err != nil {
		t.Fatal(err)
	}
	want := []mcptools.Tool{
		{
			Name: "search", Title: "Search", Description: "Search the docs",
			InputSchema: json.RawMessage(`{"type": "object"}`), OutputSchema: json.RawMessage(`{"type": "object"}`),
			ReadOnly: true,
		},
		{Name: "send", Title: "Send", InputSchema: json.RawMessage(`{"type": "object"}`), Idempotent: true},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseTools (-want +got):\n%s", diff)
	}
}

func TestParseToolsRefuses(t *testing.T) {
	t.Parallel()

	for _, doc := range []string{
		`{"tools": []}`,
		`[{"name": 1}]`,
		`[{"name": "a", "annotations": {"readOnlyHint": "yes"}}]`,
		`[] []`,
		`not json`,
	} {
		if _, err := mcptools.ParseTools([]byte(doc)); !errors.Is(err, mcptools.ErrNotToolList) {
			t.Errorf("ParseTools(%s) = %v, want ErrNotToolList", doc, err)
		}
	}
}

// TestFixtureSetsAgree builds the manifests of two mcp cases and compares
// them with the manifest fixtures they stand for (ADR-0025 §3.6):
// mcp-server.json, whose empty events a hub leaves out, and mcp-stdio.json,
// the mailer's send_email served over stdio.
func TestFixtureSetsAgree(t *testing.T) {
	t.Parallel()

	tests := []struct {
		manifest, tools, only string
		app, version, url     string
	}{
		{
			manifest: "manifests/valid/mcp-server.json", tools: "mcp/docs-search.json",
			app: "docs-search", version: "3.1.4", url: "https://docs-search.example/mcp",
		},
		{
			manifest: "manifests/valid/mcp-stdio.json", tools: "mcp/mailer.json", only: "send_email",
			app: "mailer-local", version: "1.0.0",
		},
	}
	for _, tt := range tests {
		raw, err := fs.ReadFile(spec.Fixtures, tt.manifest)
		if err != nil {
			t.Fatal(err)
		}
		var want map[string]any
		if err := json.Unmarshal(raw, &want); err != nil {
			t.Fatal(err)
		}
		delete(want, "events")

		tools := fixtureTools(t, tt.tools)
		if tt.only != "" {
			tools = slices.DeleteFunc(tools, func(tool mcptools.Tool) bool { return tool.Name != tt.only })
		}
		doc, err := mcptools.Translate(tools).Manifest(tt.app, tt.version, tt.url)
		if err != nil {
			t.Fatal(err)
		}
		var got map[string]any
		if err := json.Unmarshal(doc, &got); err != nil {
			t.Fatal(err)
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("%s does not give %s (-fixture +translated):\n%s", tt.tools, tt.manifest, diff)
		}
	}
}

func TestToolsNamesEachActionsTool(t *testing.T) {
	t.Parallel()

	tr := mcptools.Translate(fixtureTools(t, "mcp/names.json"))
	want := map[string]string{
		"files_read": "files.read", "get_item": "get__item", "http_get": "HTTPGet",
		"search_docs": "search-docs", "send_receipt": "sendReceipt",
	}
	if diff := cmp.Diff(want, tr.Tools); diff != "" {
		t.Errorf("Tools (-want +got):\n%s", diff)
	}
}

func TestManifest(t *testing.T) {
	t.Parallel()

	tr := mcptools.Translate(fixtureTools(t, "mcp/annotations.json"))
	doc, err := tr.Manifest("mailer-local", "1.0.0", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := validate.Manifest(doc); err != nil {
		t.Errorf("the manifest is invalid: %v", err)
	}
	var got struct {
		Koopla    string         `json:"koopla"`
		Transport map[string]any `json:"transport"`
		Actions   map[string]any `json:"actions"`
		Schemas   map[string]any `json:"schemas"`
		Events    any            `json:"events"`
		Group     any            `json:"group"`
	}
	if err := json.Unmarshal(doc, &got); err != nil {
		t.Fatal(err)
	}
	if got.Koopla != "0.1" || !cmp.Equal(got.Transport, map[string]any{"kind": "mcp"}) ||
		len(got.Actions) != len(tr.Actions) || got.Schemas["ToolContent"] == nil || got.Events != nil || got.Group != nil {
		t.Errorf("Manifest = %s", doc)
	}

	again, err := tr.Manifest("mailer-local", "1.0.0", "")
	if err != nil || string(again) != string(doc) {
		t.Errorf("Manifest is not stable: %s, then %s (%v)", doc, again, err)
	}
}

func TestManifestOfNoTools(t *testing.T) {
	t.Parallel()

	doc, err := mcptools.Translate(nil).Manifest("mailer", "2.0.0", "http://127.0.0.1:4101/mcp")
	if err != nil {
		t.Fatal(err)
	}
	want := `{"actions":{},"app":"mailer","koopla":"0.1","transport":{"kind":"mcp","url":"http://127.0.0.1:4101/mcp"},"version":"2.0.0"}`
	if string(doc) != want {
		t.Errorf("Manifest = %s, want %s", doc, want)
	}
}

func TestManifestRefusesABadHead(t *testing.T) {
	t.Parallel()

	_, err := mcptools.Translate(nil).Manifest("Mailer", "1.0", "ftp://mailer")
	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("Manifest = %v, want an *validate.InvalidError", err)
	}
	for _, want := range []string{"/app", "/transport/url", "/version"} {
		if !slices.ContainsFunc(invalid.Problems, func(p validate.Problem) bool { return p.At == want }) {
			t.Errorf("no problem at %s: %v", want, err)
		}
	}
}

// TestCodesAreTheSchemas checks Codes against the enum of McpSync's skipped
// codes in hub-api.schema.json.
func TestCodesAreTheSchemas(t *testing.T) {
	t.Parallel()

	var schema struct {
		Defs struct {
			McpSync struct {
				Properties struct {
					Skipped struct {
						Items struct {
							Properties struct {
								Code struct {
									Enum []mcptools.Code `json:"enum"`
								} `json:"code"`
							} `json:"properties"`
						} `json:"items"`
					} `json:"skipped"`
				} `json:"properties"`
			} `json:"McpSync"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(spec.HubAPISchema, &schema); err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(schema.Defs.McpSync.Properties.Skipped.Items.Properties.Code.Enum, mcptools.Codes()); diff != "" {
		t.Errorf("Codes and McpSync's skipped codes differ (-schema +Codes):\n%s", diff)
	}
}

// TestMessagesAreOneLine checks every skip and relaxed pattern of every
// fixture: a person reads each message on one line.
func TestMessagesAreOneLine(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "mcp/*.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		tr := mcptools.Translate(fixtureTools(t, name))
		var messages []string
		for _, s := range tr.Skipped {
			messages = append(messages, s.Message)
		}
		for _, r := range tr.Relaxed {
			messages = append(messages, r.Message)
		}
		for _, m := range messages {
			if m == "" || strings.ContainsAny(m, "\r\n") {
				t.Errorf("%s: message %q is not one non-empty line", name, m)
			}
		}
	}
}
