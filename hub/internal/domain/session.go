package domain

import "fmt"

// RequireSession checks that the principal may open a WebSocket session
// for app: it is an app principal acting for app, or a link owning it
// (ADR-0035 §4), with actions:serve (ADR-0031 §3). The operator is refused,
// although it may do anything else: a session receives the app's calls,
// which only the app should get, and the operator's dashboard cookie
// travels with any cross-site upgrade. It fails with a *ForbiddenError.
func (p Principal) RequireSession(app AppID) error {
	if p.Kind != PrincipalApp && p.Kind != PrincipalLink {
		return &ForbiddenError{App: app}
	}
	if err := p.RequireApp(app); err != nil {
		return err
	}
	return p.Require(ScopeActionsServe)
}

// NotWebSocketError reports a session for an app whose current manifest
// isn't websocket, so the hub doesn't call it over WebSocket (ADR-0031 §2).
type NotWebSocketError struct {
	App  AppID
	Kind TransportKind
}

func (e *NotWebSocketError) Error() string {
	return fmt.Sprintf("app %q is not a websocket app: its transport is %s", e.App, e.Kind)
}
