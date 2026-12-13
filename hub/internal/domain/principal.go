package domain

import "slices"

// PrincipalKind is who a request acts for (ADR-0007 §1).
type PrincipalKind uint8

// The kinds of principal. The zero value is neither, and allows nothing.
const (
	// PrincipalOperator is the hub's operator, through the operator token or
	// a dashboard session. It passes every check, as an owner does.
	PrincipalOperator PrincipalKind = iota + 1
	// PrincipalApp is an app, through one of its app tokens. It may do what
	// its scopes allow, and only for its own app.
	PrincipalApp
	// PrincipalCI is a CI token. It may check its app's contract and
	// nothing else: it never acts for the app (ADR-0021 §3).
	PrincipalCI
	// PrincipalMember is a person of the hub, through a member token or a
	// session it started. It may do what its Role allows (ADR-0038 §2).
	PrincipalMember
	// PrincipalLink is a link from a local hub (ADR-0035 §4). It acts for
	// the apps its name owns, with LinkScopes, and for nothing else.
	PrincipalLink
)

// Principal is who a request acts for. Transports get one from
// core.Access.Authenticate; every core use case takes one and checks it
// first (ADR-0007 §6). The zero value allows nothing.
type Principal struct {
	Kind PrincipalKind
	// App is the app an app principal acts for, or a CI principal checks.
	// Empty for the operator.
	App AppID
	// Link is a link principal's name. Empty for the others.
	Link LinkName
	// Scopes are an app, CI or link principal's scopes, sorted. Empty for
	// the operator.
	Scopes []Scope
	// Token is the id of the credential the request used. For a member it
	// is the member token's id, also when the request came through a
	// session (ADR-0038 §2).
	Token TokenID
	// Member and Role name the person a member principal acts for. Empty
	// for every other kind.
	Member MemberID
	Role   Role
	// Session is the id of the session the request came through, empty for
	// a bearer token. Signing out ends it: for a member, Token is their
	// member token's, not the session's.
	Session TokenID
}

// mayChange reports whether the principal changes how apps work together:
// the operator, an editor or an owner.
func (p Principal) mayChange() bool {
	switch p.Kind {
	case PrincipalOperator:
		return true
	case PrincipalMember:
		return p.Role.AtLeast(RoleEditor)
	case PrincipalApp, PrincipalCI, PrincipalLink:
		return false
	default:
		return false
	}
}

// Allows reports whether the principal may do what scope names.
func (p Principal) Allows(scope Scope) bool {
	switch p.Kind {
	case PrincipalOperator:
		return true
	case PrincipalMember:
		return p.mayChange()
	case PrincipalApp, PrincipalCI, PrincipalLink:
		return slices.Contains(p.Scopes, scope)
	default:
		return false
	}
}

// ActsFor reports whether the principal may act for app. A CI principal
// acts for no app, and a link for the apps its name owns.
func (p Principal) ActsFor(app AppID) bool {
	switch p.Kind {
	case PrincipalOperator:
		return true
	case PrincipalMember:
		return p.mayChange()
	case PrincipalApp:
		return p.App == app
	case PrincipalLink:
		return p.Link.Owns(app)
	case PrincipalCI:
		return false
	default:
		return false
	}
}

// ActingAs returns who acts when the principal acts for app: a link acting
// for one of its apps is that app, with the link's token and scopes, so
// the audit log names the app (ADR-0035 §12). Anyone else is unchanged.
func (p Principal) ActingAs(app AppID) Principal {
	if p.Kind != PrincipalLink || !p.Link.Owns(app) {
		return p
	}
	return Principal{Kind: PrincipalApp, App: app, Scopes: p.Scopes, Token: p.Token}
}

// RequireRole fails with a *ForbiddenError naming least unless the
// principal is the operator, which acts as an owner, or a member whose role
// is at least least. Apps, CI tokens and links never pass (ADR-0038 §4).
func (p Principal) RequireRole(least Role) error {
	switch p.Kind {
	case PrincipalOperator:
		return nil
	case PrincipalMember:
		if p.Role.AtLeast(least) {
			return nil
		}
	case PrincipalApp, PrincipalCI, PrincipalLink:
	}
	return &ForbiddenError{Role: least}
}

// RequireCredential allows the operator, any member and any app. It fails with a
// *ForbiddenError for a CI principal, which may only check contracts, and
// for a link, which may only act as its apps, and with ErrUnauthenticated
// for anyone else.
func (p Principal) RequireCredential() error {
	switch p.Kind {
	case PrincipalOperator, PrincipalMember, PrincipalApp:
		return nil
	case PrincipalCI, PrincipalLink:
		return &ForbiddenError{}
	default:
		return ErrUnauthenticated
	}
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
// events:publish if it declares events. A link publishes only websocket
// manifests, so it can't make the hub call a URL: a *LinkTransportError
// otherwise (ADR-0035 §3).
func (p Principal) AuthorizePublish(m Manifest) error {
	if err := p.RequireApp(m.App); err != nil {
		return err
	}
	if p.Kind == PrincipalLink && m.Transport.Kind != TransportWebSocket {
		return &LinkTransportError{App: m.App, Kind: m.Transport.Kind}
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

// RequireCheck fails with a *ForbiddenError naming contracts:check unless
// the principal may check contracts at all: the operator, or a token with
// contracts:check or contracts:publish (ADR-0021 §3). Callers check it
// before they parse, so a token with neither can't use the hub as a free
// validator.
func (p Principal) RequireCheck() error {
	if p.Allows(ScopeContractsCheck) || p.Allows(ScopeContractsPublish) {
		return nil
	}
	return &ForbiddenError{Scope: ScopeContractsCheck}
}

// AuthorizeCheck fails with a *ForbiddenError naming app unless the
// principal may check app's contract: the operator, an app token of app,
// or a CI token of app.
func (p Principal) AuthorizeCheck(app AppID) error {
	if p.Kind == PrincipalCI && p.App == app {
		return nil
	}
	return p.RequireApp(app)
}
