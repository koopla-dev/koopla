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
	env := newEnv(t, func(s core.Store) core.Store { return switchableStore{Store: s, fail: &fail} })
	fail.Store(true)
	env.monitor.Check(t.Context())

	checkGolden(t, "hub-degraded", "Hub", do(env.handler, get("/api/v1/hub")))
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

func openStream(t *testing.T, handler http.Handler) *stream {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/stream", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })

	s := &stream{t: t, resp: resp, lines: make(chan string)}
	go func() {
		defer close(s.lines)
		sc := bufio.NewScanner(resp.Body)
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

const hubMessage = `{"type":"hub","hub":{"name":"hub.local","version":"0.1.0","health":{"status":"ok","checks":[{"name":"store","status":"ok"}]}}}`

func TestStreamStartsWithTheHub(t *testing.T) {
	t.Parallel()
	s := openStream(t, newEnv(t, nil).handler)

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
	env := newEnv(t, nil)
	s := openStream(t, env.handler)
	s.data() // the hub

	if rec := do(env.handler, post("/api/v1/manifests", string(fixture(t, "manifests/valid/minimal.json")))); rec.Code != http.StatusCreated {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	if diff := cmp.Diff(`{"type":"invalidate","topics":["apps"]}`, s.data()); diff != "" {
		t.Errorf("after a publish (-want +got):\n%s", diff)
	}

	env.feed.Publish(core.TopicHub)
	if diff := cmp.Diff(hubMessage, s.data()); diff != "" {
		t.Errorf("after the health changed (-want +got):\n%s", diff)
	}
}

func TestStreamKeepAlive(t *testing.T) {
	t.Parallel()
	env := newEnv(t, nil)
	handler := httpapi.New(httpapi.Config{
		Registry:  core.NewRegistry(failingStore{}, env.feed, env.clock.Now),
		Feed:      env.feed,
		Monitor:   env.monitor,
		Name:      "hub.local",
		Version:   "0.1.0",
		KeepAlive: 10 * time.Millisecond,
		Log:       slog.New(slog.DiscardHandler),
	})
	s := openStream(t, handler)
	s.data()

	for range 2 {
		if got := s.next(); got != ": keep-alive" {
			t.Fatalf("got %q, want a keep-alive comment", got)
		}
	}
}

func TestStreamEndsWhenTheFeedCloses(t *testing.T) {
	t.Parallel()
	env := newEnv(t, nil)
	s := openStream(t, env.handler)
	s.data()

	env.feed.Close()
	if got := s.line(); got != "" {
		t.Errorf("got %q after the feed closed, want the end of the stream", got)
	}
}

func TestStreamOnlyAnswersGet(t *testing.T) {
	t.Parallel()
	rec := do(newEnv(t, nil).handler, request{method: http.MethodPost, path: "/api/v1/stream", contentType: "application/json"})
	if rec.Code != http.StatusNotFound || rec.Header().Get("Content-Type") != "application/problem+json" {
		t.Errorf("POST /api/v1/stream: %d %s, want the not_found problem", rec.Code, rec.Header().Get("Content-Type"))
	}
}
