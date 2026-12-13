package domain_test

import (
	"errors"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestPrincipalAllowsAndActsFor(t *testing.T) {
	t.Parallel()

	operator := domain.Principal{Kind: domain.PrincipalOperator, Token: "tok_0000000000000001"}
	shop := domain.Principal{
		Kind:   domain.PrincipalApp,
		App:    "shop",
		Scopes: []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsPublish, domain.ActionsCall("crm")},
		Token:  "tok_0000000000000002",
	}
	ci := domain.Principal{Kind: domain.PrincipalCI, App: "shop", Scopes: domain.CIScopes(), Token: "tok_0000000000000003"}
	var nobody domain.Principal

	scopes := []domain.Scope{
		domain.ScopeContractsPublish, domain.ScopeContractsCheck, domain.ScopeActionsServe, domain.ScopeEventsPublish,
		domain.ActionsCall("crm"), domain.ActionsCall("billing"),
	}
	shopAllows := map[domain.Scope]bool{
		domain.ScopeContractsPublish: true, domain.ScopeActionsServe: true, domain.ActionsCall("crm"): true,
	}
	for _, s := range scopes {
		if !operator.Allows(s) {
			t.Errorf("operator.Allows(%s) = false, want true", s)
		}
		if got := shop.Allows(s); got != shopAllows[s] {
			t.Errorf("shop.Allows(%s) = %t, want %t", s, got, shopAllows[s])
		}
		if got := ci.Allows(s); got != (s == domain.ScopeContractsCheck) {
			t.Errorf("ci.Allows(%s) = %t", s, got)
		}
		if nobody.Allows(s) {
			t.Errorf("the zero Principal allows %s", s)
		}
	}

	for _, tt := range []struct {
		who  domain.Principal
		name string
		app  domain.AppID
		want bool
	}{
		{operator, "operator", "shop", true},
		{operator, "operator", "crm", true},
		{shop, "shop", "shop", true},
		{shop, "shop", "crm", false},
		{ci, "ci", "shop", false},
		{ci, "ci", "crm", false},
		{nobody, "zero", "shop", false},
		{nobody, "zero", "", false},
	} {
		if got := tt.who.ActsFor(tt.app); got != tt.want {
			t.Errorf("%s.ActsFor(%q) = %t, want %t", tt.name, tt.app, got, tt.want)
		}
	}
}

func TestPrincipalRequire(t *testing.T) {
	t.Parallel()

	shop := domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: []domain.Scope{domain.ScopeContractsPublish}}

	if err := shop.Require(domain.ScopeContractsPublish); err != nil {
		t.Errorf("shop.Require(contracts:publish): %v", err)
	}
	wantForbidden(t, "shop.Require(events:publish)", shop.Require(domain.ScopeEventsPublish),
		domain.ForbiddenError{Scope: domain.ScopeEventsPublish})

	if err := shop.RequireApp("shop"); err != nil {
		t.Errorf("shop.RequireApp(shop): %v", err)
	}
	wantForbidden(t, "shop.RequireApp(crm)", shop.RequireApp("crm"), domain.ForbiddenError{App: "crm"})
}

func TestPrincipalAuthorizePublish(t *testing.T) {
	t.Parallel()

	both := parse(t, `{"koopla":"0.1","app":"shop","version":"1.0.0","transport":{"kind":"websocket"},
		"actions":{"refund":{"input":{"type":"object"},"output":{"type":"object"}}},
		"events":{"order.paid":{"payload":{"type":"object"}}}}`)
	bare := parse(t, `{"koopla":"0.1","app":"shop","version":"1.0.0","transport":{"kind":"websocket"}}`)

	app := func(app domain.AppID, scopes ...domain.Scope) domain.Principal {
		return domain.Principal{Kind: domain.PrincipalApp, App: app, Scopes: scopes}
	}
	tests := []struct {
		name string
		who  domain.Principal
		m    domain.Manifest
		want *domain.ForbiddenError // nil: allowed
	}{
		{"operator", domain.Principal{Kind: domain.PrincipalOperator}, both, nil},
		{"own app with both scopes", app("shop", domain.ScopeActionsServe, domain.ScopeEventsPublish), both, nil},
		{"own app, nothing declared, no scopes", app("shop"), bare, nil},
		{"declared actions without actions:serve", app("shop", domain.ScopeEventsPublish), both, &domain.ForbiddenError{Scope: domain.ScopeActionsServe}},
		{"declared events without events:publish", app("shop", domain.ScopeActionsServe), both, &domain.ForbiddenError{Scope: domain.ScopeEventsPublish}},
		{"another app", app("crm", domain.ScopeActionsServe, domain.ScopeEventsPublish), both, &domain.ForbiddenError{App: "shop"}},
		{"zero principal", domain.Principal{}, bare, &domain.ForbiddenError{App: "shop"}},
	}
	for _, tt := range tests {
		err := tt.who.AuthorizePublish(tt.m)
		if tt.want == nil {
			if err != nil {
				t.Errorf("%s: AuthorizePublish: %v", tt.name, err)
			}
			continue
		}
		wantForbidden(t, tt.name, err, *tt.want)
	}
}

func parse(t *testing.T, doc string) domain.Manifest {
	t.Helper()
	m, err := domain.ParseManifest([]byte(doc))
	if err != nil {
		t.Fatalf("ParseManifest: %v", err)
	}
	return m
}

func wantForbidden(t *testing.T, call string, err error, want domain.ForbiddenError) {
	t.Helper()
	var forbidden *domain.ForbiddenError
	if !errors.As(err, &forbidden) {
		t.Errorf("%s error = %v, want *domain.ForbiddenError", call, err)
		return
	}
	if *forbidden != want {
		t.Errorf("%s: ForbiddenError = %+v, want %+v", call, *forbidden, want)
	}
}

func TestPrincipalRequireCredential(t *testing.T) {
	t.Parallel()

	for name, p := range map[string]domain.Principal{
		"the operator":      {Kind: domain.PrincipalOperator},
		"an app, no scopes": {Kind: domain.PrincipalApp, App: "shop"},
	} {
		if err := p.RequireCredential(); err != nil {
			t.Errorf("%s: RequireCredential = %v, want nil", name, err)
		}
	}
	if err := (domain.Principal{}).RequireCredential(); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("the zero principal: RequireCredential = %v, want ErrUnauthenticated", err)
	}
	var forbidden *domain.ForbiddenError
	if err := (domain.Principal{Kind: domain.PrincipalCI, App: "shop"}).RequireCredential(); !errors.As(err, &forbidden) {
		t.Errorf("a CI token: RequireCredential = %v, want a *ForbiddenError", err)
	}
}

func TestPrincipalCheck(t *testing.T) {
	t.Parallel()

	app := func(scopes ...domain.Scope) domain.Principal {
		return domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: scopes}
	}
	ci := domain.Principal{Kind: domain.PrincipalCI, App: "shop", Scopes: domain.CIScopes()}
	for _, tt := range []struct {
		name string
		who  domain.Principal
		// may is whether RequireCheck passes; forApp is the app
		// AuthorizeCheck refuses, or "" when it allows shop.
		may    bool
		forApp domain.AppID
	}{
		{"the operator", domain.Principal{Kind: domain.PrincipalOperator}, true, ""},
		{"an app token with contracts:check", app(domain.ScopeContractsCheck), true, ""},
		{"an app token with contracts:publish", app(domain.ScopeContractsPublish), true, ""},
		{"an app token with neither", app(domain.ScopeActionsServe), false, ""},
		{"a CI token", ci, true, ""},
		{"a CI token of another app", domain.Principal{Kind: domain.PrincipalCI, App: "crm", Scopes: domain.CIScopes()}, true, "shop"},
		{"an app token of another app", domain.Principal{Kind: domain.PrincipalApp, App: "crm", Scopes: []domain.Scope{domain.ScopeContractsPublish}}, true, "shop"},
		{"the zero principal", domain.Principal{}, false, "shop"},
	} {
		err := tt.who.RequireCheck()
		var forbidden *domain.ForbiddenError
		switch {
		case tt.may && err != nil:
			t.Errorf("%s: RequireCheck = %v, want nil", tt.name, err)
		case !tt.may && (!errors.As(err, &forbidden) || forbidden.Scope != domain.ScopeContractsCheck):
			t.Errorf("%s: RequireCheck = %v, want a *ForbiddenError naming contracts:check", tt.name, err)
		}
		err = tt.who.AuthorizeCheck("shop")
		switch {
		case tt.forApp == "" && err != nil:
			t.Errorf("%s: AuthorizeCheck(shop) = %v, want nil", tt.name, err)
		case tt.forApp != "" && (!errors.As(err, &forbidden) || forbidden.App != tt.forApp):
			t.Errorf("%s: AuthorizeCheck(shop) = %v, want a *ForbiddenError naming shop", tt.name, err)
		}
	}
}

func member(role domain.Role) domain.Principal {
	return domain.Principal{Kind: domain.PrincipalMember, Member: "mem_0000000000000001", Role: role, Token: "tok_0000000000000004"}
}

func TestPrincipalRequireRole(t *testing.T) {
	t.Parallel()

	// Each principal passes the minimums up to the role it holds, and fails
	// the ones above it, naming the minimum.
	for _, tt := range []struct {
		name string
		who  domain.Principal
		max  int // how many of viewer, editor, owner it passes
	}{
		{"the operator", domain.Principal{Kind: domain.PrincipalOperator}, 3},
		{"an owner", member(domain.RoleOwner), 3},
		{"an editor", member(domain.RoleEditor), 2},
		{"a viewer", member(domain.RoleViewer), 1},
		{"a member with no role", member(""), 0},
		{"an app", domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: domain.DefaultScopes()}, 0},
		{"a CI token", domain.Principal{Kind: domain.PrincipalCI, App: "shop", Scopes: domain.CIScopes()}, 0},
		{"the zero Principal", domain.Principal{}, 0},
	} {
		for i, min := range domain.Roles() {
			err := tt.who.RequireRole(min)
			if i < tt.max {
				if err != nil {
					t.Errorf("%s.RequireRole(%s): %v", tt.name, min, err)
				}
				continue
			}
			wantForbidden(t, tt.name+".RequireRole("+string(min)+")", err, domain.ForbiddenError{Role: min})
		}
	}
}

func TestPrincipalAllowsAndActsForByRole(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		who  domain.Principal
		want bool
	}{
		{member(domain.RoleOwner), true},
		{member(domain.RoleEditor), true},
		{member(domain.RoleViewer), false},
		{member(""), false},
	} {
		if got := tt.who.Allows(domain.ScopeContractsPublish); got != tt.want {
			t.Errorf("%s.Allows = %t, want %t", tt.who.Role, got, tt.want)
		}
		if got := tt.who.ActsFor("shop"); got != tt.want {
			t.Errorf("%s.ActsFor = %t, want %t", tt.who.Role, got, tt.want)
		}
		if got := tt.who.RequireCheck() == nil; got != tt.want {
			t.Errorf("%s.RequireCheck passes = %t, want %t", tt.who.Role, got, tt.want)
		}
		if got := tt.who.AuthorizeCheck("shop") == nil; got != tt.want {
			t.Errorf("%s.AuthorizeCheck passes = %t, want %t", tt.who.Role, got, tt.want)
		}
	}
	// Every member reads the call keys, as the operator and apps do.
	if err := member(domain.RoleViewer).RequireCredential(); err != nil {
		t.Errorf("viewer.RequireCredential: %v", err)
	}
}

func TestParseRole(t *testing.T) {
	t.Parallel()

	for _, role := range domain.Roles() {
		if got, err := domain.ParseRole(string(role)); err != nil || got != role {
			t.Errorf("ParseRole(%q) = %q, %v", role, got, err)
		}
	}
	for _, bad := range []string{"", "admin", "Owner", " viewer"} {
		_, err := domain.ParseRole(bad)
		var invalid *domain.InvalidRoleError
		if !errors.As(err, &invalid) || invalid.Role != bad {
			t.Errorf("ParseRole(%q) error = %v, want *InvalidRoleError", bad, err)
		}
	}
	if domain.Role("").AtLeast(domain.RoleViewer) || domain.RoleOwner.AtLeast("") {
		t.Error("a value that isn't a role is at least nothing")
	}
}
