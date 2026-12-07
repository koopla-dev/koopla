package domain_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// sendEmail is the reference mailer's send_email tool (ADR-0025 §9).
func sendEmail(t *testing.T) []domain.MCPTool {
	t.Helper()
	tools, err := domain.ParseMCPTools([]byte(`[{"name": "send_email", "description": "Send an email", "inputSchema": {
		"type": "object", "required": ["to"], "properties": {"to": {"type": "string"}}}},
		{"name": "9lives", "inputSchema": {"type": "object"}}]`))
	if err != nil {
		t.Fatal(err)
	}
	return tools
}

func TestNewMCPDraft(t *testing.T) {
	t.Parallel()

	draft, err := domain.NewMCPDraft("mailer", "https://mailer.example/mcp", sendEmail(t))
	if err != nil {
		t.Fatalf("NewMCPDraft: %v", err)
	}
	m := draft.Manifest
	if m.App != "mailer" || m.Version.String() != "1.0.0" ||
		m.Transport != (domain.Transport{Kind: domain.TransportMCP, URL: "https://mailer.example/mcp"}) {
		t.Errorf("the draft is %s@%s over %+v, want mailer@1.0.0 over mcp at its url", m.App, m.Version, m.Transport)
	}
	if diff := cmp.Diff([]string{"send_email"}, actionNames(m)); diff != "" {
		t.Errorf("actions (-want +got):\n%s", diff)
	}
	if draft.Tools != 2 || len(draft.Translation.Skipped) != 1 || draft.Translation.Skipped[0].Tool != "9lives" {
		t.Errorf("the draft counts %d tools and skips %+v, want 2 and 9lives", draft.Tools, draft.Translation.Skipped)
	}

	stdio, err := domain.NewMCPDraft("mailer", "", sendEmail(t))
	if err != nil || !stdio.Manifest.Transport.Stdio() {
		t.Errorf("a stdio draft: %+v, %v; want an mcp transport with no url", stdio.Manifest.Transport, err)
	}
	var invalid *validate.InvalidError
	if _, err := domain.NewMCPDraft("Mailer", "", sendEmail(t)); !errors.As(err, &invalid) {
		t.Errorf("an app id that breaks the spec: %v, want the checker's problems", err)
	}
}

func TestManifestWithVersion(t *testing.T) {
	t.Parallel()

	draft, err := domain.NewMCPDraft("mailer", "", sendEmail(t))
	if err != nil {
		t.Fatal(err)
	}
	v2 := mustVersion(t, "2.0.0")
	m, err := draft.Manifest.WithVersion(v2)
	if err != nil {
		t.Fatalf("WithVersion: %v", err)
	}
	if m.Version.String() != "2.0.0" || !strings.Contains(string(m.Document), `"version":"2.0.0"`) || m.Digest == draft.Manifest.Digest {
		t.Errorf("WithVersion(2.0.0) = %s with %s, want the version in the document and a new digest", m.Version, m.Document)
	}
	back, err := m.WithVersion(draft.Manifest.Version)
	if err != nil {
		t.Fatal(err)
	}
	// The same document at the same version is the same canonical bytes,
	// which is how a sync tells an unchanged tool list.
	if back.Digest != draft.Manifest.Digest {
		t.Errorf("back at 1.0.0 the digest is %s, want %s", back.Digest, draft.Manifest.Digest)
	}
	reparsed, err := domain.ParseManifest(m.Document)
	if err != nil || reparsed.Digest != m.Digest {
		t.Errorf("WithVersion's document is not canonical: %v, %s != %s", err, reparsed.Digest, m.Digest)
	}
}

func TestParsePairingRequest(t *testing.T) {
	t.Parallel()

	got, err := domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.example/mcp"}}`))
	if err != nil {
		t.Fatalf("the mcp form: %v", err)
	}
	want := domain.PairingRequest{Code: "KPL-7Q4-M2X", MCP: &domain.MCPPairing{App: "mailer", URL: "https://mailer.example/mcp"}}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("the mcp form (-want +got):\n%s", diff)
	}

	got, err = domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "manifest": {"app": "notes"}}`))
	if err != nil || got.MCP != nil || string(got.Manifest) != `{"app": "notes"}` || got.Code != "KPL-7Q4-M2X" {
		t.Errorf("the manifest form = %+v, %v; want the manifest unchecked", got, err)
	}

	for _, doc := range []string{
		`{"code": "KPL-7Q4-M2X"}`,
		`{"code": "KPL-7Q4-M2X", "manifest": {}, "mcp": {"app": "mailer", "url": "https://mailer.example/mcp"}}`,
		`{"code": "KPL-7Q4-M2X", "mcp": {"app": "Mailer", "url": "https://mailer.example/mcp"}}`,
		`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "ftp://mailer.example/mcp"}}`,
		`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer"}}`,
		`{"code": 7, "manifest": {}}`,
	} {
		var invalid *domain.InvalidPairingRequestError
		if _, err := domain.ParsePairingRequest([]byte(doc)); !errors.As(err, &invalid) || len(invalid.Problems) == 0 {
			t.Errorf("ParsePairingRequest(%s) = %v, want an *InvalidPairingRequestError with problems", doc, err)
		}
	}
	if _, err := domain.ParsePairingRequest([]byte(`{"code":`)); !errors.Is(err, domain.ErrPairingRequestNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: %v, want ErrPairingRequestNotJSON and validate.ErrNotJSON", err)
	}
}

func actionNames(m domain.Manifest) []string {
	out := make([]string, len(m.Actions))
	for i, a := range m.Actions {
		out[i] = a.Name
	}
	return out
}
