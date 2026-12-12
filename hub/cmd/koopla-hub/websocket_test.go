package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec"
)

const notifierManifest = `{"koopla":"0.1","app":"notifier","version":"1.0.0","transport":{"kind":"websocket"},
	"actions":{"show_notification":{"input":{"type":"object"},"output":{"type":"object"}}}}`

// dialSocket opens the app's session as the SDK does.
func (h *runningHub) dialSocket(t *testing.T, app, token string) *websocket.Conn {
	t.Helper()
	conn, resp, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(h.base, "http")+"/api/v1/apps/"+app+"/socket",
		&websocket.DialOptions{
			Subprotocols: []string{"koopla.v1"},
			HTTPHeader:   http.Header{"Authorization": {"Bearer " + token}},
		})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close() // the library has read it; closing it is the linter's rule
	}
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn
}

// presence reads the app's presence status.
func (h *runningHub) presence(t *testing.T, app string) string {
	t.Helper()
	status, body := h.call(t, http.MethodGet, "/api/v1/apps/"+app, h.token, "")
	var out struct {
		Presence struct {
			Status string `json:"status"`
		} `json:"presence"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || status != http.StatusOK {
		t.Fatalf("GET /api/v1/apps/%s: %d %s", app, status, body)
	}
	return out.Presence.Status
}

// TestShutdownDrainsSessions: a call in flight on a session is answered
// before the sessions close with 1001 (ADR-0031 §3).
func TestShutdownDrainsSessions(t *testing.T) {
	t.Parallel()
	db := filepath.Join(t.TempDir(), "hub.db")
	h := start(t, db)

	shop, err := fs.ReadFile(spec.Fixtures, "manifests/valid/shop.json")
	if err != nil {
		t.Fatal(err)
	}
	shopToken := h.pair(t, string(shop))
	notifierToken := h.pair(t, notifierManifest)
	rules := `{"commit":"main@4f2a91c","rules":[{"source":"rules/notify-on-order.yaml",
		"rule":{"rule":"notify-on-order","on":"shop.order.paid","call":"notifier.show_notification"}}]}`
	if status, body := h.call(t, http.MethodPut, "/api/v1/rules", h.token, rules); status != http.StatusOK {
		t.Fatalf("apply: %d %s", status, body)
	}
	if got := h.presence(t, "notifier"); got != "offline" {
		t.Errorf("presence before the session = %s, want offline", got)
	}

	conn := h.dialSocket(t, "notifier", notifierToken)
	deadline := time.Now().Add(5 * time.Second)
	for h.presence(t, "notifier") != "online" {
		if time.Now().After(deadline) {
			t.Fatal("the notifier never came online")
		}
		time.Sleep(10 * time.Millisecond)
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

	_, frame, err := conn.Read(t.Context())
	if err != nil {
		t.Fatalf("read the call: %v", err)
	}
	var call struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(frame, &call); err != nil || call.ID == "" {
		t.Fatalf("the hub sent %s, want a call", frame)
	}
	// The app answers while the hub is stopping, then sees its close.
	closed := make(chan websocket.StatusCode, 1)
	go func() {
		time.Sleep(300 * time.Millisecond)
		_ = conn.Write(context.Background(), websocket.MessageText,
			[]byte(`{"jsonrpc":"2.0","id":"`+call.ID+`","result":{"shown":true}}`))
		_, _, err := conn.Read(context.Background())
		closed <- websocket.CloseStatus(err)
	}()
	h.stop(t)
	select {
	case code := <-closed:
		if code != websocket.StatusGoingAway {
			t.Errorf("the session closed with %d, want 1001", code)
		}
	case <-time.After(5 * time.Second):
		t.Error("the session wasn't closed")
	}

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
		app, err := tx.App(t.Context(), "notifier")
		if err == nil && !app.ConnectedAt.IsZero() {
			t.Errorf("ConnectedAt after the stop = %s, want zero: the close committed", app.ConnectedAt)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestStartForgetsSessions: a hub that stopped without closing its sessions
// shows its websocket apps offline on the next start (ADR-0031 §3).
func TestStartForgetsSessions(t *testing.T) {
	t.Parallel()
	db := filepath.Join(t.TempDir(), "hub.db")
	h := start(t, db)
	h.pair(t, notifierManifest)
	h.stop(t)

	// As a crash leaves it: the session is still stored.
	store, err := sqlite.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	err = store.Update(t.Context(), func(tx core.Tx) error {
		app, err := tx.App(t.Context(), "notifier")
		if err != nil {
			return err
		}
		app.ConnectedAt, app.LastSeen = now(), now()
		return tx.PutApp(t.Context(), app)
	})
	if err := errors.Join(err, store.Close()); err != nil {
		t.Fatal(err)
	}

	// Only the first start prints the operator token.
	token := h.token
	h = start(t, db)
	h.token = token
	if got := h.presence(t, "notifier"); got != "offline" {
		t.Errorf("presence after a restart = %s, want offline until the app connects again", got)
	}
	h.stop(t)
}
