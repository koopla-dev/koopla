package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// TestHomeFirstStart checks what the first start with --home leaves in the
// folder (ADR-0032 §2): the folder 0700, the operator token in a 0600 file
// and never on stderr, hub.json as a LocalHub while it serves, the log in
// hub.log, and no hub.json after a clean shutdown.
func TestHomeFirstStart(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "Application Support", "Koopla")

	h := startHome(t, dir)
	tokenFile := filepath.Join(dir, "operator-token")
	if !operatorToken.MatchString("  " + h.token) {
		t.Fatalf("operator-token holds %q, want an operator token", h.token)
	}
	if strings.Contains(h.stderr.String(), "kpl_op_") {
		t.Errorf("stderr shows the operator token:\n%s", h.stderr.String())
	}
	if want := "koopla-hub: logging to " + filepath.Join(dir, "hub.log") + "; the operator token is in " + tokenFile + "\n"; h.stderr.String() != want {
		t.Errorf("stderr = %q, want %q", h.stderr.String(), want)
	}
	if runtime.GOOS != "windows" {
		wantMode(t, dir, 0o700|fs.ModeDir)
		wantMode(t, tokenFile, 0o600)
		// The sealing key sits beside hub.db, in the home (ADR-0030 §3).
		wantMode(t, filepath.Join(dir, "hub.db.key"), 0o600)
	}
	if code := h.request(t, http.MethodGet, "/api/v1/apps", h.token, ""); code != http.StatusOK {
		t.Errorf("GET /api/v1/apps with the file's token: %d, want 200", code)
	}
	// With --home, the hub may link to a team hub (ADR-0035 §8).
	if status, _, body := h.fetch(t, "/api/v1/upstream", h.token); status != http.StatusOK || !strings.Contains(body, `"state":"unlinked"`) {
		t.Errorf("GET /api/v1/upstream with --home: %d %s, want 200 unlinked", status, body)
	}

	body := []byte(readFile(t, filepath.Join(dir, "hub.json")))
	if err := validate.HubAPI("LocalHub", body); err != nil {
		t.Errorf("hub.json isn't a LocalHub: %v\n%s", err, body)
	}
	var state localHub
	if err := json.Unmarshal(body, &state); err != nil {
		t.Fatal(err)
	}
	if state.PID != os.Getpid() || state.URL != h.base || state.Version != "dev" {
		t.Errorf("hub.json = %+v, want this process at %s", state, h.base)
	}
	if !bytes.HasPrefix(body, []byte("{\n  \"pid\"")) {
		t.Errorf("hub.json's keys aren't in the spec's order:\n%s", body)
	}

	h.stop(t)
	if _, err := os.Stat(filepath.Join(dir, "hub.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("hub.json after a clean shutdown: %v, want it gone", err)
	}
	logged := readFile(t, filepath.Join(dir, "hub.log"))
	for _, want := range []string{`msg="koopla-hub created its sealing key`, `msg="operator token created"`, `msg="koopla-hub listening"`, `msg="koopla-hub shutting down"`} {
		if !strings.Contains(logged, want) {
			t.Errorf("hub.log has no %s:\n%s", want, logged)
		}
	}
	if strings.Contains(logged, "kpl_op_") {
		t.Errorf("hub.log shows the operator token:\n%s", logged)
	}
}

// TestHomeKeepsAndRenewsTheToken checks the file at each start: kept when
// it authenticates as the operator, renewed when it is missing, wrong, or
// another kind of token, and the old token then no longer works.
func TestHomeKeepsAndRenewsTheToken(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	tokenFile := filepath.Join(dir, "operator-token")

	first := startHome(t, dir)
	first.stop(t)
	second := startHome(t, dir)
	if second.token != first.token {
		t.Errorf("the second start changed a good token file")
	}
	second.stop(t)

	for _, tt := range []struct {
		name   string
		change func() error
		reason string
	}{
		{name: "missing", change: func() error { return os.Remove(tokenFile) }, reason: "the file is missing"},
		{
			name:   "not a token the hub has",
			change: func() error { return os.WriteFile(tokenFile, []byte("kpl_op_"+strings.Repeat("0", 64)+"\n"), 0o600) },
			reason: "the hub doesn't accept the file's token",
		},
	} {
		before := readToken(t, tokenFile)
		if err := tt.change(); err != nil {
			t.Fatal(err)
		}
		h := startHome(t, dir)
		if h.token == "" || h.token == before {
			t.Errorf("%s: the token wasn't renewed", tt.name)
		}
		if code := h.request(t, http.MethodGet, "/api/v1/apps", before, ""); code != http.StatusUnauthorized {
			t.Errorf("%s: the old token after the renewal: %d, want 401", tt.name, code)
		}
		if code := h.request(t, http.MethodGet, "/api/v1/apps", h.token, ""); code != http.StatusOK {
			t.Errorf("%s: the renewed token: %d, want 200", tt.name, code)
		}
		h.stop(t)
		if logged := readFile(t, filepath.Join(dir, "hub.log")); !strings.Contains(logged, `msg="operator token renewed" reason="`+tt.reason+`"`) {
			t.Errorf("%s: hub.log doesn't say why the token was renewed:\n%s", tt.name, logged)
		}
	}
}

// TestHomeRenewsAnAppToken checks that a file holding a token that isn't
// the operator's is renewed too.
func TestHomeRenewsAnAppToken(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	tokenFile := filepath.Join(dir, "operator-token")

	h := startHome(t, dir)
	app := h.pair(t, `{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`)
	h.stop(t)
	if err := os.WriteFile(tokenFile, []byte(app+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	again := startHome(t, dir)
	defer again.stop(t)
	if again.token == app {
		t.Fatal("an app token was kept as the operator's")
	}
	if code := again.request(t, http.MethodGet, "/api/v1/apps", again.token, ""); code != http.StatusOK {
		t.Errorf("the renewed token: %d, want 200", code)
	}
}

// TestHomeOneHubAtATime checks the lock: a second hub on a home that is
// being served exits 1 and names the first one's pid, and leaves its files
// alone.
func TestHomeOneHubAtATime(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	h := startHome(t, dir)
	defer h.stop(t)
	logBefore := readFile(t, filepath.Join(dir, "hub.log"))

	var stderr bytes.Buffer
	code := run(t.Context(), []string{"--home", dir, "--listen", "127.0.0.1:0"}, noEnv, nil, io.Discard, &stderr)
	if code != 1 {
		t.Errorf("a second hub on the same home = %d, want 1", code)
	}
	if want := "another koopla-hub (pid " + strconv.Itoa(os.Getpid()) + ") is serving " + dir; !strings.Contains(stderr.String(), want) {
		t.Errorf("the second hub's stderr doesn't say %q:\n%s", want, stderr.String())
	}
	if _, err := os.Stat(filepath.Join(dir, "hub.json")); err != nil {
		t.Errorf("the second hub touched hub.json: %v", err)
	}
	if readFile(t, filepath.Join(dir, "hub.log")) != logBefore {
		t.Error("the second hub wrote to the first one's log")
	}
}

// TestHomeFlags checks the flags --home refuses, with exit code 2.
func TestHomeFlags(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name string
		args []string
		want string
	}{
		{name: "with --db", args: []string{"--db", "hub.db"}, want: "--db can't be used with --home"},
		{name: "every interface", args: []string{"--listen", "0.0.0.0:7400"}, want: "--listen 0.0.0.0:7400 isn't a loopback address"},
		{name: "no host", args: []string{"--listen", ":7400"}, want: "--listen :7400 isn't a loopback address"},
		{name: "a LAN address", args: []string{"--listen", "192.168.1.20:7400"}, want: "isn't a loopback address"},
		{name: "a host name", args: []string{"--listen", "example.com:7400"}, want: "isn't a loopback address"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			var stderr bytes.Buffer
			code := run(t.Context(), append([]string{"--home", dir}, tt.args...), noEnv, nil, io.Discard, &stderr)
			if code != 2 || !strings.Contains(stderr.String(), tt.want) {
				t.Errorf("run(--home %v) = %d, %q; want 2 and %q", tt.args, code, stderr.String(), tt.want)
			}
			if entries, err := os.ReadDir(dir); err != nil || len(entries) > 0 {
				t.Errorf("a refused start left %v in the home (%v)", entries, err)
			}
		})
	}
}

func TestCheckLoopback(t *testing.T) {
	t.Parallel()

	for _, listen := range []string{"127.0.0.1:7400", "127.4.5.6:0", "[::1]:7400", "localhost:7400", "LOCALHOST:0"} {
		if err := checkLoopback(listen); err != nil {
			t.Errorf("checkLoopback(%q) = %v, want nil", listen, err)
		}
	}
	for _, listen := range []string{"0.0.0.0:7400", "[::]:7400", ":7400", "10.0.0.1:7400", "localhost.example.com:7400", "127.0.0.1"} {
		var loopback *LoopbackError
		if err := checkLoopback(listen); !errors.As(err, &loopback) {
			t.Errorf("checkLoopback(%q) = %v, want a *LoopbackError", listen, err)
		}
	}
}

// TestHomeRotatesTheLog checks that a log of 10 MiB or more becomes
// hub.log.1 at start, replacing the older one.
func TestHomeRotatesTheLog(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	full := bytes.Repeat([]byte("x"), logRotateAt)
	if err := os.WriteFile(filepath.Join(dir, "hub.log"), full, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "hub.log.1"), []byte("older\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	h := startHome(t, dir)
	h.stop(t)
	if old := readFile(t, filepath.Join(dir, "hub.log.1")); len(old) != logRotateAt {
		t.Errorf("hub.log.1 has %d bytes, want the full log's %d", len(old), logRotateAt)
	}
	if logged := readFile(t, filepath.Join(dir, "hub.log")); len(logged) >= logRotateAt || !strings.Contains(logged, "koopla-hub listening") {
		t.Errorf("hub.log after the rotation has %d bytes, want a new log", len(logged))
	}

	// Under the limit, the log is appended to.
	again := startHome(t, dir)
	again.stop(t)
	if logged := readFile(t, filepath.Join(dir, "hub.log")); strings.Count(logged, "koopla-hub listening") != 2 {
		t.Errorf("hub.log wasn't appended to:\n%s", logged)
	}
}

// TestHomeResetWhileServing checks --reset-operator-token --home: it
// rewrites the file and prints only its path, while the hub serves.
func TestHomeResetWhileServing(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	h := startHome(t, dir)
	defer h.stop(t)

	var stdout, stderr bytes.Buffer
	if code := run(t.Context(), []string{"--home", dir, "--reset-operator-token"}, noEnv, nil, &stdout, &stderr); code != 0 {
		t.Fatalf("--reset-operator-token --home = %d; stderr:\n%s", code, stderr.String())
	}
	if strings.Contains(stderr.String(), "kpl_op_") || !strings.Contains(stderr.String(), filepath.Join(dir, "operator-token")) {
		t.Errorf("the reset's stderr should name the file and not the token:\n%s", stderr.String())
	}
	fresh := readToken(t, filepath.Join(dir, "operator-token"))
	if fresh == h.token {
		t.Fatal("the reset didn't change the file")
	}
	if code := h.request(t, http.MethodGet, "/api/v1/apps", h.token, ""); code != http.StatusUnauthorized {
		t.Errorf("the old token after the reset: %d, want 401", code)
	}
	if code := h.request(t, http.MethodGet, "/api/v1/apps", fresh, ""); code != http.StatusOK {
		t.Errorf("the new token: %d, want 200", code)
	}
}

// startHome runs the hub with --home dir on a free loopback port, with
// flags, and waits until hub.json says where it serves. Its token is the
// one in the file.
func startHome(t *testing.T, dir string, flags ...string) *runningHub {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	stderr := &lockedBuffer{}
	h := &runningHub{
		client: &http.Client{Transport: &http.Transport{}},
		stderr: &bytes.Buffer{},
		cancel: cancel,
		exit:   make(chan int, 1),
	}
	go func() {
		args := append([]string{"--home", dir, "--listen", "127.0.0.1:0", "--name", "hub.test"}, flags...)
		h.exit <- run(ctx, args, noEnv, nil, io.Discard, stderr)
	}()

	deadline := time.Now().Add(10 * time.Second)
	for h.base == "" {
		select {
		case code := <-h.exit:
			cancel()
			t.Fatalf("the hub exited with %d before it served:\n%s", code, stderr.String())
		default:
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("no hub.json after 10 s:\n%s", stderr.String())
		}
		if state, err := home(dir).readState(); err == nil {
			h.base = state.URL
		}
		time.Sleep(10 * time.Millisecond)
	}
	h.stderr.WriteString(stderr.String())
	h.token = readToken(t, filepath.Join(dir, "operator-token"))
	return h
}

func readToken(t *testing.T, name string) string {
	t.Helper()
	return strings.TrimSpace(readFile(t, name))
}

func readFile(t *testing.T, name string) string {
	t.Helper()
	body, err := os.ReadFile(name) //nolint:gosec // G304: a file the test's hub wrote in t.TempDir()
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func wantMode(t *testing.T, name string, want fs.FileMode) {
	t.Helper()
	info, err := os.Stat(name)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode(); got != want {
		t.Errorf("%s has mode %v, want %v", name, got, want)
	}
}

// lockedBuffer is a buffer the hub writes to while the test reads it.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// TestHomeStopsWithStdin runs the hub as koopla dev does (ADR-0036 §2):
// --home with --stop-with-stdin. Closing stdin stops it cleanly, and it
// removes hub.json on the way out, as on SIGTERM.
func TestHomeStopsWithStdin(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	stdin, parent := io.Pipe()
	exit := make(chan int, 1)
	stderr := &lockedBuffer{}
	go func() {
		exit <- run(t.Context(), []string{"--home", dir, "--listen", "127.0.0.1:0", "--stop-with-stdin"}, noEnv, stdin, io.Discard, stderr)
	}()

	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := home(dir).readState(); err == nil {
			break
		}
		select {
		case code := <-exit:
			t.Fatalf("the hub exited with %d before it served:\n%s", code, stderr.String())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("no hub.json after 10 s:\n%s", stderr.String())
		}
		time.Sleep(10 * time.Millisecond)
	}

	if err := parent.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case code := <-exit:
		if code != 0 {
			t.Errorf("run = %d after stdin closed, want 0:\n%s", code, stderr.String())
		}
	case <-time.After(15 * time.Second):
		t.Fatal("the hub did not stop when its stdin closed")
	}
	if _, err := home(dir).readState(); err == nil {
		t.Error("hub.json is still there after the hub stopped")
	}
}
