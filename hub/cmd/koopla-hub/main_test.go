package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/callsig"
)

func TestRunFlags(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name             string
		args             []string
		wantCode         int
		wantStdout       string
		wantStderr       bool
		wantStderrPrefix string
	}{
		{name: "version", args: []string{"--version"}, wantCode: 0, wantStdout: "koopla-hub dev\n"},
		{name: "help", args: []string{"--help"}, wantCode: 0, wantStderr: true},
		{name: "unknown flag", args: []string{"--nope"}, wantCode: 2, wantStderr: true},
		{name: "extra argument", args: []string{"start"}, wantCode: 2, wantStderr: true, wantStderrPrefix: "koopla-hub: unexpected argument \"start\"\n"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var stdout, stderr bytes.Buffer
			code := run(t.Context(), tt.args, noEnv, nil, &stdout, &stderr)

			if code != tt.wantCode {
				t.Errorf("run(%q) = %d, want %d", tt.args, code, tt.wantCode)
			}
			if diff := cmp.Diff(tt.wantStdout, stdout.String()); diff != "" {
				t.Errorf("run(%q) stdout mismatch (-want +got):\n%s", tt.args, diff)
			}
			if gotStderr := stderr.Len() > 0; gotStderr != tt.wantStderr {
				t.Errorf("run(%q) wrote stderr = %t, want %t: %q", tt.args, gotStderr, tt.wantStderr, stderr.String())
			}
			if tt.wantStderrPrefix != "" && !strings.HasPrefix(stderr.String(), tt.wantStderrPrefix) {
				t.Errorf("run(%q) stderr does not start with %q: %q", tt.args, tt.wantStderrPrefix, stderr.String())
			}
		})
	}
}

func TestRunDefaults(t *testing.T) {
	t.Parallel()

	var stderr bytes.Buffer
	run(t.Context(), []string{"--help"}, noEnv, nil, io.Discard, &stderr)
	host, err := os.Hostname()
	if err != nil {
		host = "koopla-hub"
	}
	for _, want := range []string{
		`-listen string`, `(default "127.0.0.1:7400")`,
		`-db string`, `(default "koopla-hub.db")`,
		`-name string`, `$KOOPLA_HUB_NAME, then the host name`, `(default "` + host + `")`,
		`-reset-operator-token`,
		`-mcp-config string`,
		`-public-url string`,
		`-home string`,
		`-stop-with-stdin`, `stop, as on SIGTERM, when standard input ends`,
	} {
		if !strings.Contains(stderr.String(), want) {
			t.Errorf("--help does not show %s:\n%s", want, stderr.String())
		}
	}
}

// TestDefaultName checks where the hub's name comes from without --name:
// $KOOPLA_HUB_NAME, then the host name, then koopla-hub.
func TestDefaultName(t *testing.T) {
	t.Parallel()

	host := func() (string, error) { return "build-box", nil }
	noHost := func() (string, error) { return "", errors.New("no host name") }
	tests := []struct {
		name     string
		env      map[string]string
		hostname func() (string, error)
		want     string
	}{
		{name: "env over host name", env: map[string]string{"KOOPLA_HUB_NAME": "koopla-hub-1"}, hostname: host, want: "koopla-hub-1"},
		{name: "env unset", hostname: host, want: "build-box"},
		{name: "empty env falls back to the host name", env: map[string]string{"KOOPLA_HUB_NAME": ""}, hostname: host, want: "build-box"},
		{name: "neither", hostname: noHost, want: "koopla-hub"},
		{name: "empty host name", hostname: func() (string, error) { return "", nil }, want: "koopla-hub"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			getenv := func(key string) string { return tt.env[key] }
			if got := defaultName(getenv, tt.hostname); got != tt.want {
				t.Errorf("defaultName() = %q, want %q", got, tt.want)
			}
		})
	}
}

// TestRunName checks the name GET /api/v1/hub serves: --name over
// $KOOPLA_HUB_NAME, and $KOOPLA_HUB_NAME without it, as the image sets.
func TestRunName(t *testing.T) {
	t.Parallel()

	env := func(key string) string {
		if key == "KOOPLA_HUB_NAME" {
			return "koopla-hub"
		}
		return ""
	}
	tests := []struct {
		name string
		args []string
		want string
	}{
		{name: "flag over env", args: []string{"--name", "hub.test"}, want: `"name":"hub.test"`},
		{name: "env without the flag", want: `"name":"koopla-hub"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			db := filepath.Join(t.TempDir(), "hub.db")
			h := launch(t, env, nil, append([]string{"--listen", "127.0.0.1:0", "--db", db}, tt.args...))
			defer h.stop(t)
			if _, _, body := h.fetch(t, "/api/v1/hub", h.token); !strings.Contains(body, tt.want) {
				t.Errorf("GET /api/v1/hub: %s, want %s", body, tt.want)
			}
		})
	}
}

// TestRunServes starts the hub on a free port, publishes a manifest with the
// operator token it printed, reads it back, checks the dashboard and the API
// are mounted apart, and stops the hub as SIGTERM would while a stream is
// open.
func TestRunServes(t *testing.T) {
	t.Parallel()

	db := filepath.Join(t.TempDir(), "hub.db")
	h := start(t, db)
	if h.token == "" {
		t.Fatal("the first start printed no operator token")
	}

	manifest := `{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`
	if code := h.request(t, http.MethodPost, "/api/v1/manifests", h.token, manifest); code != http.StatusCreated {
		t.Errorf("publish: %d, want 201", code)
	}
	if code := h.request(t, http.MethodGet, "/api/v1/apps/notes/manifests/0.1.0", h.token, ""); code != http.StatusOK {
		t.Errorf("read back: %d, want 200", code)
	}
	if code := h.request(t, http.MethodGet, "/api/v1/apps", "", ""); code != http.StatusUnauthorized {
		t.Errorf("read without a token: %d, want 401", code)
	}

	// An unknown API route keeps its JSON problem; it never reaches the
	// dashboard.
	if status, header, _ := h.fetch(t, "/api/nope", h.token); status != http.StatusNotFound || header.Get("Content-Type") != "application/problem+json" {
		t.Errorf("GET /api/nope: %d %s, want the not_found problem", status, header.Get("Content-Type"))
	}
	// A page is the dashboard's, built or not, and needs no token.
	if status, header, _ := h.fetch(t, "/apps", ""); header.Get("Content-Security-Policy") == "" {
		t.Errorf("GET /apps: %d without the dashboard's headers", status)
	}
	if _, _, body := h.fetch(t, "/api/v1/hub", h.token); !strings.Contains(body, `"name":"hub.test"`) || !strings.Contains(body, `"status":"ok"`) {
		t.Errorf("GET /api/v1/hub: %s, want the --name and a healthy store", body)
	}
	// Only a hub with --home links to a team hub (ADR-0035 §8).
	if code := h.request(t, http.MethodGet, "/api/v1/upstream", h.token, ""); code != http.StatusNotFound {
		t.Errorf("GET /api/v1/upstream without --home: %d, want 404", code)
	}

	// Shutdown must not wait for an open stream.
	stream := h.open(t, "/api/v1/stream", h.token)
	defer func() { _ = stream.Body.Close() }()
	if first, err := bufio.NewReader(stream.Body).ReadString('\n'); err != nil || !strings.HasPrefix(first, `data: {"type":"hub"`) {
		t.Fatalf("the stream's first line: %q, %v", first, err)
	}

	h.stop(t)
	if _, err := os.Stat(db); err != nil {
		t.Errorf("the database file: %v", err)
	}
}

// TestStopWithStdin: with --stop-with-stdin the hub serves while its
// standard input is open, and stops as on SIGTERM, a stream open included,
// once it closes (ADR-0036 §2). Without the flag, stdin is never read.
func TestStopWithStdin(t *testing.T) {
	t.Parallel()

	t.Run("closing stdin stops the hub", func(t *testing.T) {
		t.Parallel()
		h := startWithStdin(t, filepath.Join(t.TempDir(), "hub.db"))
		if code := h.request(t, http.MethodGet, "/api/v1/hub", h.token, ""); code != http.StatusOK {
			t.Fatalf("GET /api/v1/hub while stdin is open: %d, want 200", code)
		}
		stream := h.open(t, "/api/v1/stream", h.token)
		defer func() { _ = stream.Body.Close() }()
		if first, err := bufio.NewReader(stream.Body).ReadString('\n'); err != nil || !strings.HasPrefix(first, `data: {"type":"hub"`) {
			t.Fatalf("the stream's first line: %q, %v", first, err)
		}
		h.closeStdin(t)
	})

	// A parent that is gone before the hub listens: the hub stops as a
	// SIGTERM during its start stops it.
	t.Run("stdin at its end from the start", func(t *testing.T) {
		t.Parallel()
		args := func() []string {
			return []string{"--listen", "127.0.0.1:0", "--db", filepath.Join(t.TempDir(), "hub.db")}
		}
		terminated, cancel := context.WithCancel(t.Context())
		cancel()
		want := run(terminated, args(), noEnv, nil, io.Discard, io.Discard)

		exit := make(chan int, 1)
		go func() {
			exit <- run(t.Context(), append(args(), "--stop-with-stdin"), noEnv, strings.NewReader(""), io.Discard, io.Discard)
		}()
		select {
		case code := <-exit:
			if code != want {
				t.Errorf("run = %d, want %d, as when SIGTERM comes during the start", code, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the hub did not stop with its stdin already at its end")
		}
	})

	t.Run("without the flag", func(t *testing.T) {
		t.Parallel()
		db := filepath.Join(t.TempDir(), "hub.db")
		h := launch(t, noEnv, strings.NewReader(""), []string{"--listen", "127.0.0.1:0", "--db", db})
		defer h.stop(t)
		if code := h.request(t, http.MethodGet, "/api/v1/hub", h.token, ""); code != http.StatusOK {
			t.Errorf("GET /api/v1/hub with stdin at its end and no flag: %d, want 200", code)
		}
	})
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
	const apps = "/api/v1/apps"
	if code := second.request(t, http.MethodGet, apps, first.token, ""); code != http.StatusOK {
		t.Fatalf("the first token on the second start: %d, want 200", code)
	}

	var stdout, stderr bytes.Buffer
	if code := run(t.Context(), []string{"--db", db, "--reset-operator-token"}, noEnv, nil, &stdout, &stderr); code != 0 {
		t.Fatalf("--reset-operator-token = %d; stderr:\n%s", code, stderr.String())
	}
	fresh := operatorToken.FindStringSubmatch(stderr.String())
	if fresh == nil || fresh[1] == first.token {
		t.Fatalf("--reset-operator-token printed no new token:\n%s", stderr.String())
	}
	if code := second.request(t, http.MethodGet, apps, first.token, ""); code != http.StatusUnauthorized {
		t.Errorf("the old token on the running hub after the reset: %d, want 401", code)
	}
	if code := second.request(t, http.MethodGet, apps, fresh[1], ""); code != http.StatusOK {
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
	client *http.Client  // its own, so stop can close its idle connections
	token  string        // the operator token it printed, if any
	stderr *bytes.Buffer // what it wrote before it listened
	cancel context.CancelFunc
	exit   chan int
	// stdin is the write end of the hub's standard input, with
	// --stop-with-stdin.
	stdin *io.PipeWriter
}

// noEnv is an environment with nothing set, so a variable in the test's own
// environment never changes a default.
func noEnv(string) string { return "" }

// start runs the hub on a free port, named hub.test, with any more flags,
// and waits until it listens.
func start(t *testing.T, db string, flags ...string) *runningHub {
	t.Helper()
	return launch(t, noEnv, nil, append([]string{"--listen", "127.0.0.1:0", "--db", db, "--name", "hub.test"}, flags...))
}

// startWithStdin is start with --stop-with-stdin, and a pipe as the hub's
// standard input, which the hub's closeStdin closes.
func startWithStdin(t *testing.T, db string) *runningHub {
	t.Helper()
	stdin, w := io.Pipe()
	h := launch(t, noEnv, stdin, []string{"--listen", "127.0.0.1:0", "--db", db, "--name", "hub.test", "--stop-with-stdin"})
	h.stdin = w
	return h
}

// launch runs the hub with args, the environment getenv reads and stdin as
// its standard input, and waits until it listens.
func launch(t *testing.T, getenv func(string) string, stdin io.Reader, args []string) *runningHub {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	logs, logw := io.Pipe()
	h := &runningHub{
		client: &http.Client{Transport: &http.Transport{}},
		stderr: &bytes.Buffer{},
		cancel: cancel,
		exit:   make(chan int, 1),
	}
	go func() {
		h.exit <- run(ctx, args, getenv, stdin, io.Discard, logw)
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

// stop closes the client's idle connections, cancels the hub's context, as
// SIGTERM does, and waits for a clean exit. An idle connection the hub has
// never read a request on would hold Shutdown for Go's 5-second grace
// period, so it is closed first, and the limit is well below that.
func (h *runningHub) stop(t *testing.T) {
	t.Helper()
	h.stopBy(t, h.cancel)
}

// closeStdin stops a hub started with --stop-with-stdin as its parent does:
// it closes the hub's standard input, and waits for a clean exit as stop
// does.
func (h *runningHub) closeStdin(t *testing.T) {
	t.Helper()
	h.stopBy(t, func() { _ = h.stdin.Close() })
	h.cancel()
}

func (h *runningHub) stopBy(t *testing.T, stop func()) {
	t.Helper()
	h.client.CloseIdleConnections()
	stop()
	select {
	case code := <-h.exit:
		if code != 0 {
			t.Errorf("run returned %d after shutdown, want 0", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the hub did not shut down promptly with a stream open")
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
		code := run(t.Context(), append(strings.Fields(args), "--db", db), noEnv, nil, io.Discard, &stderr)
		if code != 1 {
			t.Errorf("run %s with a file that is not a database = %d, want 1; stderr:\n%s", args, code, stderr.String())
		}
		if !strings.Contains(stderr.String(), explains) {
			t.Errorf("run %s: stderr does not explain the failure:\n%s", args, stderr.String())
		}
	}
}

// request sends a request to the hub and returns the status.
func (h *runningHub) request(t *testing.T, method, path, token, body string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, h.base+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	return resp.StatusCode
}

// fetch GETs path and reads the whole response.
func (h *runningHub) fetch(t *testing.T, path, token string) (status int, header http.Header, body string) {
	t.Helper()
	resp := h.open(t, path, token)
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, resp.Header, string(raw)
}

// open GETs path and returns the response, its body still being written.
func (h *runningHub) open(t *testing.T, path, token string) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, h.base+path, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

// TestAllowHTTPAppsReachesTheAdapters sends a call and an audit entry to an
// http:// URL on another host (TEST-NET-1, where nothing answers) through
// the caller and the webhook sender each setting of --allow-http-apps
// builds.
func TestAllowHTTPAppsReachesTheAdapters(t *testing.T) {
	t.Parallel()

	var stderr bytes.Buffer
	run(t.Context(), []string{"--help"}, noEnv, nil, io.Discard, &stderr)
	if !strings.Contains(stderr.String(), "-allow-http-apps") {
		t.Errorf("--help does not show -allow-http-apps:\n%s", stderr.String())
	}

	to := domain.Transport{Kind: domain.TransportHTTP, URL: "http://192.0.2.1/koopla"}
	req := domain.CallRequest{ID: "call_0000000000000001", App: "a", Action: "act", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}}
	entry := domain.AuditEntry{Seq: 1, ID: "aud_01KBX8G7Q0R5T2V4W6Y8Z0A1B2", Action: domain.AuditTokenOperatorCreated, Detail: []byte(`{}`)}
	for _, allow := range []bool{false, true} {
		reach, err := newOutbound(config{allowHTTPApps: allow}, testCallKey, slog.New(slog.DiscardHandler), nil)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		_, callErr := reach.callers[domain.TransportHTTP].Send(ctx, domain.Endpoint{Transport: to}, req)
		sendErr := reach.audit.Send(ctx, to.URL, entry)
		cancel()
		for name, err := range map[string]error{"call": callErr, "audit entry": sendErr} {
			if refused := errors.Is(err, domain.ErrURLNotAllowed); refused == allow {
				t.Errorf("--allow-http-apps=%t, %s: refused = %t (%v), want %t", allow, name, refused, err, !allow)
			}
		}
	}
}

var testCallKey = domain.NewCallKey([domain.CallKeySeedBytes]byte{1}, time.Unix(1796570415, 0))

// TestCallersSign checks that the hub's key reaches the adapter: an app
// verifies the call with the key's public half.
func TestCallersSign(t *testing.T) {
	t.Parallel()

	var (
		header http.Header
		body   []byte
	)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header = r.Header.Clone()
		body, _ = io.ReadAll(r.Body)
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":"call_0000000000000001","result":null}`)
	}))
	defer app.Close()

	to := domain.Transport{Kind: domain.TransportHTTP, URL: app.URL}
	req := domain.CallRequest{ID: "call_0000000000000001", App: "notes", Action: "act", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}}
	reach, err := newOutbound(config{}, testCallKey, slog.New(slog.DiscardHandler), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reach.callers[domain.TransportHTTP].Send(t.Context(), domain.Endpoint{Transport: to}, req); err != nil {
		t.Fatalf("Send: %v", err)
	}
	keys := []callsig.PublicKey{testCallKey.Public().Key}
	if err := callsig.Verify(keys, "notes", header, body, time.Now()); err != nil {
		t.Errorf("the app can't verify the hub's call: %v", err)
	}
}

// TestCallKeyKeptAcrossStarts checks that the first start creates the call
// key, and later starts keep it, so apps keep verifying calls.
func TestCallKeyKeptAcrossStarts(t *testing.T) {
	t.Parallel()
	db := filepath.Join(t.TempDir(), "hub.db")

	first := start(t, db)
	status, _, keys := first.fetch(t, "/api/v1/call-keys", first.token)
	if status != http.StatusOK || !strings.Contains(keys, `"publicKey":"whpk_`) {
		t.Fatalf("GET /api/v1/call-keys: %d %s, want the hub's key", status, keys)
	}
	if status, _, _ := first.fetch(t, "/api/v1/call-keys", ""); status != http.StatusUnauthorized {
		t.Errorf("GET /api/v1/call-keys without a token: %d, want 401", status)
	}
	first.stop(t)

	second := start(t, db)
	defer second.stop(t)
	if _, _, again := second.fetch(t, "/api/v1/call-keys", first.token); again != keys {
		t.Errorf("the second start serves other keys:\n%s\nwant\n%s", again, keys)
	}
}

// TestShutdownDrainsCalls: a call the dispatcher has in flight when the hub
// stops gets to finish, and its delivery is recorded before the store
// closes (ADR-0013 §7).
func TestShutdownDrainsCalls(t *testing.T) {
	t.Parallel()
	for _, how := range []struct {
		name  string
		start func(t *testing.T, db string) *runningHub
		stop  func(h *runningHub, t *testing.T)
	}{
		{"SIGTERM", func(t *testing.T, db string) *runningHub { return start(t, db) }, (*runningHub).stop},
		// ADR-0036 §2: closing stdin stops the hub as SIGTERM does.
		{"stdin closed", startWithStdin, (*runningHub).closeStdin},
	} {
		t.Run(how.name, func(t *testing.T) {
			t.Parallel()
			db := filepath.Join(t.TempDir(), "hub.db")
			h := how.start(t, db)
			testShutdownDrainsCalls(t, h, db, func() { how.stop(h, t) })
		})
	}
}

func testShutdownDrainsCalls(t *testing.T, h *runningHub, db string, stop func()) {
	t.Helper()

	arrived := make(chan struct{})
	var once sync.Once
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		once.Do(func() { close(arrived) })
		time.Sleep(300 * time.Millisecond) // the hub stops meanwhile
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":"`+req.ID+`","result":{"id":"INV-1","status":"sent"}}`)
	}))
	defer app.Close()

	shop, err := fs.ReadFile(spec.Fixtures, "manifests/valid/shop.json")
	if err != nil {
		t.Fatal(err)
	}
	shopToken := h.pair(t, string(shop))
	h.pair(t, `{"koopla":"0.1","app":"invoicer","version":"1.0.0","transport":{"kind":"http","url":"`+app.URL+`"},
		"actions":{"create_invoice":{"input":{"type":"object"},"output":{"type":"object"}}}}`)
	rules := `{"commit":"main@4f2a91c","rules":[{"source":"rules/invoice-on-order.yaml",
		"rule":{"rule":"invoice-on-order","on":"shop.order.paid","call":"invoicer.create_invoice"}}]}`
	if status, body := h.call(t, http.MethodPut, "/api/v1/rules", h.token, rules); status != http.StatusOK {
		t.Fatalf("apply: %d %s", status, body)
	}
	event := `{"event":"order.paid","payload":{"order":{"id":"ord_1","lines":[{"sku":"A","quantity":1}]},
		"customer":{"email":"ana@example.com"},"total":129.9,"currency":"EUR"}}`
	status, body := h.call(t, http.MethodPost, "/api/v1/apps/shop/events", shopToken, event)
	if status != http.StatusAccepted {
		t.Fatalf("publish: %d %s", status, body)
	}
	var receipt struct {
		ID domain.EventID `json:"id"`
	}
	if err := json.Unmarshal([]byte(body), &receipt); err != nil {
		t.Fatal(err)
	}

	<-arrived
	stop()

	store, err := sqlite.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()
	err = store.View(t.Context(), func(tx core.ReadTx) error {
		_, ds, err := tx.Event(t.Context(), receipt.ID)
		if err == nil && (len(ds) != 1 || ds[0].State != domain.DeliveryDelivered) {
			t.Errorf("deliveries after the stop = %+v, want one delivered: the drain let the call finish", ds)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// pair pairs manifest with a new pairing code, and returns the app's token.
func (h *runningHub) pair(t *testing.T, manifest string) string {
	t.Helper()
	status, body := h.call(t, http.MethodPost, "/api/v1/pairing-codes", h.token, `{}`)
	var code struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal([]byte(body), &code); err != nil || status != http.StatusCreated {
		t.Fatalf("create a pairing code: %d %s", status, body)
	}
	status, body = h.call(t, http.MethodPost, "/api/v1/pairings", "", `{"code":"`+code.Code+`","manifest":`+manifest+`}`)
	var paired struct {
		Secret string `json:"secret"`
	}
	if err := json.Unmarshal([]byte(body), &paired); err != nil || status != http.StatusCreated {
		t.Fatalf("pair: %d %s", status, body)
	}
	return paired.Secret
}

// call sends body to path, and returns the status and the response body.
func (h *runningHub) call(t *testing.T, method, path, token, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, h.base+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, string(raw)
}

// TestAuditWebhookStreams: the running hub sends each new entry to the
// webhook, in order and signed with its call key, starting from the entry
// that enabled it, and its log verifies (ADR-0019 §5, §8).
func TestAuditWebhookStreams(t *testing.T) {
	t.Parallel()
	h := start(t, filepath.Join(t.TempDir(), "hub.db"))
	defer h.stop(t)

	type received struct {
		header http.Header
		body   []byte
	}
	messages := make(chan received, 10)
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		messages <- received{header: r.Header.Clone(), body: body}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer receiver.Close()

	_, _, keysBody := h.fetch(t, "/api/v1/call-keys", h.token)
	var keys struct {
		Keys []struct {
			PublicKey string `json:"publicKey"`
		} `json:"keys"`
	}
	if err := json.Unmarshal([]byte(keysBody), &keys); err != nil || len(keys.Keys) == 0 {
		t.Fatalf("call keys: %v %s", err, keysBody)
	}
	public, err := callsig.ParsePublicKey(keys.Keys[0].PublicKey)
	if err != nil {
		t.Fatal(err)
	}

	if status, body := h.call(t, http.MethodPut, "/api/v1/audit/webhook", h.token, `{"url":"`+receiver.URL+`/koopla","enabled":true}`); status != http.StatusOK {
		t.Fatalf("enable the webhook: %d %s", status, body)
	}
	if status, body := h.call(t, http.MethodPost, "/api/v1/pairing-codes", h.token, `{}`); status != http.StatusCreated {
		t.Fatalf("create a pairing code: %d %s", status, body)
	}
	for i, want := range []string{"settings.changed", "token.code_created"} {
		var m received
		select {
		case m = <-messages:
		case <-time.After(5 * time.Second):
			t.Fatalf("message %d (%s) never arrived", i+1, want)
		}
		if err := callsig.Verify([]callsig.PublicKey{public}, domain.AuditWebhookEndpoint, m.header, m.body, time.Now()); err != nil {
			t.Errorf("message %d: the signature doesn't verify: %v", i+1, err)
		}
		var msg struct {
			Data struct {
				Seq    int64  `json:"seq"`
				Action string `json:"action"`
			} `json:"data"`
		}
		if err := json.Unmarshal(m.body, &msg); err != nil || msg.Data.Action != want || msg.Data.Seq != int64(i+2) {
			t.Errorf("message %d = %s, want %s as entry %d (after the operator token's)", i+1, m.body, want, i+2)
		}
	}
	if status, _, body := h.fetch(t, "/api/v1/audit/verify", h.token); status != http.StatusOK || !strings.Contains(body, `"intact":true`) {
		t.Errorf("verify: %d %s, want an intact log", status, body)
	}
}
