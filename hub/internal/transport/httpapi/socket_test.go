package httpapi_test

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// fakeSockets records the session the API hands over, and answers 204 in
// place of an upgrade.
type fakeSockets struct {
	mu      sync.Mutex
	who     domain.Principal
	app     domain.AppID
	recheck func(context.Context) error
	served  int
}

func (f *fakeSockets) ServeSocket(w http.ResponseWriter, _ *http.Request, who domain.Principal, app domain.AppID,
	recheck func(context.Context) error,
) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.who, f.app, f.recheck = who, app, recheck
	f.served++
	w.WriteHeader(http.StatusNoContent)
}

func (f *fakeSockets) last() (domain.Principal, domain.AppID, func(context.Context) error, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.who, f.app, f.recheck, f.served
}

// TestSocketProblems: every refusal of ADR-0031 §2 is a problem, before
// any upgrade.
func TestSocketProblems(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	code, _ = e.createCode(t)
	invoicer := e.pair(t, code, string(fixture(t, "manifests/valid/invoicer.json")))
	code, _ = e.createCode(t, "events:publish", "contracts:publish")
	noServe := e.pair(t, code, `{"koopla":"0.1","app":"quiet","version":"1.0.0","transport":{"kind":"websocket"}}`)
	ci := e.createCIToken(t, "notes")

	tests := []struct {
		name   string
		req    request
		status int
		code   string
	}{
		{"no token", get("/api/v1/apps/notes/socket"), http.StatusUnauthorized, "unauthenticated"},
		{"the operator", get("/api/v1/apps/notes/socket").as(e.operator), http.StatusForbidden, "forbidden"},
		{"the operator's session", request{method: http.MethodGet, path: "/api/v1/apps/notes/socket", cookie: e.signIn(t)}, http.StatusForbidden, "forbidden"},
		{"a CI token", get("/api/v1/apps/notes/socket").as(ci), http.StatusForbidden, "forbidden"},
		{"another app's token", get("/api/v1/apps/notes/socket").as(invoicer.Secret), http.StatusForbidden, "forbidden"},
		{"no actions:serve", get("/api/v1/apps/quiet/socket").as(noServe.Secret), http.StatusForbidden, "forbidden"},
		{"an http app", get("/api/v1/apps/invoicer/socket").as(invoicer.Secret), http.StatusConflict, "not_websocket"},
	}
	for _, tt := range tests {
		rec := e.do(tt.req)
		if rec.Code != tt.status || problemCode(t, rec) != tt.code {
			t.Errorf("%s: %d %s, want %d %s", tt.name, rec.Code, rec.Body, tt.status, tt.code)
		}
	}
	if _, _, _, served := e.sockets.last(); served != 0 {
		t.Errorf("%d refused requests reached the sockets", served)
	}
}

// TestSocketHandsOver: an admitted request reaches the sockets with its
// principal, and its recheck fails once the token is revoked.
func TestSocketHandsOver(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	notes := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))

	rec := e.do(get("/api/v1/apps/notes/socket").as(notes.Secret))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("socket: %d %s, want the sockets' 204", rec.Code, rec.Body)
	}
	who, app, recheck, _ := e.sockets.last()
	if who.Kind != domain.PrincipalApp || who.App != "notes" || app != "notes" {
		t.Errorf("handed over %+v for %s, want the notes app's principal", who, app)
	}
	if err := recheck(t.Context()); err != nil {
		t.Errorf("recheck before the revoke: %v", err)
	}
	if rec := e.do(del("/api/v1/tokens/" + notes.Token.ID).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
	}
	if err := recheck(t.Context()); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("recheck after the revoke = %v, want domain.ErrUnauthenticated", err)
	}
}

func TestSocketWithoutSocketsIsNotFound(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	notes := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	handler := httpapi.New(httpapi.Config{
		Access: e.access, Feed: e.feed, Monitor: e.monitor, Log: slog.New(slog.DiscardHandler),
		Sessions: core.NewSessions(e.store, e.feed, core.Hooks{}, e.clock.Now),
	})
	rec := do(handler, get("/api/v1/apps/notes/socket").as(notes.Secret))
	if rec.Code != http.StatusNotFound || problemCode(t, rec) != "not_found" {
		t.Errorf("socket with no Sockets: %d %s, want 404 not_found", rec.Code, rec.Body)
	}
}
