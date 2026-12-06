package main

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
)

func TestRunFlags(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		args       []string
		wantCode   int
		wantStdout string
		wantStderr bool
	}{
		{name: "version", args: []string{"--version"}, wantCode: 0, wantStdout: "koopla-hub dev\n"},
		{name: "help", args: []string{"--help"}, wantCode: 0, wantStderr: true},
		{name: "unknown flag", args: []string{"--nope"}, wantCode: 2, wantStderr: true},
		{name: "extra argument", args: []string{"--version", "extra"}, wantCode: 2, wantStderr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var stdout, stderr bytes.Buffer
			code := run(t.Context(), tt.args, &stdout, &stderr)

			if code != tt.wantCode {
				t.Errorf("run(%q) = %d, want %d", tt.args, code, tt.wantCode)
			}
			if diff := cmp.Diff(tt.wantStdout, stdout.String()); diff != "" {
				t.Errorf("run(%q) stdout mismatch (-want +got):\n%s", tt.args, diff)
			}
			if gotStderr := stderr.Len() > 0; gotStderr != tt.wantStderr {
				t.Errorf("run(%q) wrote stderr = %t, want %t: %q", tt.args, gotStderr, tt.wantStderr, stderr.String())
			}
		})
	}
}

func TestRunDefaults(t *testing.T) {
	t.Parallel()

	var stderr bytes.Buffer
	run(t.Context(), []string{"--help"}, io.Discard, &stderr)
	for _, want := range []string{`-listen string`, `(default "127.0.0.1:7400")`, `-db string`, `(default "koopla-hub.db")`} {
		if !strings.Contains(stderr.String(), want) {
			t.Errorf("--help does not show %s:\n%s", want, stderr.String())
		}
	}
}

// TestRunServes starts the hub on a free port, publishes a manifest, reads
// it back, and stops the hub as SIGTERM would.
func TestRunServes(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	db := filepath.Join(t.TempDir(), "hub.db")
	logs, logw := io.Pipe()
	exit := make(chan int, 1)
	go func() {
		exit <- run(ctx, []string{"--listen", "127.0.0.1:0", "--db", db}, io.Discard, logw)
		_ = logw.Close()
	}()

	lines := bufio.NewScanner(logs)
	base := ""
	for base == "" && lines.Scan() {
		if m := regexp.MustCompile(`msg="koopla-hub listening".* addr=(\S+)`).FindStringSubmatch(lines.Text()); m != nil {
			base = "http://" + m[1]
		}
	}
	if base == "" {
		t.Fatal("the hub never logged its address")
	}
	go func() { _, _ = io.Copy(io.Discard, logs) }()

	manifest := `{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`
	if code := request(t, http.MethodPost, base+"/api/v1/manifests", manifest); code != http.StatusCreated {
		t.Errorf("publish: %d, want 201", code)
	}
	if code := request(t, http.MethodGet, base+"/api/v1/apps/notes/manifests/0.1.0", ""); code != http.StatusOK {
		t.Errorf("read back: %d, want 200", code)
	}

	cancel()
	select {
	case code := <-exit:
		if code != 0 {
			t.Errorf("run returned %d after shutdown, want 0", code)
		}
	case <-time.After(shutdownTimeout + 5*time.Second):
		t.Fatal("the hub did not shut down")
	}
	if _, err := os.Stat(db); err != nil {
		t.Errorf("the database file: %v", err)
	}
}

func TestRunRefusesBadDatabase(t *testing.T) {
	t.Parallel()

	db := filepath.Join(t.TempDir(), "hub.db")
	if err := os.WriteFile(db, []byte("not a SQLite database, just some text that is long enough"), 0o600); err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	code := run(t.Context(), []string{"--listen", "127.0.0.1:0", "--db", db}, io.Discard, &stderr)
	if code != 1 {
		t.Errorf("run with a file that is not a database = %d, want 1; stderr:\n%s", code, stderr.String())
	}
	if !strings.Contains(stderr.String(), "koopla-hub stopped") {
		t.Errorf("stderr does not explain the failure:\n%s", stderr.String())
	}
}

func request(t *testing.T, method, url, body string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	return resp.StatusCode
}
