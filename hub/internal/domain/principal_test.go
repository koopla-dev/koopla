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

	operator := domain.Principal{Kind: domain.PrincipalOperator}
	shop := domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: []domain.Scope{domain.ScopeContractsPublish}}

	if err := operator.RequireOperator(); err != nil {
		t.Errorf("operator.RequireOperator: %v", err)
	}
	wantForbidden(t, "shop.RequireOperator", shop.RequireOperator(), domain.ForbiddenError{})
	wantForbidden(t, "zero.RequireOperator", domain.Principal{}.RequireOperator(), domain.ForbiddenError{})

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
