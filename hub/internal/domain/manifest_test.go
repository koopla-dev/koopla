package domain_test

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestParseManifest(t *testing.T) {
	t.Parallel()

	m, err := domain.ParseManifest(fixture(t, "manifests/valid/invoicer.json"))
	if err != nil {
		t.Fatalf("ParseManifest: %v", err)
	}
	got := struct {
		App       domain.AppID
		Version   string
		Transport domain.Transport
		Actions   []domain.Action
		Events    []string
	}{m.App, m.Version.String(), m.Transport, m.Actions, m.Events}
	want := struct {
		App       domain.AppID
		Version   string
		Transport domain.Transport
		Actions   []domain.Action
		Events    []string
	}{
		App:       "invoicer",
		Version:   "1.2.0",
		Transport: domain.Transport{Kind: domain.TransportHTTP, URL: "https://invoicer.acme.internal/koopla"},
		Actions: []domain.Action{
			{Name: "create_invoice", Timeout: 10 * time.Second, Idempotent: true},
			{Name: "void_invoice", Timeout: 5 * time.Second, Idempotent: true},
		},
		Events: []string{"invoice.paid"},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseManifest mismatch (-want +got):\n%s", diff)
	}
}

func TestParseManifestTransports(t *testing.T) {
	t.Parallel()

	tests := map[string]domain.Transport{
		"manifests/valid/minimal.json":    {Kind: domain.TransportWebSocket},
		"manifests/valid/mcp-server.json": {Kind: domain.TransportMCP, URL: "https://docs-search.example/mcp"},
	}
	for name, want := range tests {
		m, err := domain.ParseManifest(fixture(t, name))
		if err != nil {
			t.Fatalf("ParseManifest(%s): %v", name, err)
		}
		if diff := cmp.Diff(want, m.Transport); diff != "" {
			t.Errorf("ParseManifest(%s).Transport mismatch (-want +got):\n%s", name, diff)
		}
	}
}

// TestParseManifestGroup checks that the optional group is decoded as
// written, and is empty when the manifest has none (ADR-0012 §4).
func TestParseManifestGroup(t *testing.T) {
	t.Parallel()

	tests := map[string]string{
		"manifests/valid/group.json":    "Back office",
		"manifests/valid/invoicer.json": "",
	}
	for name, want := range tests {
		m, err := domain.ParseManifest(fixture(t, name))
		if err != nil {
			t.Fatalf("ParseManifest(%s): %v", name, err)
		}
		if m.Group != want {
			t.Errorf("ParseManifest(%s).Group = %q, want %q", name, m.Group, want)
		}
		decoded, err := domain.DecodeManifest(m.Document)
		if err != nil {
			t.Fatalf("DecodeManifest(%s): %v", name, err)
		}
		if decoded.Group != want {
			t.Errorf("DecodeManifest(%s).Group = %q, want %q", name, decoded.Group, want)
		}
	}
}

func TestParseManifestCanonicalForm(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		doc  string
		want string
	}{
		{
			name: "keys sorted and whitespace removed",
			doc: `{
				"version": "1.0.0", "transport": { "url": "https://a.example/k", "kind": "http" },
				"koopla": "0.1", "app": "a"
			}`,
			want: `{"app":"a","koopla":"0.1","transport":{"kind":"http","url":"https://a.example/k"},"version":"1.0.0"}`,
		},
		{
			name: "unknown top-level fields kept",
			doc:  `{"koopla":"0.1","app":"a","version":"1.0.0","transport":{"kind":"websocket"},"x-owner":"billing <team>"}`,
			want: `{"app":"a","koopla":"0.1","transport":{"kind":"websocket"},"version":"1.0.0","x-owner":"billing <team>"}`,
		},
		{
			name: "numbers kept exactly as written",
			doc: `{"koopla":"0.1","app":"a","version":"1.0.0","transport":{"kind":"websocket"},
				"actions":{"do_it":{"input":{"type":"object","properties":{"n":{"type":"number","maximum":1.50,"minimum":1e2}}},"output":{"type":"object"},"timeoutMs":30000}}}`,
			want: `{"actions":{"do_it":{"input":{"properties":{"n":{"maximum":1.50,"minimum":1e2,"type":"number"}},"type":"object"},"output":{"type":"object"},"timeoutMs":30000}},"app":"a","koopla":"0.1","transport":{"kind":"websocket"},"version":"1.0.0"}`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			m, err := domain.ParseManifest([]byte(tt.doc))
			if err != nil {
				t.Fatalf("ParseManifest: %v", err)
			}
			if diff := cmp.Diff(tt.want, string(m.Document)); diff != "" {
				t.Errorf("Document mismatch (-want +got):\n%s", diff)
			}
			sum := sha256.Sum256([]byte(tt.want))
			if want := "sha256:" + hex.EncodeToString(sum[:]); m.Digest != want {
				t.Errorf("Digest = %s, want %s", m.Digest, want)
			}
		})
	}
}

func TestParseManifestSameDigest(t *testing.T) {
	t.Parallel()

	a := `{"koopla":"0.1","app":"a","version":"1.0.0","transport":{"kind":"websocket"}}`
	b := "{\n  \"transport\": {\"kind\": \"websocket\"},\n  \"version\": \"1.0.0\",\n  \"app\": \"a\",\n  \"koopla\": \"0.1\"\n}\n"
	ma, err := domain.ParseManifest([]byte(a))
	if err != nil {
		t.Fatal(err)
	}
	mb, err := domain.ParseManifest([]byte(b))
	if err != nil {
		t.Fatal(err)
	}
	if ma.Digest != mb.Digest {
		t.Errorf("digests differ for documents that differ only in key order and whitespace: %s, %s", ma.Digest, mb.Digest)
	}
}

func TestParseManifestInvalid(t *testing.T) {
	t.Parallel()

	_, err := domain.ParseManifest([]byte(`{"koopla":"0.2","app":"a","version":"1.0.0","transport":{"kind":"websocket"}}`))

	var invalid *domain.InvalidManifestError
	if !errors.As(err, &invalid) {
		t.Fatalf("ParseManifest error = %v, want *InvalidManifestError", err)
	}
	want := []validate.Problem{{Code: validate.CodeSchema, At: "/koopla"}}
	if diff := cmp.Diff(want, invalid.Problems, cmp.FilterPath(isMessage, cmp.Ignore())); diff != "" {
		t.Errorf("Problems mismatch (-want +got):\n%s", diff)
	}
	var checkerErr *validate.InvalidError
	if !errors.As(err, &checkerErr) {
		t.Errorf("ParseManifest error does not unwrap to *validate.InvalidError")
	}
}

func TestParseManifestNotJSON(t *testing.T) {
	t.Parallel()

	_, err := domain.ParseManifest([]byte(`{"koopla":`))
	if !errors.Is(err, domain.ErrNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("ParseManifest error = %v, want domain.ErrNotJSON wrapping validate.ErrNotJSON", err)
	}
}

func TestDecodeManifest(t *testing.T) {
	t.Parallel()

	parsed, err := domain.ParseManifest(fixture(t, "manifests/valid/shop.json"))
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := domain.DecodeManifest(parsed.Document)
	if err != nil {
		t.Fatalf("DecodeManifest: %v", err)
	}
	if diff := cmp.Diff(parsed, decoded, cmp.Comparer(versionEqual)); diff != "" {
		t.Errorf("DecodeManifest(ParseManifest(doc).Document) mismatch (-want +got):\n%s", diff)
	}
}

func versionEqual(a, b domain.Version) bool { return a.String() == b.String() }

func isMessage(p cmp.Path) bool {
	f, ok := p.Last().(cmp.StructField)
	return ok && f.Name() == "Message"
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	return raw
}

// TestParseManifestIdempotent: an action that doesn't set idempotent isn't.
func TestParseManifestIdempotent(t *testing.T) {
	t.Parallel()

	m, err := domain.ParseManifest(fixture(t, "manifests/valid/shop.json"))
	if err != nil {
		t.Fatalf("ParseManifest: %v", err)
	}
	if a, ok := m.Action("place_order"); !ok || a.Idempotent {
		t.Errorf("place_order = %+v, %t; want it, not idempotent", a, ok)
	}
}
