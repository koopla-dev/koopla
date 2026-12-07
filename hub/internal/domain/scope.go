package domain

import (
	"slices"
	"strings"
)

// Scope names one thing an app token may do: area ":" verb [ ":" app-id ]
// (ADR-0007 §5). The token's own app is the resource; a third part names
// another app.
type Scope string

// The scopes the hub grants without an app part.
const (
	// ScopeContractsPublish lets an app publish its manifest, and check it
	// (ADR-0021 §3).
	ScopeContractsPublish Scope = "contracts:publish"
	// ScopeContractsCheck lets a token check its app's manifest against
	// the live one, and nothing else. A CI token has only this scope.
	ScopeContractsCheck Scope = "contracts:check"
	// ScopeActionsServe lets an app offer actions and be sent calls.
	ScopeActionsServe Scope = "actions:serve"
	// ScopeEventsPublish lets an app publish events.
	ScopeEventsPublish Scope = "events:publish"
)

// actionsCallPrefix starts actions:call:<app>, which lets an app call <app>'s
// actions directly.
const actionsCallPrefix = "actions:call:"

// ActionsCall returns the scope that lets an app call app's actions.
func ActionsCall(app AppID) Scope { return Scope(actionsCallPrefix + string(app)) }

// DefaultScopes returns the scopes a pairing code grants when the operator
// names none, sorted. Each call returns a new slice.
func DefaultScopes() []Scope {
	return []Scope{ScopeActionsServe, ScopeContractsPublish, ScopeEventsPublish}
}

// CIScopes returns the scopes of every CI token. Each call returns a new
// slice.
func CIScopes() []Scope { return []Scope{ScopeContractsCheck} }

// ParseScope checks that s is a scope this hub grants. It fails with an
// *InvalidScopeError for anything else, including the scope a later issue
// reserves (events:subscribe:<app>).
//
// It does not check that the app of actions:call:<app> exists: that needs
// the store, so core does it.
func ParseScope(s string) (Scope, error) {
	switch scope := Scope(s); scope {
	case ScopeContractsPublish, ScopeContractsCheck, ScopeActionsServe, ScopeEventsPublish:
		return scope, nil
	default:
		app, ok := strings.CutPrefix(s, actionsCallPrefix)
		if ok && app != "" && !strings.Contains(app, ":") {
			return scope, nil
		}
		return "", &InvalidScopeError{Scope: s}
	}
}

// App returns the app the scope's third part names, or "" when it has none.
func (s Scope) App() AppID {
	if app, ok := strings.CutPrefix(string(s), actionsCallPrefix); ok {
		return AppID(app)
	}
	return ""
}

// SortScopes returns scopes sorted and without duplicates, the form tokens
// and codes keep them in.
func SortScopes(scopes []Scope) []Scope {
	out := slices.Clone(scopes)
	slices.Sort(out)
	return slices.Compact(out)
}
