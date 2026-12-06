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
	for _, want := range []string{`-listen string`, `(default "127.0.0.1:7400")`, `-db string`, `(default "koopla-hub.db")`, `-reset-operator-token`} {
		if !strings.Contains(stderr.String(), want) {
			t.Errorf("--help does not show %s:\n%s", want, stderr.String())
		}
	}
}

// TestRunServes starts the hub on a free port, publishes a manifest with the
// operator token it printed, reads it back, and stops the hub as SIGTERM
// would.
func TestRunServes(t *testing.T) {
	t.Parallel()

	db := filepath.Join(t.TempDir(), "hub.db")
	h := start(t, db)
	if h.token == "" {
		t.Fatal("the first start printed no operator token")
	}

	manifest := `{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`
	if code := request(t, http.MethodPost, h.base+"/api/v1/manifests", h.token, manifest); code != http.StatusCreated {
		t.Errorf("publish: %d, want 201", code)
	}
	if code := request(t, http.MethodGet, h.base+"/api/v1/apps/notes/manifests/0.1.0", h.token, ""); code != http.StatusOK {
		t.Errorf("read back: %d, want 200", code)
	}
	if code := request(t, http.MethodGet, h.base+"/api/v1/apps", "", ""); code != http.StatusUnauthorized {
		t.Errorf("read without a token: %d, want 401", code)
	}

	h.stop(t)
	if _, err := os.Stat(db); err != nil {
		t.Errorf("the database file: %v", err)
	}
}

// TestOperatorToken checks the token's life: printed on the first start
// only, and replaced by --reset-operator-token while the hub runs.
func TestOperatorToken(t *testing.T) {
	t.Parallel()
	db := filepath.Join(t.TempDir(), "hub.db")

	first := start(t, db)
	if first.token == "" {
		t.Fatal("the first start printed no operator token")
	}
	if !strings.Contains(first.stderr.String(), "Lost it? Run: koopla-hub --db "+db+" --reset-operator-token") {
		t.Errorf("the first start does not explain how to reset the token:\n%s", first.stderr.String())
	}
	first.stop(t)

	second := start(t, db)
	defer second.stop(t)
	if second.token != "" || strings.Contains(second.stderr.String(), "kpl_op_") {
		t.Errorf("the second start printed a token:\n%s", second.stderr.String())
	}
	apps := second.base + "/api/v1/apps"
	if code := request(t, http.MethodGet, apps, first.token, ""); code != http.StatusOK {
		t.Fatalf("the first token on the second start: %d, want 200", code)
	}

	var stdout, stderr bytes.Buffer
	if code := run(t.Context(), []string{"--db", db, "--reset-operator-token"}, &stdout, &stderr); code != 0 {
		t.Fatalf("--reset-operator-token = %d; stderr:\n%s", code, stderr.String())
	}
	fresh := operatorToken.FindStringSubmatch(stderr.String())
	if fresh == nil || fresh[1] == first.token {
		t.Fatalf("--reset-operator-token printed no new token:\n%s", stderr.String())
	}
	if code := request(t, http.MethodGet, apps, first.token, ""); code != http.StatusUnauthorized {
		t.Errorf("the old token on the running hub after the reset: %d, want 401", code)
	}
	if code := request(t, http.MethodGet, apps, fresh[1], ""); code != http.StatusOK {
		t.Errorf("the new token on the running hub: %d, want 200", code)
	}
}

var (
	operatorToken = regexp.MustCompile(`(?m)^  (kpl_op_[0-9a-f]{64})$`)
	listening     = regexp.MustCompile(`msg="koopla-hub listening".* addr=(\S+)`)
)

// runningHub is a hub started by run in this process.
type runningHub struct {
	base   string
	token  string        // the operator token it printed, if any
	stderr *bytes.Buffer // what it wrote before it listened
	cancel context.CancelFunc
	exit   chan int
}

// start runs the hub on a free port and waits until it listens.
func start(t *testing.T, db string) *runningHub {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	logs, logw := io.Pipe()
	h := &runningHub{stderr: &bytes.Buffer{}, cancel: cancel, exit: make(chan int, 1)}
	go func() {
		h.exit <- run(ctx, []string{"--listen", "127.0.0.1:0", "--db", db}, io.Discard, logw)
		_ = logw.Close()
	}()

	lines := bufio.NewScanner(logs)
	for h.base == "" && lines.Scan() {
		h.stderr.WriteString(lines.Text() + "\n")
		if m := listening.FindStringSubmatch(lines.Text()); m != nil {
			h.base = "http://" + m[1]
		}
	}
	if h.base == "" {
		cancel()
		t.Fatalf("the hub never logged its address:\n%s", h.stderr.String())
	}
	if m := operatorToken.FindStringSubmatch(h.stderr.String()); m != nil {
		h.token = m[1]
	}
	go func() { _, _ = io.Copy(io.Discard, logs) }()
	return h
}

// stop cancels the hub's context and waits for a clean exit.
func (h *runningHub) stop(t *testing.T) {
	t.Helper()
	h.cancel()
	select {
	case code := <-h.exit:
		if code != 0 {
			t.Errorf("run returned %d after shutdown, want 0", code)
		}
	case <-time.After(shutdownTimeout + 5*time.Second):
		t.Fatal("the hub did not shut down")
	}
}

func TestRunRefusesBadDatabase(t *testing.T) {
	t.Parallel()

	db := filepath.Join(t.TempDir(), "hub.db")
	if err := os.WriteFile(db, []byte("not a SQLite database, just some text that is long enough"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct{ args, explains string }{
		{"--listen 127.0.0.1:0", "koopla-hub stopped"},
		{"--reset-operator-token", "koopla-hub could not reset the operator token"},
	} {
		args, explains := tt.args, tt.explains
		var stderr bytes.Buffer
		code := run(t.Context(), append(strings.Fields(args), "--db", db), io.Discard, &stderr)
		if code != 1 {
			t.Errorf("run %s with a file that is not a database = %d, want 1; stderr:\n%s", args, code, stderr.String())
		}
		if !strings.Contains(stderr.String(), explains) {
			t.Errorf("run %s: stderr does not explain the failure:\n%s", args, stderr.String())
		}
	}
}

func request(t *testing.T, method, url, token, body string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	return resp.StatusCode
}
