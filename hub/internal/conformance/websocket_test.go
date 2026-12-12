package conformance_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	ws "github.com/koopla-dev/koopla/hub/internal/transport/websocket"
	"github.com/koopla-dev/koopla/spec/conformance"
)

// TestHubOverWebSocket runs the calls fixtures through the WebSocket
// adapter (ADR-0031 §10). The other kinds don't depend on the transport,
// and signatures are HTTPS-only.
func TestHubOverWebSocket(t *testing.T) {
	t.Parallel()

	checker := conformance.Checker()
	conformance.Run(t, conformance.Subject{Call: receiveCallOverSocket(checker.Call)})
}

// openedSessions records nothing, and tells the test when a session is
// open.
type openedSessions chan struct{}

func (o openedSessions) Opened(context.Context, domain.Principal, domain.AppID) error {
	o <- struct{}{}
	return nil
}

func (openedSessions) Seen(context.Context, domain.Principal, domain.AppID) error { return nil }

func (openedSessions) Closed(context.Context, domain.Principal, domain.AppID, time.Time) error {
	return nil
}

// receiveCallOverSocket answers one call from the adapter's real Send with
// each response fixture, sent by a test app on a real session. A valid
// fixture must come back as an Answer, error-null-id.json included, through
// the one-call-in-flight rule; an invalid one as a *domain.BadResponseError
// that unwraps to its problems. Request fixtures stay on the checker, as
// over HTTPS: the hub never reads a call request, and a ping isn't a call.
func receiveCallOverSocket(checkRequest func([]byte) error) func([]byte) error {
	who := domain.Principal{Kind: domain.PrincipalApp, App: "app", Scopes: []domain.Scope{domain.ScopeActionsServe}}
	return func(doc []byte) error {
		var msg map[string]json.RawMessage
		if json.Unmarshal(doc, &msg) == nil && msg["method"] != nil {
			return checkRequest(doc)
		}
		id := domain.CallID("call_conformance")
		var fixtureID string
		if json.Unmarshal(msg["id"], &fixtureID) == nil && fixtureID != "" {
			id = domain.CallID(fixtureID)
		}

		opened := make(openedSessions, 1)
		adapter := ws.New(ws.Options{Sessions: opened, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
		hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			adapter.ServeSocket(w, r, who, "app", func(context.Context) error { return nil })
		}))
		defer hub.Close()
		defer func() { _ = adapter.Close() }()

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		conn, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(hub.URL, "http"),
			&websocket.DialOptions{Subprotocols: []string{ws.Subprotocol}})
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close() // the library has read it; closing it is the linter's rule
		}
		if err != nil {
			return err
		}
		defer func() { _ = conn.CloseNow() }()
		// The test app answers the first call with the fixture.
		go func() {
			if _, _, err := conn.Read(ctx); err == nil {
				_ = conn.Write(ctx, websocket.MessageText, doc)
			}
		}()
		select {
		case <-opened:
		case <-ctx.Done():
			return ctx.Err()
		}
		req := domain.CallRequest{ID: id, App: "app", Action: "act", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}}
		_, err = adapter.Send(ctx, domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportWebSocket}}, req)
		return err
	}
}
