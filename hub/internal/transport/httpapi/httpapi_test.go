package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

var update = flag.Bool("update", false, "rewrite the golden files in testdata/")

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

type request struct {
	method, path, contentType, body string
}

func post(path, body string) request {
	return request{method: http.MethodPost, path: path, contentType: "application/json", body: body}
}

func get(path string) request { return request{method: http.MethodGet, path: path} }

// TestGolden pins each endpoint's status, headers and body, and every error
// of ADR-0005 §6, to testdata/<name>.golden. Run with -update to rewrite them
// after a deliberate change, and review the diff.
func TestGolden(t *testing.T) {
	t.Parallel()

	invoicer := string(fixture(t, "manifests/valid/invoicer.json"))
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	invoicer110 := strings.Replace(invoicer, `"1.2.0"`, `"1.1.0"`, 1)
	invoicerChanged := strings.Replace(invoicer, `"Create and send an invoice"`, `"Create an invoice"`, 1)
	invalid := invalidDocument(t, "manifests/invalid/action-unknown-field.json")

	tests := []struct {
		name  string
		setup []string // manifests published first, a minute apart
		req   request
		body  string // the hub-api.schema.json definition of a 2xx body
	}{
		{name: "publish-created", req: post("/api/v1/manifests", invoicer), body: "ManifestSummary"},
		{name: "publish-republish", setup: []string{invoicer}, req: post("/api/v1/manifests", invoicer), body: "ManifestSummary"},
		{name: "publish-version-conflict", setup: []string{invoicer}, req: post("/api/v1/manifests", invoicerChanged)},
		{name: "publish-manifest-invalid", req: post("/api/v1/manifests", invalid)},
		{name: "publish-not-json", req: post("/api/v1/manifests", `{"koopla":`)},
		{name: "publish-unsupported-media-type", req: request{method: http.MethodPost, path: "/api/v1/manifests", contentType: "text/plain", body: invoicer}},
		{name: "publish-too-large", req: post("/api/v1/manifests", `{"x":"`+strings.Repeat("a", 1<<20)+`"}`)},
		{name: "heartbeat", setup: []string{invoicer}, req: post("/api/v1/apps/invoicer/heartbeat", "")},
		{name: "heartbeat-app-not-found", req: post("/api/v1/apps/nope/heartbeat", "")},
		{name: "heartbeat-unsupported-media-type", setup: []string{invoicer}, req: request{method: http.MethodPost, path: "/api/v1/apps/invoicer/heartbeat"}},
		{name: "apps-empty", req: get("/api/v1/apps"), body: "AppList"},
		{name: "apps", setup: []string{notes, invoicer}, req: get("/api/v1/apps"), body: "AppList"},
		{name: "app", setup: []string{invoicer, invoicer110}, req: get("/api/v1/apps/invoicer"), body: "App"},
		{name: "app-not-found", req: get("/api/v1/apps/nope")},
		{name: "manifests", setup: []string{invoicer, invoicer110}, req: get("/api/v1/apps/invoicer/manifests"), body: "ManifestList"},
		{name: "manifests-app-not-found", req: get("/api/v1/apps/nope/manifests")},
		{name: "manifest", setup: []string{notes}, req: get("/api/v1/apps/notes/manifests/0.1.0"), body: "ManifestDetail"},
		{name: "manifest-app-not-found", req: get("/api/v1/apps/nope/manifests/1.0.0")},
		{name: "manifest-not-found", setup: []string{invoicer}, req: get("/api/v1/apps/invoicer/manifests/9.9.9")},
		{name: "hub", req: get("/api/v1/hub"), body: "Hub"},
		{name: "not-found", req: get("/api/v1/nope")},
		{name: "not-found-method", req: request{method: http.MethodDelete, path: "/api/v1/apps"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			handler, clock := newAPI(t)
			for _, doc := range tt.setup {
				if rec := do(handler, post("/api/v1/manifests", doc)); rec.Code != http.StatusCreated {
					t.Fatalf("setup publish: %d %s", rec.Code, rec.Body)
				}
				clock.Advance(time.Minute)
			}

			checkGolden(t, tt.name, tt.body, do(handler, tt.req))
		})
	}
}

// TestGoldenInternal checks that an unexpected failure is logged and that
// its details never reach the client.
func TestGoldenInternal(t *testing.T) {
	t.Parallel()

	var logs bytes.Buffer
	feed := core.NewFeed()
	now := func() time.Time { return t0 }
	log := slog.New(slog.NewTextHandler(&logs, nil))
	handler := httpapi.New(httpapi.Config{
		Registry: core.NewRegistry(failingStore{}, feed, now),
		Feed:     feed,
		Monitor:  core.NewMonitor(failingStore{}, feed, now, log),
		Name:     "hub.local",
		Version:  "0.1.0",
		Log:      log,
	})

	rec := do(handler, get("/api/v1/apps"))
	checkGolden(t, "internal", "", rec)
	if strings.Contains(rec.Body.String(), "disk on fire") {
		t.Error("the response leaks the internal error")
	}
	if !strings.Contains(logs.String(), "disk on fire") {
		t.Errorf("the internal error is not logged; log: %q", logs.String())
	}
}

func TestTwoVersionsCanBothBeFetched(t *testing.T) {
	t.Parallel()

	handler, clock := newAPI(t)
	invoicer := fixture(t, "manifests/valid/invoicer.json")
	versions := map[string][]byte{
		"1.2.0":         invoicer,
		"1.3.0-beta+b7": bytes.Replace(invoicer, []byte(`"1.2.0"`), []byte(`"1.3.0-beta+b7"`), 1),
	}
	for _, doc := range versions {
		rec := do(handler, post("/api/v1/manifests", string(doc)))
		if rec.Code != http.StatusCreated {
			t.Fatalf("publish: %d %s", rec.Code, rec.Body)
		}
		clock.Advance(time.Second)
		// Location names the version, and following it works.
		if got := do(handler, get(rec.Header().Get("Location"))); got.Code != http.StatusOK {
			t.Errorf("GET Location %s: %d", rec.Header().Get("Location"), got.Code)
		}
	}

	for version, doc := range versions {
		for _, path := range []string{
			"/api/v1/apps/invoicer/manifests/" + version,
			"/api/v1/apps/invoicer/manifests/" + strings.ReplaceAll(version, "+", "%2B"),
		} {
			rec := do(handler, get(path))
			if rec.Code != http.StatusOK {
				t.Errorf("GET %s: %d %s", path, rec.Code, rec.Body)
				continue
			}
			var body struct {
				Version  string          `json:"version"`
				Manifest json.RawMessage `json:"manifest"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Version != version {
				t.Errorf("GET %s: version %q", path, body.Version)
			}
			if diff := cmp.Diff(jsonValue(t, doc), jsonValue(t, body.Manifest)); diff != "" {
				t.Errorf("GET %s: manifest mismatch (-published +got):\n%s", path, diff)
			}
		}
	}
}

func newAPI(t *testing.T) (http.Handler, *clock) {
	t.Helper()
	env := newEnv(t, nil)
	return env.handler, env.clock
}

// env is the API on a fresh store, with its feed and monitor.
type env struct {
	handler http.Handler
	clock   *clock
	feed    *core.Feed
	monitor *core.Monitor
}

// newEnv returns the API on a fresh store. wrap, if set, wraps the store the
// monitor reads.
func newEnv(t *testing.T, wrap func(core.Store) core.Store) env {
	t.Helper()
	store, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	c := &clock{now: t0}
	log := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	feed := core.NewFeed()
	var monitored core.Store = store
	if wrap != nil {
		monitored = wrap(store)
	}
	monitor := core.NewMonitor(monitored, feed, c.Now, log)
	monitor.Check(t.Context())
	handler := httpapi.New(httpapi.Config{
		Registry:  core.NewRegistry(store, feed, c.Now),
		Feed:      feed,
		Monitor:   monitor,
		Name:      "hub.local",
		Version:   "0.1.0",
		KeepAlive: time.Hour,
		Log:       log,
	})
	return env{handler: handler, clock: c, feed: feed, monitor: monitor}
}

func do(h http.Handler, r request) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(context.Background(), r.method, r.path, strings.NewReader(r.body))
	if r.contentType != "" {
		req.Header.Set("Content-Type", r.contentType)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// checkGolden compares the response with testdata/<name>.golden: the status,
// the headers clients rely on, and the body, indented for review. It also
// checks the body against hub-api.schema.json: a problem against Problem, any
// other body against the definition named def.
func checkGolden(t *testing.T, name, def string, rec *httptest.ResponseRecorder) {
	t.Helper()
	checkBody(t, def, rec)

	var b strings.Builder
	fmt.Fprintf(&b, "%d %s\n", rec.Code, http.StatusText(rec.Code))
	for _, h := range []string{"Content-Type", "Location"} {
		if v := rec.Header().Get(h); v != "" {
			fmt.Fprintf(&b, "%s: %s\n", h, v)
		}
	}
	if rec.Body.Len() > 0 {
		var indented bytes.Buffer
		if err := json.Indent(&indented, rec.Body.Bytes(), "", "  "); err != nil {
			t.Fatalf("the body is not JSON: %v\n%s", err, rec.Body)
		}
		b.WriteString("\n")
		b.Write(indented.Bytes())
	}
	got := b.String()

	file := name + ".golden"
	path := filepath.Join("testdata", file)
	if *update {
		if err := os.WriteFile(path, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := fs.ReadFile(os.DirFS("testdata"), file)
	if err != nil {
		t.Fatalf("%v (run go test -update to create it)", err)
	}
	if diff := cmp.Diff(string(want), got); diff != "" {
		t.Errorf("%s mismatch (-want +got):\n%s", path, diff)
	}
}

func checkBody(t *testing.T, def string, rec *httptest.ResponseRecorder) {
	t.Helper()
	if rec.Header().Get("Content-Type") == "application/problem+json" {
		def = "Problem"
	}
	switch {
	case def != "":
		if err := validate.HubAPI(def, rec.Body.Bytes()); err != nil {
			t.Errorf("the body is not a %s: %v\n%s", def, err, rec.Body)
		}
	case rec.Body.Len() > 0:
		t.Errorf("a %d body has no schema definition to check:\n%s", rec.Code, rec.Body)
	}
}

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// failingStore fails every transaction, as a broken disk would.
type failingStore struct{}

var errDisk = errors.New("disk on fire")

func (failingStore) View(context.Context, func(core.ReadTx) error) error { return errDisk }
func (failingStore) Update(context.Context, func(core.Tx) error) error   { return errDisk }
func (failingStore) Close() error                                        { return nil }

type testWriter struct{ t *testing.T }

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func invalidDocument(t *testing.T, name string) string {
	t.Helper()
	var c struct {
		Document json.RawMessage `json:"document"`
	}
	if err := json.Unmarshal(fixture(t, name), &c); err != nil {
		t.Fatal(err)
	}
	return string(c.Document)
}

func jsonValue(t *testing.T, raw []byte) any {
	t.Helper()
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}
