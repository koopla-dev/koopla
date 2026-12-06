package domain_test

import (
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestParseScope(t *testing.T) {
	t.Parallel()

	accepted := []struct {
		text string
		app  domain.AppID
	}{
		{"contracts:publish", ""},
		{"actions:serve", ""},
		{"events:publish", ""},
		{"actions:call:shop", "shop"},
		{"actions:call:crm-sync", "crm-sync"},
	}
	for _, tt := range accepted {
		got, err := domain.ParseScope(tt.text)
		if err != nil {
			t.Errorf("ParseScope(%q): %v", tt.text, err)
			continue
		}
		if string(got) != tt.text || got.App() != tt.app {
			t.Errorf("ParseScope(%q) = %q with app %q, want app %q", tt.text, got, got.App(), tt.app)
		}
	}

	refused := []struct{ name, text string }{
		{"reserved for CI tokens (BORG-409)", "contracts:check"},
		{"reserved: events:subscribe", "events:subscribe:shop"},
		{"unknown", "admin:everything"},
		{"unknown verb", "actions:delete"},
		{"empty", ""},
		{"area only", "actions"},
		{"call without an app", "actions:call"},
		{"call with an empty app", "actions:call:"},
		{"too many parts", "actions:call:shop:extra"},
		{"app on a scope that takes none", "actions:serve:shop"},
		{"upper case", "Actions:Serve"},
		{"spaces", " actions:serve"},
	}
	for _, tt := range refused {
		_, err := domain.ParseScope(tt.text)
		var invalid *domain.InvalidScopeError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: ParseScope(%q) error = %v, want *domain.InvalidScopeError", tt.name, tt.text, err)
			continue
		}
		if invalid.Scope != tt.text {
			t.Errorf("%s: InvalidScopeError.Scope = %q, want %q", tt.name, invalid.Scope, tt.text)
		}
	}
}

func TestSortScopes(t *testing.T) {
	t.Parallel()

	got := domain.SortScopes([]domain.Scope{"events:publish", "actions:serve", "events:publish", "actions:call:shop"})
	want := []domain.Scope{"actions:call:shop", "actions:serve", "events:publish"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("SortScopes mismatch (-want +got):\n%s", diff)
	}
}

func TestDefaultScopes(t *testing.T) {
	t.Parallel()

	want := []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsPublish, domain.ScopeEventsPublish}
	if diff := cmp.Diff(want, domain.DefaultScopes()); diff != "" {
		t.Errorf("DefaultScopes mismatch (-want +got):\n%s", diff)
	}
	// Callers get their own copy.
	domain.DefaultScopes()[0] = "x"
	if domain.DefaultScopes()[0] != domain.ScopeActionsServe {
		t.Error("DefaultScopes returns a shared slice")
	}
}
