package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

var sealingKeyText = regexp.MustCompile(`^kpl_seal_[0-9a-f]{64}\n$`)

// TestSealingKeyFileIsCreatedOnce: the first start creates the key beside
// the database, mode 0600, and logs its path; the next start reads the same
// key and logs nothing about it (ADR-0030 §3).
func TestSealingKeyFileIsCreatedOnce(t *testing.T) {
	t.Parallel()
	db := filepath.Join(t.TempDir(), "hub.db")
	keyFile := db + ".key"

	first := start(t, db)
	first.stop(t)
	text, err := os.ReadFile(keyFile) //nolint:gosec // G304: the file this test's hub made
	if err != nil {
		t.Fatalf("the first start made no key file beside the database: %v", err)
	}
	if !sealingKeyText.Match(text) {
		t.Errorf("the key file holds %q, want kpl_seal_ and 64 hex characters", text)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(keyFile)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Errorf("the key file's mode is %v, want 0600", perm)
		}
	}
	if n := strings.Count(first.stderr.String(), "created its sealing key"); n != 1 || !strings.Contains(first.stderr.String(), keyFile) {
		t.Errorf("the first start logged the new key %d times, want once with its path:\n%s", n, first.stderr.String())
	}
	if strings.Contains(first.stderr.String(), strings.TrimSpace(string(text))) {
		t.Errorf("the log holds the key:\n%s", first.stderr.String())
	}

	second := start(t, db)
	second.stop(t)
	again, err := os.ReadFile(keyFile) //nolint:gosec // G304: as above
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again, text) {
		t.Error("the second start replaced the key")
	}
	if strings.Contains(second.stderr.String(), "created its sealing key") || strings.Contains(second.stderr.String(), "level=WARN") {
		t.Errorf("the second start logged about its key:\n%s", second.stderr.String())
	}
}

// TestSealingKeyFileFlag: --sealing-key-file puts the key where it says,
// and nothing beside the database.
func TestSealingKeyFileFlag(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := filepath.Join(dir, "hub.db")
	keyFile := filepath.Join(dir, "secrets", "seal")
	if err := os.Mkdir(filepath.Dir(keyFile), 0o700); err != nil {
		t.Fatal(err)
	}
	h := start(t, db, "--sealing-key-file", keyFile)
	h.stop(t)
	if _, err := os.Stat(keyFile); err != nil {
		t.Errorf("no key at --sealing-key-file: %v", err)
	}
	if _, err := os.Stat(db + ".key"); err == nil {
		t.Error("a key was made beside the database too")
	}
}

// TestSealingKeyFileRefusals: a file that isn't a key stops the hub with
// exit 2 and its path, as a bad flag does, and a key file group or others
// can read starts the hub with a warning.
func TestSealingKeyFileRefusals(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := filepath.Join(dir, "hub.db")
	keyFile := filepath.Join(dir, "seal")
	for _, text := range []string{"", "kpl_seal_00", "kpl_seal_" + strings.Repeat("A", 64) + "\n", "secret\n"} {
		if err := os.WriteFile(keyFile, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		var stderr bytes.Buffer
		code := run(t.Context(), []string{"--listen", "127.0.0.1:0", "--db", db, "--sealing-key-file", keyFile}, noEnv, nil, io.Discard, &stderr)
		if code != 2 || !strings.Contains(stderr.String(), keyFile) {
			t.Errorf("a key file of %q: exit %d, want 2 naming the file; stderr:\n%s", text, code, stderr.String())
		}
		if text != "" && strings.Contains(stderr.String(), strings.TrimSpace(text)) {
			t.Errorf("the log repeats the key file's text %q:\n%s", text, stderr.String())
		}
	}

	if runtime.GOOS == "windows" {
		return
	}
	readable := filepath.Join(dir, "readable.key")
	key := domain.NewSealingKey([domain.SealingKeyBytes]byte{1})
	if err := os.WriteFile(readable, key.Text(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(readable, 0o644); err != nil { //nolint:gosec // G302: the mode the hub warns about
		t.Fatal(err)
	}
	h := start(t, db, "--sealing-key-file", readable)
	h.stop(t)
	if !strings.Contains(h.stderr.String(), "level=WARN") || !strings.Contains(h.stderr.String(), "can be read by other users") {
		t.Errorf("no warning about a key file others can read:\n%s", h.stderr.String())
	}
}

// TestResetOperatorTokenNeedsNoSealingKey: --reset-operator-token neither
// reads nor makes the key file, so it works with a missing or broken one.
func TestResetOperatorTokenNeedsNoSealingKey(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := filepath.Join(dir, "hub.db")
	var stderr bytes.Buffer
	if code := run(t.Context(), []string{"--db", db, "--reset-operator-token"}, noEnv, nil, io.Discard, &stderr); code != 0 {
		t.Fatalf("--reset-operator-token = %d; stderr:\n%s", code, stderr.String())
	}
	if _, err := os.Stat(db + ".key"); err == nil {
		t.Error("--reset-operator-token made a key file")
	}
	broken := filepath.Join(dir, "broken.key")
	if err := os.WriteFile(broken, []byte("not a key"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := run(t.Context(), []string{"--db", db, "--reset-operator-token", "--sealing-key-file", broken}, noEnv, nil, io.Discard, &stderr); code != 0 {
		t.Errorf("--reset-operator-token with a broken key file = %d; stderr:\n%s", code, stderr.String())
	}
}

// TestUnreadableCredentialsAreNamedAtStart: a hub started with another key
// file than its credentials were sealed with warns once, naming the apps
// and the file, and deletes nothing, so the right file brings them back.
func TestUnreadableCredentialsAreNamedAtStart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := filepath.Join(dir, "hub.db")
	original := filepath.Join(dir, "original.key")
	key := domain.NewSealingKey([domain.SealingKeyBytes]byte{0x5e, 0xa1})
	if err := os.WriteFile(original, key.Text(), 0o600); err != nil {
		t.Fatal(err)
	}
	pairWithBearer(t, db, key)

	other := filepath.Join(dir, "other.key")
	h := start(t, db, "--sealing-key-file", other)
	h.stop(t)
	warning := regexp.MustCompile(`level=WARN msg=".*sealed with another sealing key.*" apps=\[mailer\] file=` + regexp.QuoteMeta(other))
	if n := len(warning.FindAllString(h.stderr.String(), -1)); n != 1 {
		t.Errorf("%d warnings naming mailer and the key file, want 1:\n%s", n, h.stderr.String())
	}

	h = start(t, db, "--sealing-key-file", original)
	h.stop(t)
	if strings.Contains(h.stderr.String(), "sealed with another sealing key") {
		t.Errorf("the original key file still warns, so a credential was lost:\n%s", h.stderr.String())
	}
}

// pairWithBearer pairs an MCP server as mailer on the hub's database at db,
// with a bearer token sealed under key.
func pairWithBearer(t *testing.T, db string, key domain.SealingKey) {
	t.Helper()
	ctx := t.Context()
	store, err := sqlite.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()
	access := core.NewAccess(store, core.NewFeed(), func() time.Time { return time.Now().UTC() }, rand.Reader, core.Hooks{}, key)
	secret, _, err := access.EnsureOperator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	operator, err := access.Authenticate(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}
	code, err := access.CreatePairingCode(ctx, operator, nil)
	if err != nil {
		t.Fatal(err)
	}
	//nolint:gosec // G101: a made-up token for a fake server
	server := domain.MCPPairing{App: "mailer", URL: "https://mailer.example/mcp", Bearer: "kpl-sentinel-9f2b7c41d0e8"}
	if _, err := core.NewMCP(access, oneTool{}).Pair(ctx, code.Code, server); err != nil {
		t.Fatal(err)
	}
}

// oneTool is an MCP server that lists one tool to anyone.
type oneTool struct{}

func (oneTool) ListTools(context.Context, domain.AppID, domain.Endpoint) ([]domain.MCPTool, error) {
	return domain.ParseMCPTools([]byte(`[{"name": "send_email", "inputSchema": {"type": "object"}}]`))
}

func (oneTool) Runs(domain.AppID) bool { return false }

func (oneTool) Configured() []domain.AppID { return nil }
