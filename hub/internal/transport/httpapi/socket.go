package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Sockets runs websocket apps' sessions once the API has authenticated and
// admitted them (ADR-0031 §6). transport/websocket implements it; cmd
// passes it, so the API never imports the WebSocket library.
type Sockets interface {
	// ServeSocket upgrades the request to a session for app and runs it
	// until it closes, answering the upgrade itself. recheck
	// authenticates the request's credential again and admits it again.
	ServeSocket(w http.ResponseWriter, r *http.Request, who domain.Principal, app domain.AppID,
		recheck func(context.Context) error)
}

// socket is GET /api/v1/apps/{app}/socket, where a websocket app opens its
// session (spec README §7 "Over WebSocket"). It refuses with a problem
// before any upgrade.
func (a *api) socket(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if a.sockets == nil {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	app := domain.AppID(r.PathValue("app"))
	if err := a.sessions.Admit(r.Context(), who, app); err != nil {
		a.fail(w, r, err)
		return
	}
	// The session checks the same secret again every 5 seconds (ADR-0007
	// §7); it never sees the secret itself.
	secret, _ := credential(r)
	recheck := func(ctx context.Context) error {
		again, err := a.access.Authenticate(ctx, secret)
		if err != nil {
			return err
		}
		return a.sessions.Admit(ctx, again, app)
	}
	a.sockets.ServeSocket(w, r, who, app, recheck)
}

// socketProblem maps the errors of admitting a session (ADR-0031 §2).
func socketProblem(err error) (problem, bool) {
	var notWebSocket *domain.NotWebSocketError
	if !errors.As(err, &notWebSocket) {
		return problem{}, false
	}
	p := newProblem(http.StatusConflict, "not_websocket",
		"Not a websocket app",
		fmt.Sprintf("%s's current manifest has the %s transport, so the hub doesn't call it over WebSocket. Publish a manifest with the websocket transport first.",
			notWebSocket.App, notWebSocket.Kind))
	p.App = string(notWebSocket.App)
	return p, true
}
