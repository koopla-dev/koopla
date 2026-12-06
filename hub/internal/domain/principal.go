package domain

import "slices"

// PrincipalKind is who a request acts for (ADR-0007 §1).
type PrincipalKind uint8

// The kinds of principal. The zero value is neither, and allows nothing.
const (
	// PrincipalOperator is the hub's operator, through the operator token or
	// a dashboard session. It passes every check.
	PrincipalOperator PrincipalKind = iota + 1
	// PrincipalApp is an app, through one of its app tokens. It may do what
	// its scopes allow, and only for its own app.
	PrincipalApp
)

// Principal is who a request acts for. Transports get one from
// core.Access.Authenticate; every core use case takes one and checks it
// first (ADR-0007 §6). The zero value allows nothing.
type Principal struct {
	Kind PrincipalKind
	// App is the app an app principal acts for. Empty for the operator.
	App AppID
	// Scopes are an app principal's scopes, sorted. Empty for the operator.
	Scopes []Scope
	// Token is the id of the credential the request used.
	Token TokenID
}

// Allows reports whether the principal may do what scope names.
func (p Principal) Allows(scope Scope) bool {
	switch p.Kind {
	case PrincipalOperator:
		return true
	case PrincipalApp:
		return slices.Contains(p.Scopes, scope)
	default:
		return false
	}
}

// ActsFor reports whether the principal may act for app.
func (p Principal) ActsFor(app AppID) bool {
	switch p.Kind {
	case PrincipalOperator:
		return true
	case PrincipalApp:
		return p.App == app
	default:
		return false
	}
}

// RequireOperator fails with a *ForbiddenError, with neither Scope nor App
// set, unless the principal is the operator.
func (p Principal) RequireOperator() error {
	if p.Kind != PrincipalOperator {
		return &ForbiddenError{}
	}
	return nil
}

// RequireCredential fails with ErrUnauthenticated unless the principal is
// the operator or an app: it allows anyone the hub knows.
func (p Principal) RequireCredential() error {
	if p.Kind != PrincipalOperator && p.Kind != PrincipalApp {
		return ErrUnauthenticated
	}
	return nil
}

// Require fails with a *ForbiddenError naming scope unless the principal is
// allowed it.
func (p Principal) Require(scope Scope) error {
	if !p.Allows(scope) {
		return &ForbiddenError{Scope: scope}
	}
	return nil
}

// RequireApp fails with a *ForbiddenError naming app unless the principal
// acts for it.
func (p Principal) RequireApp(app AppID) error {
	if !p.ActsFor(app) {
		return &ForbiddenError{App: app}
	}
	return nil
}

// AuthorizePublish checks what a manifest needs beyond contracts:publish,
// which callers check before they parse: the principal acts for the
// manifest's app, and holds actions:serve if it declares actions and
// events:publish if it declares events.
func (p Principal) AuthorizePublish(m Manifest) error {
	if err := p.RequireApp(m.App); err != nil {
		return err
	}
	if len(m.Actions) > 0 {
		if err := p.Require(ScopeActionsServe); err != nil {
			return err
		}
	}
	if len(m.Events) > 0 {
		return p.Require(ScopeEventsPublish)
	}
	return nil
}
