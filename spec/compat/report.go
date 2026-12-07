// Package compat compares two versions of an app's manifest and finds which
// rules use each change (README §6, ADR-0020).
//
// It is pure: the same inputs give the same report, in the same order, with
// no I/O and no clock.
package compat

import (
	"slices"

	"github.com/koopla-dev/koopla/spec/mapping"
)

// Rule is what Compare reads of a rule.
type Rule struct {
	ID string
	// On is the event: {App: "shop", Name: "order.paid"}.
	On Ref
	// Call is the action: {App: "invoicer", Name: "create_invoice"}.
	Call Ref
	// Map is the rule's compiled map. Nil is an empty map.
	Map *mapping.Mapping
}

// Ref names an app's event or action.
type Ref struct{ App, Name string }

// Report is every change from one manifest version to the next.
type Report struct {
	// Findings are sorted by At, then Path (name by name, a path before the
	// longer paths it starts), then Code. At most one has a given At, Path
	// and Code.
	Findings []Finding
}

// Breaking reports whether any finding is breaking, so the new version needs
// a new major version (README §6), whether or not a rule uses it.
func (r Report) Breaking() bool {
	return slices.ContainsFunc(r.Findings, func(f Finding) bool { return f.Effect == Breaking })
}

// Affected returns the ids of the rules that use at least one breaking
// finding, sorted. These are the rules a hub pauses (BORG-408) and the ones
// that make koopla test fail (BORG-409).
func (r Report) Affected() []string {
	out := []string{}
	for _, f := range r.Findings {
		if f.Effect != Breaking {
			continue
		}
		for _, u := range f.Rules {
			out = append(out, u.Rule)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// Finding is one change, at one field of one action's input or output or one
// event's payload, or one action or event as a whole.
type Finding struct {
	Code   Code
	Effect Effect
	// At points into the manifest: "/actions/<name>" or "/events/<name>" for
	// an added or removed action or event, otherwise
	// "/actions/<name>/input", "/actions/<name>/output" or
	// "/events/<name>/payload".
	At string
	// Path is the field, as member names from the root of the value At
	// describes. Steps into arrays are implicit, as in a map (README §9):
	// lines.qty is qty in each item of lines. Empty for the value's root and
	// for a whole action or event.
	Path []string
	// Reason says what changed in one line, for people, written to follow
	// the field's name: "number → string", "removed", "now required".
	Reason string
	// Rules are the rules that use the field, sorted by id. Empty when no
	// rule uses it: the change is reported and harms nothing.
	Rules []Use
}

// Used reports whether a rule uses the finding.
func (f Finding) Used() bool { return len(f.Rules) > 0 }

// Use is one rule's use of a finding.
type Use struct {
	Rule string
	// Fields are the rule's map entries that read or set the changed field,
	// sorted. Empty when the rule uses it as a whole: the action or event
	// itself, the input's root, or a newly required input field it doesn't
	// map.
	Fields []string
}

// Effect says whether a change can break a call or an event that worked.
type Effect string

// The effects of a change (README §6).
const (
	// Safe means every call and event that worked still works.
	Safe Effect = "safe"
	// Breaking means a call or event that worked can fail.
	Breaking Effect = "breaking"
)

// Code says what changed (ADR-0020 §3).
type Code string

// The codes of a finding.
const (
	CodeActionRemoved     Code = "action_removed"
	CodeActionAdded       Code = "action_added"
	CodeEventRemoved      Code = "event_removed"
	CodeEventAdded        Code = "event_added"
	CodeFieldRemoved      Code = "field_removed"
	CodeFieldAdded        Code = "field_added"
	CodeRequiredAdded     Code = "required_added"
	CodeRequiredRemoved   Code = "required_removed"
	CodeTypeChanged       Code = "type_changed"
	CodeValuesChanged     Code = "values_changed"
	CodeConstraintChanged Code = "constraint_changed"
	CodeSchemaChanged     Code = "schema_changed"
)

// Codes returns every code, in the order of ADR-0020 §3.
func Codes() []Code {
	return []Code{
		CodeActionRemoved, CodeActionAdded, CodeEventRemoved, CodeEventAdded,
		CodeFieldRemoved, CodeFieldAdded, CodeRequiredAdded, CodeRequiredRemoved,
		CodeTypeChanged, CodeValuesChanged, CodeConstraintChanged, CodeSchemaChanged,
	}
}
