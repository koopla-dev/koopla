package httpapi_test

import (
	"bufio"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/spec/validate"
)

// TestGoldenHubDegraded pins GET /api/v1/hub while the store check fails.
func TestGoldenHubDegraded(t *testing.T) {
	t.Parallel()

	var fail atomic.Bool
	env := newEnvWith(t, func(s core.Store) core.Store { return switchableStore{Store: s, fail: &fail} })
	fail.Store(true)
	env.monitor.Check(t.Context())

	checkGolden(t, "hub-degraded", "Hub", env.do(get("/api/v1/hub").as(env.operator)))
}

// switchableStore fails every read while fail is set.
type switchableStore struct {
	core.Store
	fail *atomic.Bool
}

func (s switchableStore) View(ctx context.Context, fn func(core.ReadTx) error) error {
	if s.fail.Load() {
		return errDisk
	}
	return s.Store.View(ctx, fn)
}

// stream is an open GET /api/v1/stream, read one line at a time.
type stream struct {
	t     *testing.T
	resp  *http.Response
	lines chan string
}

// openStream opens the stream with the bearer token secret.
func openStream(t *testing.T, handler http.Handler, secret string) *stream {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/stream", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })

	s := &stream{t: t, resp: resp, lines: make(chan string)}
	go func() {
		defer close(s.lines)
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(nil, 1<<20) // an activity message of 200 rows is past the default 64 KiB
		for sc.Scan() {
			select {
			case s.lines <- sc.Text():
			case <-ctx.Done():
				return
			}
		}
	}()
	return s
}

// next returns the next message: a data: line or a comment, with the blank
// line after it consumed. It returns "" when the stream has ended.
func (s *stream) next() string {
	s.t.Helper()
	line := s.line()
	if line == "" {
		return ""
	}
	if blank := s.line(); blank != "" {
		s.t.Fatalf("message %q is followed by %q, not a blank line", line, blank)
	}
	return line
}

func (s *stream) line() string {
	s.t.Helper()
	select {
	case line, ok := <-s.lines:
		if !ok {
			return ""
		}
		return line
	case <-time.After(5 * time.Second):
		s.t.Fatal("the stream sent nothing for 5 seconds")
		return ""
	}
}

// data returns the next message's JSON, checked against StreamMessage.
func (s *stream) data() string {
	s.t.Helper()
	msg := s.next()
	body, ok := strings.CutPrefix(msg, "data: ")
	if !ok {
		s.t.Fatalf("got %q, want a data: line", msg)
	}
	if err := validate.HubAPI("StreamMessage", []byte(body)); err != nil {
		s.t.Errorf("%s is not a StreamMessage: %v", body, err)
	}
	return body
}

const hubMessage = `{"type":"hub","hub":{"name":"hub.local","version":"0.1.0","health":{"status":"ok","checks":[{"name":"store","status":"ok"}]},"you":{"kind":"operator","role":"owner","member":null}}}`

func TestStreamStartsWithTheHub(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	s := openStream(t, env.handler, env.operator)

	want := http.Header{
		"Content-Type":      {"text/event-stream"},
		"Cache-Control":     {"no-store"},
		"X-Accel-Buffering": {"no"},
	}
	for name := range want {
		if diff := cmp.Diff(want[name], s.resp.Header.Values(name)); diff != "" {
			t.Errorf("%s (-want +got):\n%s", name, diff)
		}
	}
	if s.resp.StatusCode != http.StatusOK {
		t.Errorf("status %d, want 200", s.resp.StatusCode)
	}
	if diff := cmp.Diff(hubMessage, s.data()); diff != "" {
		t.Errorf("first message (-want +got):\n%s", diff)
	}
}

func TestStreamSendsChanges(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	s := openStream(t, env.handler, env.operator)
	s.data() // the hub

	env.publish(t, string(fixture(t, "manifests/valid/minimal.json")))
	if diff := cmp.Diff(`{"type":"invalidate","topics":["apps","audit"]}`, s.data()); diff != "" {
		t.Errorf("after a publish (-want +got):\n%s", diff)
	}

	env.feed.Publish(core.TopicHub)
	if diff := cmp.Diff(hubMessage, s.data()); diff != "" {
		t.Errorf("after the health changed (-want +got):\n%s", diff)
	}
}

func TestStreamKeepAlive(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	handler := httpapi.New(httpapi.Config{
		Registry:  core.NewRegistry(failingStore{}, env.feed, env.clock.Now, &counterRandom{}, core.Hooks{}),
		Access:    env.access,
		Feed:      env.feed,
		Monitor:   env.monitor,
		Settings:  testSettings(t),
		Version:   "0.1.0",
		KeepAlive: 10 * time.Millisecond,
		Log:       slog.New(slog.DiscardHandler),
	})
	s := openStream(t, handler, env.operator)
	s.data()

	for range 2 {
		if got := s.next(); got != ": keep-alive" {
			t.Fatalf("got %q, want a keep-alive comment", got)
		}
	}
}

func TestStreamEndsWhenTheFeedCloses(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	s := openStream(t, env.handler, env.operator)
	s.data()

	env.feed.Close()
	if got := s.line(); got != "" {
		t.Errorf("got %q after the feed closed, want the end of the stream", got)
	}
}

// TestStreamEndsWhenTheCredentialStopsWorking checks ADR-0007 §7: an open
// stream re-authenticates and closes once its credential is revoked, here by
// a reset of the operator token, so the dashboard goes back to sign-in.
func TestStreamEndsWhenTheCredentialStopsWorking(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	handler := httpapi.New(httpapi.Config{
		Registry:       core.NewRegistry(failingStore{}, env.feed, env.clock.Now, &counterRandom{}, core.Hooks{}),
		Access:         env.access,
		Feed:           env.feed,
		Monitor:        env.monitor,
		Settings:       testSettings(t),
		Version:        "0.1.0",
		KeepAlive:      time.Hour,
		Reauthenticate: 10 * time.Millisecond,
		Log:            slog.New(slog.DiscardHandler),
	})
	s := openStream(t, handler, env.operator)
	s.data()

	// A stream whose credential still works stays open.
	stillOpen := time.After(50 * time.Millisecond)
	select {
	case line, ok := <-s.lines:
		t.Fatalf("got %q (open %t) while the credential works, want nothing", line, ok)
	case <-stillOpen:
	}

	if _, err := env.access.ResetOperator(t.Context()); err != nil {
		t.Fatal(err)
	}
	// The reset's audit entry may be announced before the stream rechecks
	// its credential.
	got := s.line()
	if got == `data: {"type":"invalidate","topics":["audit"]}` {
		s.line() // the blank line after it
		got = s.line()
	}
	if got != "" {
		t.Errorf("got %q after the reset, want the end of the stream", got)
	}
}

func TestStreamOnlyAnswersGet(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	rec := env.do(request{method: http.MethodPost, path: "/api/v1/stream", contentType: "application/json"}.as(env.operator))
	if rec.Code != http.StatusNotFound || rec.Header().Get("Content-Type") != "application/problem+json" {
		t.Errorf("POST /api/v1/stream: %d %s, want the not_found problem", rec.Code, rec.Header().Get("Content-Type"))
	}
}

// TestHubAndStreamAreForTheOperator checks that the hub's health and the
// stream are operator reads, like the app list (ADR-0008 §3).
func TestHubAndStreamAreForTheOperator(t *testing.T) {
	t.Parallel()
	env := newEnv(t)
	code, _ := env.createCode(t)
	app := env.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret
	session := env.signIn(t)

	for _, path := range []string{"/api/v1/hub", "/api/v1/stream"} {
		if rec := env.do(get(path)); rec.Code != http.StatusUnauthorized {
			t.Errorf("GET %s with no credential: %d, want 401", path, rec.Code)
		}
		if rec := env.do(get(path).as(app)); rec.Code != http.StatusForbidden {
			t.Errorf("GET %s with an app token: %d, want 403", path, rec.Code)
		}
	}
	// The dashboard signs in with a session cookie.
	if rec := env.do(request{method: http.MethodGet, path: "/api/v1/hub", cookie: session}); rec.Code != http.StatusOK {
		t.Errorf("GET /api/v1/hub with a session: %d %s, want 200", rec.Code, rec.Body)
	}
}
