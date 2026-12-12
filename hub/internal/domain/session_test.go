package domain_test

import (
	"errors"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestRequireSession(t *testing.T) {
	t.Parallel()

	serve := []domain.Scope{domain.ScopeActionsServe, domain.ScopeEventsPublish}
	tests := []struct {
		name string
		who  domain.Principal
		ok   bool
	}{
		{"the app with actions:serve", domain.Principal{Kind: domain.PrincipalApp, App: "notifier", Scopes: serve}, true},
		{"the operator", domain.Principal{Kind: domain.PrincipalOperator}, false},
		{"a CI token", domain.Principal{Kind: domain.PrincipalCI, App: "notifier", Scopes: []domain.Scope{domain.ScopeContractsCheck}}, false},
		{"another app", domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: serve}, false},
		{"no actions:serve", domain.Principal{Kind: domain.PrincipalApp, App: "notifier", Scopes: []domain.Scope{domain.ScopeEventsPublish}}, false},
		{"nobody", domain.Principal{}, false},
	}
	for _, tt := range tests {
		err := tt.who.RequireSession("notifier")
		var forbidden *domain.ForbiddenError
		switch {
		case tt.ok && err != nil:
			t.Errorf("%s: RequireSession = %v, want nil", tt.name, err)
		case !tt.ok && !errors.As(err, &forbidden):
			t.Errorf("%s: RequireSession = %v, want a *domain.ForbiddenError", tt.name, err)
		}
	}
}
