package mcp

import (
	"context"
	"sync"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// remote is one paired app's connection to its server over streamable HTTP:
// one SDK session, made on first need and kept, and made again once it
// fails (ADR-0025 §2).
type remote struct {
	mu      sync.Mutex
	url     string
	session *sdk.ClientSession
	// down is set when a request to the server didn't reach it. The next
	// one that does reports the app to OnChange.
	down bool
}

// remote returns the app's connection, made when it has none.
func (a *Adapter) remote(app domain.AppID) (*remote, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return nil, ErrClosed
	}
	r, ok := a.remotes[app]
	if !ok {
		r = &remote{}
		a.remotes[app] = r
	}
	return r, nil
}

// remoteSession returns app's session to the server at url, connecting
// when there is none or the url changed. A connect that fails returns a
// *domain.MCPUnreachableError, or ctx's error once ctx has ended.
func (a *Adapter) remoteSession(ctx context.Context, app domain.AppID, url string) (*sdk.ClientSession, error) {
	r, err := a.remote(app)
	if err != nil {
		return nil, &domain.MCPUnreachableError{Reason: domain.MCPNoConnection, Err: err}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.session != nil && r.url == url {
		return r.session, nil
	}
	if r.session != nil {
		_ = r.session.Close()
		r.session = nil
	}

	connectCtx, cancel := context.WithTimeoutCause(ctx, listTimeout, errListTimeout)
	defer cancel()
	connectCtx, ex := withExchange(connectCtx)
	transport := &sdk.StreamableClientTransport{Endpoint: url, HTTPClient: a.http}
	session, err := a.client(app).Connect(connectCtx, transport, nil)
	if err != nil {
		r.down = ctx.Err() == nil
		return nil, listFailure(ctx, connectCtx, err, ex, false)
	}
	r.url, r.session = url, session
	if r.down {
		r.down = false
		a.changed(app)
	}
	return session, nil
}

// reached records whether a request through session reached the server.
// One that didn't marks the app down, and ends the session when the SDK
// says it can't be used again. The first that does after that reports the
// app to OnChange: the server answers again.
func (a *Adapter) reached(app domain.AppID, session *sdk.ClientSession, ok bool, err error) {
	r, rerr := a.remote(app)
	if rerr != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	switch {
	case ok && r.down:
		r.down = false
		a.changed(app)
	case !ok:
		r.down = true
		if r.session == session && connectionGone(err) {
			_ = r.session.Close()
			r.session = nil
		}
	}
}

func (r *remote) close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.session == nil {
		return nil
	}
	err := r.session.Close()
	r.session = nil
	return err
}

// client returns an SDK client for app: no capabilities of its own, and its
// tools/list_changed reported through listChanged.
func (a *Adapter) client(app domain.AppID) *sdk.Client {
	return sdk.NewClient(&sdk.Implementation{Name: "koopla-hub", Version: a.version}, &sdk.ClientOptions{
		Logger:       a.log.With("app", app),
		Capabilities: &sdk.ClientCapabilities{},
		ToolListChangedHandler: func(context.Context, *sdk.ToolListChangedRequest) {
			a.listChanged(app)
		},
	})
}
