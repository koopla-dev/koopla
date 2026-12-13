package main

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestRedirectURI: without --public-url the redirect URI is on loopback at
// --listen's port, [::1] for a hub on ::1; with it, the given address and
// its path (ADR-0034 §3).
func TestRedirectURI(t *testing.T) {
	t.Parallel()
	tests := []struct{ publicURL, listen, want string }{
		{"", "127.0.0.1:7400", "http://127.0.0.1:7400/api/v1/oauth/callback"},
		{"", "0.0.0.0:7400", "http://127.0.0.1:7400/api/v1/oauth/callback"},
		{"", "[::1]:7401", "http://[::1]:7401/api/v1/oauth/callback"},
		{"https://Hub.Example/koopla/", "127.0.0.1:7400", "https://hub.example/koopla/api/v1/oauth/callback"},
		{"http://localhost:8080", "0.0.0.0:7400", "http://localhost:8080/api/v1/oauth/callback"},
	}
	for _, tt := range tests {
		got, err := redirectURI(tt.publicURL, tt.listen)
		if err != nil || got.String() != tt.want {
			t.Errorf("redirectURI(%q, %q) = %s, %v; want %s", tt.publicURL, tt.listen, got, err, tt.want)
		}
	}
}

// TestRunRefusesBadPublicURL: a --public-url the hub can't use exits 2,
// naming the flag, before anything is opened (ADR-0034 §3).
func TestRunRefusesBadPublicURL(t *testing.T) {
	t.Parallel()
	for _, publicURL := range []string{
		"http://hub.example", "hub.example", "https://user@hub.example", "https://hub.example/?x=1",
		"https://hub.example/#top", "ftp://hub.example",
	} {
		db := filepath.Join(t.TempDir(), "hub.db")
		var stderr bytes.Buffer
		code := run(t.Context(), []string{"--db", db, "--listen", "127.0.0.1:0", "--public-url", publicURL}, noEnv, nil, io.Discard, &stderr)
		if code != 2 || !strings.Contains(stderr.String(), "--public-url") {
			t.Errorf("--public-url %s = %d, want 2 naming the flag; stderr:\n%s", publicURL, code, stderr.String())
		}
	}
}

// TestRunServesTheCallback: the hub logs its redirect URI, and its public
// callback sends the browser to /oauth/result on --public-url, with no
// credential; the refresher stops with the hub (ADR-0034 §3, §5).
func TestRunServesTheCallback(t *testing.T) {
	t.Parallel()
	h := start(t, filepath.Join(t.TempDir(), "hub.db"), "--public-url", "https://hub.example/koopla")
	if !strings.Contains(h.stderr.String(), "redirectUri=https://hub.example/koopla/api/v1/oauth/callback") {
		t.Errorf("the hub didn't log its redirect URI:\n%s", h.stderr.String())
	}
	h.callbackGoesTo(t, "https://hub.example/koopla/oauth/result?outcome=failed&reason=expired")
	h.stop(t)
}

// TestHomeServesTheCallback: the local daemon takes --public-url as any
// hub does, logs its redirect URI to hub.log and serves the public
// callback; a --public-url it can't use exits 2 before the home is made
// (ADR-0032 §2, ADR-0034 §3).
func TestHomeServesTheCallback(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "home")
	h := startHome(t, dir, "--public-url", "http://localhost:7400")
	h.callbackGoesTo(t, "http://localhost:7400/oauth/result?outcome=failed&reason=expired")
	h.stop(t)
	if log := readFile(t, filepath.Join(dir, "hub.log")); !strings.Contains(log, "redirectUri=http://localhost:7400/api/v1/oauth/callback") {
		t.Errorf("hub.log has no redirect URI:\n%s", log)
	}

	fresh := filepath.Join(t.TempDir(), "home")
	var stderr bytes.Buffer
	code := run(t.Context(), []string{"--home", fresh, "--listen", "127.0.0.1:0", "--public-url", "http://hub.example"}, noEnv, nil, io.Discard, &stderr)
	if code != 2 || !strings.Contains(stderr.String(), "--public-url") {
		t.Errorf("--home with a bad --public-url = %d, want 2 naming the flag; stderr:\n%s", code, stderr.String())
	}
	if _, err := os.Stat(fresh); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the refused start made its home: %v", err)
	}
}

// callbackGoesTo checks that the hub's public callback, with a state it
// doesn't know and no credential, answers 303 to want.
func (h *runningHub) callbackGoesTo(t *testing.T, want string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, h.base+"/api/v1/oauth/callback?state=unknown&code=x", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	client.CloseIdleConnections()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != want {
		t.Errorf("the callback = %d to %s, want 303 to %s", resp.StatusCode, resp.Header.Get("Location"), want)
	}
}
