package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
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
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

var update = flag.Bool("update", false, "rewrite the golden files in testdata/")

// testSealingKey seals the server credentials of the hub under test.
var testSealingKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{0x5e, 0xa1})

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

// testSettings are the settings of a hub named hub.local, on a store of
// their own: a test that fails the hub's store still needs a name.
func testSettings(t *testing.T) *core.Settings {
	t.Helper()
	store, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "settings.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	settings, err := core.NewSettings(t.Context(), store, core.NewFeed(), func() time.Time { return t0 }, &counterRandom{}, core.SettingsDefaults{
		Name: "hub.local", PublicURL: testPublicURL, Email: core.EmailSetup{},
	})
	if err != nil {
		t.Fatal(err)
	}
	return settings
}

type request struct {
	method, path, contentType, body string
	// bearer is sent as Authorization: Bearer, and cookie as the session
	// cookie, when set.
	bearer, cookie string
	header         http.Header
}

// as returns the request authenticated with secret as a bearer token.
func (r request) as(secret string) request {
	r.bearer = secret
	return r
}

func post(path, body string) request {
	return request{method: http.MethodPost, path: path, contentType: "application/json", body: body}
}

// putRules is PUT /api/v1/rules, the one PUT route.
func putRules(body string) request {
	return request{method: http.MethodPut, path: "/api/v1/rules", contentType: "application/json", body: body}
}

func get(path string) request { return request{method: http.MethodGet, path: path} }

func del(path string) request { return request{method: http.MethodDelete, path: path} }

// TestGolden pins each registry endpoint's status, headers and body, and
// every error of ADR-0005 §6, to testdata/<name>.golden. Requests act as the
// operator. Run with -update to rewrite them after a deliberate change, and
// review the diff.
func TestGolden(t *testing.T) {
	t.Parallel()

	invoicer := string(fixture(t, "manifests/valid/invoicer.json"))
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	budget := string(fixture(t, "manifests/valid/group.json"))
	invoicer110 := strings.Replace(invoicer, `"1.2.0"`, `"1.1.0"`, 1)
	invoicerChanged := strings.Replace(invoicer, `"Create and send an invoice"`, `"Create an invoice"`, 1)
	invalid := invalidDocument(t, "manifests/invalid/action-unknown-field.json")

	tests := []struct {
		name  string
		setup []string // manifests published first, a minute apart
		req   request
		body  string // the hub-api.schema.json definition of a 2xx body
		// callKey makes the hub's call key first, as koopla-hub does when it
		// starts. Only this test needs it, and it draws random bytes.
		callKey bool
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
		{name: "apps", setup: []string{notes, invoicer, budget}, req: get("/api/v1/apps"), body: "AppList"},
		{name: "app", setup: []string{invoicer, invoicer110}, req: get("/api/v1/apps/invoicer"), body: "App"},
		{name: "app-not-found", req: get("/api/v1/apps/nope")},
		{name: "manifests", setup: []string{invoicer, invoicer110}, req: get("/api/v1/apps/invoicer/manifests"), body: "ManifestList"},
		{name: "manifests-app-not-found", req: get("/api/v1/apps/nope/manifests")},
		{name: "manifest", setup: []string{notes}, req: get("/api/v1/apps/notes/manifests/0.1.0"), body: "ManifestDetail"},
		{name: "manifest-app-not-found", req: get("/api/v1/apps/nope/manifests/1.0.0")},
		{name: "manifest-not-found", setup: []string{invoicer}, req: get("/api/v1/apps/invoicer/manifests/9.9.9")},
		{name: "traffic-empty", req: get("/api/v1/traffic"), body: "Traffic"},
		{name: "hub", req: get("/api/v1/hub"), body: "Hub"},
		{name: "call-keys", req: get("/api/v1/call-keys"), body: "CallKeyList", callKey: true},
		{name: "not-found", req: get("/api/v1/nope")},
		{name: "not-found-method", req: request{method: http.MethodDelete, path: "/api/v1/apps"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			e := newEnv(t)
			if tt.callKey {
				if _, err := e.access.EnsureCallKey(t.Context()); err != nil {
					t.Fatal(err)
				}
				e.clock.Advance(time.Minute)
			}
			for _, doc := range tt.setup {
				e.publish(t, doc)
				e.clock.Advance(time.Minute)
			}

			checkGolden(t, tt.name, tt.body, e.do(tt.req.as(e.operator)))
		})
	}
}

// TestGoldenTraffic pins GET /api/v1/traffic on a log with calls to known
// apps, retries, failures, a call to an app the hub doesn't know, and the
// calls of the active rules.
func TestGoldenTraffic(t *testing.T) {
	t.Parallel()

	e := newEnv(t)
	for _, name := range []string{"manifests/valid/invoicer.json", "manifests/valid/minimal.json", "manifests/valid/group.json", "manifests/valid/shop.json"} {
		e.publish(t, string(fixture(t, name)))
	}
	// Three rules: one whose last call was ok, one whose last call was
	// never sent, and one with no calls.
	rule := func(id string) string {
		return `{"source": "rules/` + id + `.yaml", "rule": ` + strings.Replace(quickstartRule, "invoice-on-order", id, 1) + `}`
	}
	e.applyRules(t, `{"commit": "main@4f2a91c", "rules": [`+rule("invoice-on-order")+`, `+rule("archive-order")+`, `+rule("quiet-order")+`]}`)
	e.clock.Advance(2 * time.Hour)
	at := e.clock.Now()

	call := func(id domain.CallID, attempt int, app domain.AppID, outcome domain.CallOutcome, ago time.Duration) domain.CallRecord {
		r := domain.CallRecord{
			ID: id, Attempt: attempt, App: app, Action: "create_invoice", StartedAt: at.Add(-ago),
			Outcome: outcome, Params: []byte(`{}`), Duration: 40 * time.Millisecond,
		}
		if outcome == domain.CallRefused {
			r.Reason = domain.RefusedAppNotFound
		}
		return r
	}
	var records []domain.CallRecord
	for i := range 9 {
		ago := time.Duration(i)*7*time.Minute + 30*time.Second
		records = append(records, call(domain.CallID(fmt.Sprintf("call_%016d", i)), 1, "invoicer", domain.CallOK, ago))
	}
	records = append(records,
		call("call_retried00000001", 1, "invoicer", domain.CallTimeout, 4*time.Minute),
		call("call_retried00000001", 2, "invoicer", domain.CallOutputInvalid, 3*time.Minute+500*time.Millisecond),
		call("call_healed000000001", 1, "invoicer", domain.CallUnreachable, 2*time.Minute),
		call("call_healed000000001", 2, "invoicer", domain.CallOK, time.Minute),
		call("call_ghost0000000001", 1, "ghost", domain.CallRefused, 10*time.Second),
	)
	for i := range records {
		if strings.HasPrefix(string(records[i].ID), "call_retried") || strings.HasPrefix(string(records[i].ID), "call_healed") {
			records[i].Rule = "invoice-on-order"
		}
	}
	unsent := call("call_unsent0000000001", 1, "invoicer", domain.CallInputInvalid, 90*time.Second)
	unsent.Rule, unsent.Duration = "archive-order", 0
	records = append(records, unsent)
	err := e.store.Update(t.Context(), func(tx core.Tx) error {
		for _, r := range records {
			if err := tx.AddCallRecord(t.Context(), r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	checkGolden(t, "traffic", "Traffic", e.do(get("/api/v1/traffic").as(e.operator)))
}

// TestGoldenInternal checks that an unexpected failure is logged, and that
// neither its details reach the client nor the credential reaches the log.
func TestGoldenInternal(t *testing.T) {
	t.Parallel()

	var logs bytes.Buffer
	feed := core.NewFeed()
	now := func() time.Time { return t0 }
	log := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	handler := httpapi.New(httpapi.Config{
		Registry: core.NewRegistry(failingStore{}, feed, now, &counterRandom{}, core.Hooks{}),
		Access:   core.NewAccess(failingStore{}, feed, now, &counterRandom{}, core.Hooks{}, testSealingKey),
		Traffic:  core.NewTraffic(failingStore{}, now),
		Feed:     feed,
		Monitor:  core.NewMonitor(failingStore{}, feed, now, log),
		Settings: testSettings(t),
		Version:  "0.1.0",
		Log:      log,
	})

	const secret = "kpl_op_0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab"
	rec := do(handler, get("/api/v1/apps").as(secret))
	checkGolden(t, "internal", "", rec)
	if strings.Contains(rec.Body.String(), "disk on fire") {
		t.Error("the response leaks the internal error")
	}
	if !strings.Contains(logs.String(), "disk on fire") {
		t.Errorf("the internal error is not logged; log: %q", logs.String())
	}
	if strings.Contains(logs.String(), secret) {
		t.Errorf("the log holds the bearer token: %q", logs.String())
	}
}

func TestTwoVersionsCanBothBeFetched(t *testing.T) {
	t.Parallel()

	e := newEnv(t)
	invoicer := fixture(t, "manifests/valid/invoicer.json")
	versions := map[string][]byte{
		"1.2.0":         invoicer,
		"1.3.0-beta+b7": bytes.Replace(invoicer, []byte(`"1.2.0"`), []byte(`"1.3.0-beta+b7"`), 1),
	}
	for _, doc := range versions {
		rec := e.publish(t, string(doc))
		e.clock.Advance(time.Second)
		// Location names the version, and following it works.
		if got := e.do(get(rec.Header().Get("Location")).as(e.operator)); got.Code != http.StatusOK {
			t.Errorf("GET Location %s: %d", rec.Header().Get("Location"), got.Code)
		}
	}

	for version, doc := range versions {
		for _, path := range []string{
			"/api/v1/apps/invoicer/manifests/" + version,
			"/api/v1/apps/invoicer/manifests/" + strings.ReplaceAll(version, "+", "%2B"),
		} {
			rec := e.do(get(path).as(e.operator))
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

// env is the API on a fresh SQLite store with a fake clock, deterministic
// random bytes, a bootstrapped operator, and its feed and monitor.
type env struct {
	handler  http.Handler
	clock    *clock
	operator string // the operator token
	access   *core.Access
	feed     *core.Feed
	monitor  *core.Monitor
	activity *core.Activity
	// rulesStore is the store Rules uses, so a test can change the store
	// during an apply.
	rulesStore *hookStore
	// store is the hub's store, for tests that seed it directly, and path
	// its SQLite file, for tests that change it as an outsider would.
	store *sqlite.Store
	path  string
	// servers are the MCP servers behind the API's MCP, which declares
	// mailer-local as a stdio server.
	servers *fakeServers
	// auth is the authorization servers behind the API's sign-ins, which
	// find none until a test sets one.
	auth *fakeAuth
	// logs holds everything the hub logged.
	logs *logBuffer
	// sockets records the sessions the API hands over (ADR-0031 §6).
	sockets *fakeSockets
}

func newEnv(t *testing.T) *env {
	t.Helper()
	return newEnvWith(t, nil)
}

// newEnvWith is newEnv, with wrap, if set, wrapping the store the monitor
// reads.
func newEnvWith(t *testing.T, wrap func(core.Store) core.Store) *env {
	t.Helper()
	return buildEnv(t, wrap, nil)
}

// buildEnv is newEnvWith, with link, if set, making the hub's Upstream
// from its store, calls and clock, as cmd does with --home.
func buildEnv(t *testing.T, wrap func(core.Store) core.Store, link func(core.Store, *core.Calls, *core.Feed, func() time.Time) *core.Upstream) *env {
	t.Helper()
	path := filepath.Join(t.TempDir(), "hub.db")
	store, err := sqlite.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	c := &clock{now: t0}
	feed := core.NewFeed()
	access := core.NewAccess(store, feed, c.Now, &counterRandom{}, core.Hooks{}, testSealingKey)
	operator, _, err := access.EnsureOperator(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	logs := &logBuffer{}
	log := slog.New(slog.NewTextHandler(io.MultiWriter(testWriter{t}, logs), &slog.HandlerOptions{Level: slog.LevelDebug}))
	var monitored core.Store = store
	if wrap != nil {
		monitored = wrap(store)
	}
	monitor := core.NewMonitor(monitored, feed, c.Now, log)
	monitor.Check(t.Context())
	rulesStore := &hookStore{Store: store}
	activity := core.NewActivity(store, feed, log)
	servers := newFakeServers("mailer-local")
	auth := &fakeAuth{}
	sockets := &fakeSockets{}
	mcpApps := core.NewMCP(access, servers)
	redirect, err := domain.ParsePublicURL(testPublicURL)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := core.NewSettings(t.Context(), store, feed, c.Now, streamRandom(8), core.SettingsDefaults{
		Name: "hub.local", PublicURL: testPublicURL,
	})
	if err != nil {
		t.Fatal(err)
	}
	var upstream *core.Upstream
	if link != nil {
		calls := core.NewCalls(store, feed, map[domain.TransportKind]core.Caller{}, c.Now, &counterRandom{}, log, testSealingKey, core.Hooks{})
		upstream = link(store, calls, feed, c.Now)
	}
	handler := httpapi.New(httpapi.Config{
		Upstream:  upstream,
		Registry:  core.NewRegistry(store, feed, c.Now, streamRandom(1), core.Hooks{}),
		Access:    access,
		Contracts: core.NewContracts(store),
		Events:    core.NewEvents(store, c.Now, &counterRandom{}, func() {}, activity.Changed, nil),
		Rules:     core.NewRules(rulesStore, feed, c.Now, streamRandom(2), core.Hooks{}),
		Drafts:    core.NewDrafts(store, feed, c.Now),
		Traffic:   core.NewTraffic(store, c.Now),
		EventLog:  core.NewEventLog(store, c.Now),
		Audit:     core.NewAudit(store, feed, c.Now, streamRandom(3)),
		Replays:   core.NewReplays(store, c.Now, streamRandom(4), feed, func() {}, activity.Changed),
		MCP:       mcpApps,
		Consents:  core.NewConsents(mcpApps, auth, redirect, "hub.local"),
		Members:   core.NewMembers(store, feed, c.Now, streamRandom(5), nil, testPublicURL, false, func() string { return "hub.local" }),
		Notifications: core.NewNotifications(store, feed, c.Now, streamRandom(6), testSealingKey, nil, core.EmailSetup{},
			func() string { return "hub.local" }, testPublicURL, log),
		Sessions:  core.NewSessions(store, feed, core.Hooks{}, c.Now),
		Sockets:   sockets,
		Now:       c.Now,
		Feed:      feed,
		Monitor:   monitor,
		Settings:  settings,
		Version:   "0.1.0",
		KeepAlive: time.Hour,
		Log:       log,
	})
	return &env{
		handler: handler, clock: c, operator: operator, access: access, feed: feed, monitor: monitor, activity: activity,
		rulesStore: rulesStore, store: store, path: path, servers: servers, auth: auth, sockets: sockets, logs: logs,
	}
}

func (e *env) do(r request) *httptest.ResponseRecorder { return do(e.handler, r) }

// publish publishes a manifest as the operator.
func (e *env) publish(t *testing.T, doc string) *httptest.ResponseRecorder {
	t.Helper()
	rec := e.do(post("/api/v1/manifests", doc).as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("publish: %d %s", rec.Code, rec.Body)
	}
	return rec
}

func do(h http.Handler, r request) *httptest.ResponseRecorder { return serve(h, newRequest(r)) }

func serve(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func newRequest(r request) *http.Request {
	req := httptest.NewRequestWithContext(context.Background(), r.method, r.path, strings.NewReader(r.body))
	if r.contentType != "" {
		req.Header.Set("Content-Type", r.contentType)
	}
	if r.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+r.bearer)
	}
	if r.cookie != "" {
		req.AddCookie(&http.Cookie{Name: "koopla_session", Value: r.cookie}) //nolint:gosec // G124: a request sends only the name and value
	}
	for name, values := range r.header {
		req.Header[name] = values
	}
	return req
}

// notInSpec marks a response that only its golden file pins: the session's,
// which only the dashboard's sign-in reads.
const notInSpec = "-"

// checkGolden compares the response with testdata/<name>.golden: the status,
// the headers clients rely on, and the body, indented for review. It also
// checks the body against hub-api.schema.json: a problem against Problem, any
// other body against the definition named def.
func checkGolden(t *testing.T, name, def string, rec *httptest.ResponseRecorder) {
	t.Helper()
	checkBody(t, def, rec)

	var b strings.Builder
	fmt.Fprintf(&b, "%d %s\n", rec.Code, http.StatusText(rec.Code))
	for _, h := range []string{"Content-Type", "Location", "WWW-Authenticate", "Retry-After", "Set-Cookie"} {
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
	if def == notInSpec {
		return
	}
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

// counterRandom is a deterministic stand-in for crypto/rand: SHA-256 of a
// counter, so codes, ids and secrets in the golden files are stable.
type counterRandom struct {
	mu sync.Mutex
	n  uint64
}

// streamRandom is a counterRandom whose counter starts at stream × 2³², so
// use cases that share a store each draw their own audit entry ids.
func streamRandom(stream uint64) *counterRandom {
	return &counterRandom{n: stream << 32}
}

func (r *counterRandom) Read(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := 0; i < len(p); {
		r.n++
		var counter [8]byte
		binary.LittleEndian.PutUint64(counter[:], r.n)
		sum := sha256.Sum256(counter[:])
		i += copy(p[i:], sum[:])
	}
	return len(p), nil
}

// logBuffer is a log anyone may write while a test reads it.
type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *logBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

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
