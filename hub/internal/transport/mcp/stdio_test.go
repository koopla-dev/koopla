package mcp_test

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

var stdio = domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP}}

// stdioServer declares this test binary as app's stdio server, in mode.
func stdioServer(t *testing.T, app domain.AppID, mode string, env map[string]string) domain.MCPServer {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	all := map[string]string{serverModeEnv: mode}
	for k, v := range env {
		all[k] = v
	}
	return domain.MCPServer{App: app, Command: exe, Env: all, Cwd: t.TempDir()}
}

// running is an adapter whose Run runs until the test ends, or stop.
type running struct {
	*mcp.Adapter
	changes *changes
	logs    *logs
	stop    func()
	done    chan struct{}
}

func runStdio(t *testing.T, servers []domain.MCPServer, setup func(*mcp.Adapter)) *running {
	t.Helper()
	r := &running{changes: newChanges(), logs: &logs{}, done: make(chan struct{})}
	r.Adapter = newAdapter(t, mcp.Options{Servers: servers, OnChange: r.changes.record, Log: r.logs.logger()})
	if setup != nil {
		setup(r.Adapter)
	}
	ctx, cancel := context.WithCancel(context.Background())
	r.stop = func() {
		cancel()
		<-r.done
	}
	go func() {
		defer close(r.done)
		if err := r.Run(ctx); err != nil {
			t.Errorf("Run: %v", err)
		}
	}()
	t.Cleanup(r.stop)
	return r
}

// started waits for the mailer-local server to start and connect.
func (r *running) started(t *testing.T) {
	t.Helper()
	if got := r.changes.next(t, 10*time.Second); got != "mailer-local" {
		t.Fatalf("OnChange(%s), want mailer-local", got)
	}
}

func TestStdioServes(t *testing.T) {
	t.Parallel()
	r := runStdio(t, []domain.MCPServer{stdioServer(t, "mailer-local", modeServe, nil)}, nil)
	r.started(t)

	tools, err := r.ListTools(t.Context(), "mailer-local", stdio)
	if err != nil || len(tools) == 0 {
		t.Fatalf("ListTools = %d tools, %v", len(tools), err)
	}
	got, err := r.Send(t.Context(), stdio, call("mailer-local", "send_email", `{"to":"ada@example.com"}`))
	if err != nil || got.Error != nil || !jsonEqual(got.Result, `{"content":[{"type":"text","text":"sent to ada@example.com"}]}`) {
		t.Errorf("send_email = %+v, %v", got, err)
	}
	if got, err = r.Send(t.Context(), stdio, call("mailer-local", "fail", `{}`)); err != nil || got.Error == nil || got.Error.Code != -32603 {
		t.Errorf("fail = %+v, %v, want -32603", got, err)
	}
	if got, err = r.Send(t.Context(), stdio, call("mailer-local", "rpc_error", `{}`)); err != nil || got.Error == nil || got.Error.Code != 4009 {
		t.Errorf("rpc_error = %+v, %v, want 4009", got, err)
	}
	req := call("mailer-local", "echo_meta", `{}`)
	req.Meta.Rule = "receipt-on-order-local"
	if got, err = r.Send(t.Context(), stdio, req); err != nil ||
		!jsonEqual(got.Result, `{"call":{"id":"call_00000000000000000000000000000001","attempt":1,"rule":"receipt-on-order-local"}}`) {
		t.Errorf("echo_meta = %s, %v", got.Result, err)
	}

	// tools/list_changed reaches OnChange over stdio too.
	if _, err := r.Send(t.Context(), stdio, call("mailer-local", "remove_email", `{}`)); err != nil {
		t.Fatal(err)
	}
	if app := r.changes.next(t, 5*time.Second); app != "mailer-local" {
		t.Errorf("OnChange(%s), want mailer-local", app)
	}
}

func TestStdioNotDeclared(t *testing.T) {
	t.Parallel()
	a := newAdapter(t, mcp.Options{})
	if _, err := a.ListTools(t.Context(), "mailer-local", stdio); !errors.Is(err, domain.ErrNotServing) {
		t.Errorf("ListTools = %v, want ErrNotServing", err)
	}
	if _, err := a.Send(t.Context(), stdio, call("mailer-local", "send_email", `{}`)); !errors.Is(err, domain.ErrNotServing) {
		t.Errorf("Send = %v, want ErrNotServing", err)
	}
	if a.Runs("mailer-local") || len(a.Configured()) != 0 {
		t.Error("an adapter with no servers runs one")
	}
}

func TestStdioNotRunning(t *testing.T) {
	t.Parallel()
	a := newAdapter(t, mcp.Options{Servers: []domain.MCPServer{
		stdioServer(t, "mailer-local", modeServe, nil),
		stdioServer(t, "archive", modeServe, nil),
	}})
	if !a.Runs("mailer-local") || !slices.Equal(a.Configured(), []domain.AppID{"archive", "mailer-local"}) {
		t.Errorf("Runs and Configured = %t, %v", a.Runs("mailer-local"), a.Configured())
	}

	_, err := a.ListTools(t.Context(), "mailer-local", stdio)
	var list *domain.MCPUnreachableError
	if !errors.As(err, &list) || list.Reason != domain.MCPNotRunning {
		t.Errorf("ListTools = %v, want not_running", err)
	}
	_, err = a.Send(t.Context(), stdio, call("mailer-local", "send_email", `{}`))
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) {
		t.Errorf("Send = %v, want *domain.UnreachableError", err)
	}
}

// TestStdioEnvironment: the server gets the allowlisted variables, the
// entry's env and its cwd, and nothing else from the hub. Not parallel: it
// sets the hub's environment.
func TestStdioEnvironment(t *testing.T) {
	t.Setenv("KOOPLA_TEST_SECRET", "kpl_live_secret")
	t.Setenv("LANG", "C.UTF-8")
	server := stdioServer(t, "mailer-local", modeServe, map[string]string{"MAILER_OUTBOX": "/var/lib/mailer/outbox.jsonl"})
	r := runStdio(t, []domain.MCPServer{server}, nil)
	r.started(t)

	got, err := r.Send(t.Context(), stdio, call("mailer-local", "environ", `{}`))
	if err != nil || got.Error != nil {
		t.Fatalf("environ = %+v, %v", got, err)
	}
	var out struct {
		Env map[string]string
		Cwd string
	}
	if err := json.Unmarshal(got.Result, &out); err != nil {
		t.Fatal(err)
	}
	allowed := []string{"PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "LANG", "LC_ALL", "MAILER_OUTBOX", serverModeEnv}
	for name := range out.Env {
		if !slices.Contains(allowed, name) {
			t.Errorf("the server got %s from the hub", name)
		}
	}
	if out.Env["LANG"] != "C.UTF-8" || out.Env["MAILER_OUTBOX"] != "/var/lib/mailer/outbox.jsonl" {
		t.Errorf("env = %v, want LANG and MAILER_OUTBOX", out.Env)
	}
	wantCwd, _ := filepath.EvalSymlinks(server.Cwd)
	if gotCwd, _ := filepath.EvalSymlinks(out.Cwd); gotCwd != wantCwd {
		t.Errorf("cwd = %s, want %s", out.Cwd, server.Cwd)
	}
}

func TestEnvironment(t *testing.T) {
	t.Parallel()
	hub := map[string]string{"PATH": "/usr/bin", "HOME": "/home/hub", "AWS_SECRET_ACCESS_KEY": "x", "SystemRoot": `C:\Windows`}
	lookup := func(name string) (string, bool) {
		v, ok := hub[name]
		return v, ok
	}
	got := mcp.Environment("linux", lookup, map[string]string{"HOME": "/opt/mailer", "MAILER_OUTBOX": "/tmp/o"})
	want := []string{"HOME=/opt/mailer", "MAILER_OUTBOX=/tmp/o", "PATH=/usr/bin"}
	if !slices.Equal(got, want) {
		t.Errorf("environment on linux = %v, want %v", got, want)
	}
	hub["SYSTEMROOT"] = `C:\Windows`
	got = mcp.Environment("windows", lookup, nil)
	want = []string{`PATH=/usr/bin`, `SYSTEMROOT=C:\Windows`}
	if !slices.Equal(got, want) {
		t.Errorf("environment on windows = %v, want %v", got, want)
	}
}

// TestStdioCrashMidCall: a server that exits after the request was written
// is a bad response, its stderr is logged and kept, and it is started again.
func TestStdioCrashMidCall(t *testing.T) {
	t.Parallel()
	r := runStdio(t, []domain.MCPServer{stdioServer(t, "mailer-local", modeServe, nil)}, func(a *mcp.Adapter) {
		mcp.SetTiming(a, nil, func(context.Context, time.Duration) error { return nil }, 200*time.Millisecond, 50*time.Millisecond)
	})
	r.started(t)

	_, err := r.Send(t.Context(), stdio, call("mailer-local", "crash", `{}`))
	var bad *domain.BadResponseError
	if !errors.As(err, &bad) || bad.Reason != "the server exited before it answered" {
		t.Fatalf("Send(crash) = %v, want a bad response", err)
	}
	r.started(t) // started again
	if got, err := r.Send(t.Context(), stdio, call("mailer-local", "send_email", `{"to":"a@b.c"}`)); err != nil || got.Error != nil {
		t.Errorf("Send after the restart = %+v, %v", got, err)
	}

	exits := r.logs.find("an MCP server exited")
	if len(exits) != 1 {
		t.Fatalf("logged %d unasked exits, want 1", len(exits))
	}
	if exits[0].Level != slog.LevelWarn || attr(exits[0], "status").String() != "exit status 3" {
		t.Errorf("exit logged at %s with status %q", exits[0].Level, attr(exits[0], "status"))
	}
	tail, _ := attr(exits[0], "stderr").Any().([]string)
	if len(tail) != 50 || tail[0] != "line 11" || tail[49] != strings.Repeat("x", 1024) {
		t.Errorf("stderr tail has %d lines, from %.20q to %.20q, want 50 from line 11 to 1 KiB of x", len(tail), first(tail), last(tail))
	}
	lines := r.logs.find("mcp server stderr")
	if len(lines) < 61 || attr(lines[0], "app").String() != "mailer-local" {
		t.Errorf("logged %d stderr lines, want each at Debug with the app", len(lines))
	}
}

// fakeSleeps records the restart delays without waiting, and ends Run
// after n.
type fakeSleeps struct {
	mu     sync.Mutex
	delays []time.Duration
	n      int
}

func (f *fakeSleeps) record(_ context.Context, d time.Duration) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.delays = append(f.delays, d)
	if len(f.delays) == f.n {
		return context.Canceled
	}
	return nil
}

func (f *fakeSleeps) got() []time.Duration {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.delays)
}

func TestStdioRestartBackoff(t *testing.T) {
	t.Parallel()
	sleeps := &fakeSleeps{n: 9}
	r := runStdio(t, []domain.MCPServer{stdioServer(t, "mailer-local", modeExit, nil)}, func(a *mcp.Adapter) {
		mcp.SetTiming(a, nil, sleeps.record, 200*time.Millisecond, 50*time.Millisecond)
	})
	waitDone(t, r)

	s := time.Second
	want := []time.Duration{s, 2 * s, 4 * s, 8 * s, 16 * s, 32 * s, 60 * s, 60 * s, 60 * s}
	if got := sleeps.got(); !slices.Equal(got, want) {
		t.Errorf("restart delays = %v, want %v", got, want)
	}
	failed := r.logs.find("an MCP server didn't connect")
	if len(failed) == 0 || !slices.Contains(stringsOf(attr(failed[0], "stderr")), "mailer: no outbox configured") {
		t.Errorf("a server that exits at start isn't logged with its stderr: %v", failed)
	}
}

func TestStdioRestartBackoffResets(t *testing.T) {
	t.Parallel()
	// Each process seems to run for 61 s, so each delay starts over at 1 s.
	var mu sync.Mutex
	clock := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	now := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		clock = clock.Add(61 * time.Second)
		return clock
	}
	sleeps := &fakeSleeps{n: 4}
	r := runStdio(t, []domain.MCPServer{stdioServer(t, "mailer-local", modeExit, nil)}, func(a *mcp.Adapter) {
		mcp.SetTiming(a, now, sleeps.record, 200*time.Millisecond, 50*time.Millisecond)
	})
	waitDone(t, r)

	want := []time.Duration{time.Second, time.Second, time.Second, time.Second}
	if got := sleeps.got(); !slices.Equal(got, want) {
		t.Errorf("restart delays = %v, want %v", got, want)
	}
}

// TestStdioShutdownOrder: stopping closes stdin, then sends SIGTERM, then
// kills a server that ignores both, a grace period apart.
func TestStdioShutdownOrder(t *testing.T) {
	t.Parallel()
	const grace = 300 * time.Millisecond
	r := runStdio(t, []domain.MCPServer{stdioServer(t, "mailer-local", modeStubborn, nil)}, func(a *mcp.Adapter) {
		mcp.SetTiming(a, nil, nil, grace, 50*time.Millisecond)
	})
	r.started(t)

	start := time.Now()
	r.stop()
	if elapsed := time.Since(start); elapsed < 2*grace || elapsed > 10*grace {
		t.Errorf("stopping took %s, want about %s", elapsed, 2*grace)
	}
	var lines []string
	for _, rec := range r.logs.find("mcp server stderr") {
		lines = append(lines, attr(rec, "line").String())
	}
	stdinAt := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "stdin closed") })
	termAt := slices.Index(lines, "got SIGTERM")
	if stdinAt < 0 || termAt < stdinAt {
		t.Errorf("stderr = %q, want stdin closed, then SIGTERM", lines)
	}
	stopped := r.logs.find("an MCP server stopped")
	if len(stopped) != 1 || attr(stopped[0], "status").String() != "signal: killed" {
		t.Errorf("stopped = %v, want one, killed", stopped)
	}
	if exits := r.logs.find("an MCP server exited"); len(exits) != 0 {
		t.Errorf("a stop the hub asked for is logged as an unasked exit: %v", exits)
	}
}

func TestRunTwice(t *testing.T) {
	t.Parallel()
	a := newAdapter(t, mcp.Options{})
	if err := a.Run(t.Context()); err != nil {
		t.Fatalf("Run with no servers = %v", err)
	}
	if err := a.Run(t.Context()); !errors.Is(err, mcp.ErrAlreadyRunning) {
		t.Errorf("a second Run = %v, want ErrAlreadyRunning", err)
	}
}

func waitDone(t *testing.T, r *running) {
	t.Helper()
	select {
	case <-r.done:
	case <-time.After(30 * time.Second):
		t.Fatal("Run didn't end")
	}
}

func stringsOf(v any) []string {
	if sv, ok := v.(interface{ Any() any }); ok {
		v = sv.Any()
	}
	s, _ := v.([]string)
	return s
}

func first(s []string) string {
	if len(s) == 0 {
		return ""
	}
	return s[0]
}

func last(s []string) string {
	if len(s) == 0 {
		return ""
	}
	return s[len(s)-1]
}
