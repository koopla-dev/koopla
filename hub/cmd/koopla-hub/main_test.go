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
	host, err := os.Hostname()
	if err != nil {
		host = "koopla-hub"
	}
	for _, want := range []string{
		`-listen string`, `(default "127.0.0.1:7400")`,
		`-db string`, `(default "koopla-hub.db")`,
		`-name string`, `(default "` + host + `")`,
	} {
		if !strings.Contains(stderr.String(), want) {
			t.Errorf("--help does not show %s:\n%s", want, stderr.String())
		}
	}
}

// TestRunServes starts the hub on a free port, publishes a manifest, reads
// it back, checks the dashboard and the API are mounted apart, and stops the
// hub as SIGTERM would while a stream is open.
func TestRunServes(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	db := filepath.Join(t.TempDir(), "hub.db")
	logs, logw := io.Pipe()
	exit := make(chan int, 1)
	go func() {
		exit <- run(ctx, []string{"--listen", "127.0.0.1:0", "--db", db, "--name", "hub.test"}, io.Discard, logw)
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

	// An unknown API route keeps its JSON problem; it never reaches the
	// dashboard.
	if status, header, _ := fetch(t, base+"/api/nope"); status != http.StatusNotFound || header.Get("Content-Type") != "application/problem+json" {
		t.Errorf("GET /api/nope: %d %s, want the not_found problem", status, header.Get("Content-Type"))
	}
	// A page is the dashboard's, built or not.
	if status, header, _ := fetch(t, base+"/apps"); header.Get("Content-Security-Policy") == "" {
		t.Errorf("GET /apps: %d without the dashboard's headers", status)
	}
	if _, _, body := fetch(t, base+"/api/v1/hub"); !strings.Contains(body, `"name":"hub.test"`) || !strings.Contains(body, `"status":"ok"`) {
		t.Errorf("GET /api/v1/hub: %s, want the --name and a healthy store", body)
	}

	// Shutdown must not wait for an open stream.
	stream := openStream(t, base+"/api/v1/stream")
	defer func() { _ = stream.Close() }()
	if first, err := bufio.NewReader(stream).ReadString('\n'); err != nil || !strings.HasPrefix(first, `data: {"type":"hub"`) {
		t.Fatalf("the stream's first line: %q, %v", first, err)
	}

	cancel()
	select {
	case code := <-exit:
		if code != 0 {
			t.Errorf("run returned %d after shutdown, want 0", code)
		}
	case <-time.After(shutdownTimeout / 2):
		t.Fatal("the hub did not shut down promptly with a stream open")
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

// fetch GETs url and reads the whole response.
func fetch(t *testing.T, url string) (status int, header http.Header, body string) {
	t.Helper()
	resp := openRequest(t, url)
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, resp.Header, string(raw)
}

// openStream GETs url and returns the body, still being written.
func openStream(t *testing.T, url string) io.ReadCloser {
	t.Helper()
	return openRequest(t, url).Body
}

func openRequest(t *testing.T, url string) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, url, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}
