package websocket_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	ws "github.com/koopla-dev/koopla/hub/internal/transport/websocket"
	"github.com/koopla-dev/koopla/spec"
)

// The end-to-end tests run core on SQLite with the real adapter, and a Go
// app on a real session (ADR-0031 §10).

const (
	notifierManifest = `{"koopla":"0.1","app":"notifier","version":"1.0.0","transport":{"kind":"websocket"},
		"actions":{"show_notification":{"idempotent":true,
			"input":{"type":"object","required":["title"],"properties":{"title":{"type":"string"}}},
			"output":{"type":"object","required":["shown"],"properties":{"shown":{"type":"boolean"}}}}}}`
	notifyRule = `{"rule":"notify-on-order","on":"shop.order.paid","call":"notifier.show_notification",
		"map":{"title":"$.order.id"}}`
	orderPaid = `{"event":"order.paid","payload":{"order":{"id":"ord_1","lines":[{"sku":"A","quantity":1}]},
		"customer":{"email":"ana@example.com"},"total":129.9,"currency":"EUR"}}`
)

// crashable is core.Sessions whose Closed records nothing once the hub has
// "crashed", as a process that died would.
type crashable struct {
	*core.Sessions
	crashed atomic.Bool
}

func (c *crashable) Closed(ctx context.Context, who domain.Principal, app domain.AppID, lastFrame time.Time) error {
	if c.crashed.Load() {
		return nil
	}
	return c.Sessions.Closed(ctx, who, app, lastFrame)
}

// desktopHub is core on SQLite with the WebSocket adapter, its sessions
// served as httpapi serves them once admitted.
type desktopHub struct {
	store      *sqlite.Store
	access     *core.Access
	events     *core.Events
	sessions   *crashable
	adapter    *ws.Adapter
	dispatcher *core.Dispatcher
	server     *httptest.Server
}

func now() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }

func openDesktopHub(t *testing.T, path string) *desktopHub {
	t.Helper()
	ctx := t.Context()
	store, err := sqlite.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	feed := core.NewFeed()
	h := &desktopHub{store: store, access: core.NewAccess(store, feed, now, rand.Reader, core.Hooks{}, domain.SealingKey{})}
	h.sessions = &crashable{Sessions: core.NewSessions(store, feed, core.Hooks{Wake: func() { h.dispatcher.Notify() }}, now)}
	if err := h.sessions.Reset(ctx); err != nil {
		t.Fatal(err)
	}
	h.adapter = ws.New(ws.Options{Sessions: h.sessions, Now: now, Log: log})
	calls := core.NewCalls(store, feed, map[domain.TransportKind]core.Caller{domain.TransportWebSocket: h.adapter}, now, rand.Reader, log, domain.SealingKey{}, core.Hooks{})
	h.dispatcher = core.NewDispatcher(store, calls, now, rand.Reader, log, core.DefaultWorkers, func(domain.EventID) {})
	h.events = core.NewEvents(store, now, rand.Reader, h.dispatcher.Notify, func(domain.EventID) {}, nil)
	h.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secret := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		who, err := h.access.Authenticate(r.Context(), secret)
		if err != nil {
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}
		if err := h.sessions.Admit(r.Context(), who, "notifier"); err != nil {
			http.Error(w, err.Error(), http.StatusForbidden)
			return
		}
		h.adapter.ServeSocket(w, r, who, "notifier", func(ctx context.Context) error {
			again, err := h.access.Authenticate(ctx, secret)
			if err != nil {
				return err
			}
			return h.sessions.Admit(ctx, again, "notifier")
		})
	}))
	runCtx, stop := context.WithCancel(context.WithoutCancel(ctx))
	var running sync.WaitGroup
	running.Go(func() { h.dispatcher.Run(runCtx, time.Second) })
	t.Cleanup(func() {
		stop()
		running.Wait()
		_ = h.adapter.Close()
		h.server.Close()
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	return h
}

// paired is the apps of a fresh hub: the shop, and the notifier's token.
type paired struct {
	shop     domain.Principal
	notifier string
}

func pairApps(t *testing.T, h *desktopHub) paired {
	t.Helper()
	ctx := t.Context()
	secret, _, err := h.access.EnsureOperator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	operator, err := h.access.Authenticate(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}
	shop, err := fs.ReadFile(spec.Fixtures, "manifests/valid/shop.json")
	if err != nil {
		t.Fatal(err)
	}
	var out paired
	for _, m := range []string{string(shop), notifierManifest} {
		code, err := h.access.CreatePairingCode(ctx, operator, nil)
		if err != nil {
			t.Fatal(err)
		}
		p, err := h.access.Pair(ctx, code.Code, []byte(m))
		if err != nil {
			t.Fatalf("Pair: %v", err)
		}
		if p.Token.App == "shop" {
			out.shop = p.Token.Principal()
		} else {
			out.notifier = p.Secret
		}
	}
	rules := core.NewRules(h.store, core.NewFeed(), now, rand.Reader, core.Hooks{})
	_, err = rules.Apply(ctx, operator, domain.RuleSetRequest{
		Commit: "main@4f2a91c", Rules: []domain.RuleSource{{Source: "rules/notify-on-order.yaml", Document: []byte(notifyRule)}},
	})
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	return out
}

// desktopApp is the Go app: it answers each call and keeps its attempts.
type desktopApp struct {
	conn     *websocket.Conn
	mu       sync.Mutex
	attempts []int
}

func connect(t *testing.T, h *desktopHub, token string) *desktopApp {
	t.Helper()
	conn, resp, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(h.server.URL, "http"), &websocket.DialOptions{
		Subprotocols: []string{ws.Subprotocol},
		HTTPHeader:   http.Header{"Authorization": {"Bearer " + token}},
	})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close() // the library has read it; closing it is the linter's rule
	}
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	a := &desktopApp{conn: conn}
	go func() {
		for {
			_, data, err := conn.Read(context.Background())
			if err != nil {
				return
			}
			var req struct {
				ID   string `json:"id"`
				Meta struct {
					Attempt int `json:"attempt"`
				} `json:"meta"`
			}
			if json.Unmarshal(data, &req) != nil {
				continue
			}
			a.mu.Lock()
			a.attempts = append(a.attempts, req.Meta.Attempt)
			a.mu.Unlock()
			_ = conn.Write(context.Background(), websocket.MessageText,
				[]byte(`{"jsonrpc":"2.0","id":"`+req.ID+`","result":{"shown":true}}`))
		}
	}()
	return a
}

func (a *desktopApp) received() []int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]int(nil), a.attempts...)
}

func (h *desktopHub) delivery(t *testing.T, id domain.EventID) domain.Delivery {
	t.Helper()
	var d domain.Delivery
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		_, ds, err := tx.Event(t.Context(), id)
		if err == nil {
			d = ds[0]
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func (h *desktopHub) waitDelivered(t *testing.T, id domain.EventID) domain.Delivery {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		d := h.delivery(t, id)
		if d.State == domain.DeliveryDelivered {
			return d
		}
		if time.Now().After(deadline) {
			t.Fatalf("delivery of %s = %s at %d, want delivered", id, d.State, d.Attempts)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (h *desktopHub) app(t *testing.T) domain.App {
	t.Helper()
	var app domain.App
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		app, err = tx.App(t.Context(), "notifier")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return app
}

func (h *desktopHub) publish(t *testing.T, shop domain.Principal) domain.EventID {
	t.Helper()
	receipt, err := h.events.Publish(t.Context(), shop, "shop", []byte(orderPaid))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	return receipt.ID
}

// TestEndToEndOfflineAppGetsItsCallsWhenItConnects: while the app has no
// session nothing is sent and nothing is recorded; once it connects, the
// held call arrives as attempt 1 and is delivered.
func TestEndToEndOfflineAppGetsItsCallsWhenItConnects(t *testing.T) {
	t.Parallel()
	h := openDesktopHub(t, filepath.Join(t.TempDir(), "hub.db"))
	apps := pairApps(t, h)

	id := h.publish(t, apps.shop)
	h.dispatcher.Notify()
	time.Sleep(100 * time.Millisecond)
	d := h.delivery(t, id)
	if d.State != domain.DeliveryPending || d.Attempts != 0 {
		t.Errorf("delivery while offline = %s at %d, want pending at 0", d.State, d.Attempts)
	}
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		records, err := tx.CallRecords(t.Context(), d.Call)
		if len(records) != 0 {
			t.Errorf("%d call records while offline, want none", len(records))
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if app := h.app(t); app.Online(now()) {
		t.Errorf("the app is online with no session: %+v", app)
	}

	a := connect(t, h, apps.notifier)
	if got := h.waitDelivered(t, id); got.Attempts != 1 {
		t.Errorf("delivered at attempt %d, want 1", got.Attempts)
	}
	if got := a.received(); len(got) != 1 || got[0] != 1 {
		t.Errorf("the app received attempts %v, want [1]", got)
	}
	if app := h.app(t); !app.Online(now()) {
		t.Errorf("the app is offline with a session: %+v", app)
	}
}

// TestEndToEndRestartForgetsTheSession: a hub that stops with a session
// open, without recording its close, comes back with the app offline, holds
// its calls, and delivers them once the app reconnects.
func TestEndToEndRestartForgetsTheSession(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "hub.db")
	first := openDesktopHub(t, path)
	apps := pairApps(t, first)
	old := connect(t, first, apps.notifier)
	deadline := time.Now().Add(5 * time.Second)
	for !first.app(t).Online(now()) {
		if time.Now().After(deadline) {
			t.Fatal("the app never came online")
		}
		time.Sleep(10 * time.Millisecond)
	}
	first.sessions.crashed.Store(true)
	_ = old.conn.CloseNow()

	second := openDesktopHub(t, path)
	if app := second.app(t); app.Online(now()) || !app.Disconnected() {
		t.Errorf("after the restart: %+v, want offline and disconnected", app)
	}
	id := second.publish(t, apps.shop)
	second.dispatcher.Notify()
	time.Sleep(100 * time.Millisecond)
	if d := second.delivery(t, id); d.State != domain.DeliveryPending || d.Attempts != 0 {
		t.Errorf("delivery before the app reconnects = %s at %d, want pending at 0", d.State, d.Attempts)
	}

	connect(t, second, apps.notifier)
	if got := second.waitDelivered(t, id); got.Attempts != 1 {
		t.Errorf("delivered at attempt %d, want 1", got.Attempts)
	}
}
