package mcp_test

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

// The adapter is core's Caller for mcp apps and its MCPServers.
var (
	_ core.Caller     = (*mcp.Adapter)(nil)
	_ core.MCPServers = (*mcp.Adapter)(nil)
)

// revisions are the protocol generations the SDK's server lets a test
// choose (ADR-0025 §9): a stateless server speaks 2026-07-28, and a
// stateful one makes the client fall back to a 2025-11-25 session.
var revisions = []struct {
	name      string
	stateless bool
}{
	{"2026-07-28 stateless", true},
	{"2025-11-25 session", false},
}

// serveHTTP serves srv over streamable HTTP, through wrap when it isn't
// nil.
func serveHTTP(t *testing.T, srv *sdk.Server, stateless bool, wrap func(http.Handler) http.Handler) *httptest.Server {
	t.Helper()
	var h http.Handler = sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return srv },
		&sdk.StreamableHTTPOptions{Stateless: stateless})
	if wrap != nil {
		h = wrap(h)
	}
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	return ts
}

// changes records what the adapter reports to OnChange.
type changes struct {
	ch chan domain.AppID
}

func newChanges() *changes { return &changes{ch: make(chan domain.AppID, 64)} }

func (c *changes) record(app domain.AppID) { c.ch <- app }

// next waits for the next change.
func (c *changes) next(t *testing.T, within time.Duration) domain.AppID {
	t.Helper()
	select {
	case app := <-c.ch:
		return app
	case <-time.After(within):
		t.Fatalf("no change reported within %s", within)
		return ""
	}
}

// none checks that no change comes for d.
func (c *changes) none(t *testing.T, d time.Duration) {
	t.Helper()
	select {
	case app := <-c.ch:
		t.Fatalf("change reported for %s, want none", app)
	case <-time.After(d):
	}
}

// newAdapter returns an adapter with fast timing, closed when the test ends.
func newAdapter(t *testing.T, opts mcp.Options) *mcp.Adapter {
	t.Helper()
	a, err := mcp.New(opts)
	if err != nil {
		t.Fatal(err)
	}
	mcp.SetTiming(a, nil, nil, 200*time.Millisecond, 50*time.Millisecond)
	t.Cleanup(func() { _ = a.Close() })
	return a
}

// logs records every log record, at every level.
type logs struct {
	mu      sync.Mutex
	records []slog.Record
}

func (l *logs) logger() *slog.Logger { return slog.New(&logHandler{logs: l}) }

// find returns the records with msg.
func (l *logs) find(msg string) []slog.Record {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.DeleteFunc(slices.Clone(l.records), func(r slog.Record) bool { return r.Message != msg })
}

type logHandler struct {
	logs  *logs
	attrs []slog.Attr
}

func (h *logHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h *logHandler) Handle(_ context.Context, r slog.Record) error {
	r = r.Clone()
	r.AddAttrs(h.attrs...)
	h.logs.mu.Lock()
	defer h.logs.mu.Unlock()
	h.logs.records = append(h.logs.records, r)
	return nil
}

func (h *logHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &logHandler{logs: h.logs, attrs: append(slices.Clone(h.attrs), attrs...)}
}

func (h *logHandler) WithGroup(string) slog.Handler { return h }

// attr returns a record's attribute.
func attr(r slog.Record, key string) slog.Value {
	var v slog.Value
	r.Attrs(func(a slog.Attr) bool {
		if a.Key == key {
			v = a.Value
			return false
		}
		return true
	})
	return v
}

// call is a first attempt of a call to app's action.
func call(app domain.AppID, action, params string) domain.CallRequest {
	return domain.CallRequest{
		ID:     "call_00000000000000000000000000000001",
		App:    app,
		Action: action,
		Params: []byte(params),
		Meta:   domain.CallMeta{Attempt: 1},
	}
}
