package compat

import (
	"cmp"
	"slices"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/mapping"
)

// users are the rules that name the app being compared, with what their maps
// read and set, computed once per Compare.
type users []user

type user struct {
	rule Rule
	// on and call report whether the rule's on and call name the app.
	on, call bool
	reads    []mapping.Read
	sets     []string // the map's entries, sorted
}

// usersOf keeps the rules that name app at on, call or both.
func usersOf(app string, rules []Rule) users {
	var out users
	for _, r := range rules {
		u := user{rule: r, on: r.On.App == app, call: r.Call.App == app}
		if !u.on && !u.call {
			continue
		}
		if r.Map != nil {
			u.reads, u.sets = r.Map.Reads(), r.Map.Fields()
		}
		out = append(out, u)
	}
	slices.SortStableFunc(out, func(a, b user) int { return cmp.Compare(a.rule.ID, b.rule.ID) })
	return out
}

// of returns the rules that use a finding, sorted by id (ADR-0020 §5).
// loops are where the walk of the finding's at stopped at a recursive $ref.
func (us users) of(f Finding, loops []loop) []Use {
	out := []Use{}
	// The compared manifests are valid, so at has one of the forms of
	// Finding.At.
	tokens, _ := jsonpointer.Tokens(f.At)
	if len(tokens) < 2 {
		return out
	}
	kind, name := tokens[0], tokens[1]
	for _, u := range us {
		var (
			fields []string
			used   bool
		)
		switch {
		case kind == "events" && u.on && u.rule.On.Name == name:
			if len(tokens) == 2 {
				fields, used = []string{}, true
			} else {
				fields = u.reading(f.Path, loops)
				used = len(fields) > 0
			}
		case kind == "actions" && u.call && u.rule.Call.Name == name:
			switch {
			case len(tokens) == 2:
				fields, used = []string{}, true
			case tokens[2] == "input":
				fields, used = u.setting(f, loops)
			}
		}
		if used {
			out = append(out, Use{Rule: u.rule.ID, Fields: fields})
		}
	}
	return out
}

// reading returns the map entries that read the payload at path: an entry
// reads a path Q where path starts with Q or Q starts with path, Q as
// written or through the loops it passes, or its reads are incomplete.
func (u user) reading(path []string, loops []loop) []string {
	out := []string{}
	for _, r := range u.reads {
		if !r.Complete || slices.ContainsFunc(r.Paths, func(q []string) bool {
			return slices.ContainsFunc(unroll(q, loops), func(q []string) bool {
				return startsWith(path, q) || startsWith(q, path)
			})
		}) {
			out = append(out, r.Field)
		}
	}
	return out
}

// setting reports whether a rule that calls the action uses a finding in
// its input, and through which map entries: the input's root, a field its
// map sets and what is inside it, through the loops it passes, or a
// top-level field made required.
func (u user) setting(f Finding, loops []loop) (fields []string, used bool) {
	if len(f.Path) == 0 {
		return []string{}, true
	}
	for _, name := range u.sets {
		if slices.ContainsFunc(unroll([]string{name}, loops), func(set []string) bool {
			return startsWith(f.Path, set)
		}) {
			fields = append(fields, name)
		}
	}
	if len(fields) > 0 {
		return fields, true
	}
	required := f.Code == CodeRequiredAdded || (f.Code == CodeFieldAdded && f.Effect == Breaking)
	if required && len(f.Path) == 1 {
		return []string{}, true
	}
	return nil, false
}

// unroll returns path and each path it leads to through loops: where a loop
// starts at a prefix of the path, the rest of the path continues from where
// the loop leads. Each step is shorter, so it ends.
func unroll(path []string, loops []loop) [][]string {
	out := [][]string{path}
	for {
		i := slices.IndexFunc(loops, func(l loop) bool { return startsWith(path, l.from) })
		if i < 0 {
			return out
		}
		path = append(slices.Clone(loops[i].to), path[len(loops[i].from):]...)
		out = append(out, path)
	}
}

// startsWith reports whether path starts with prefix.
func startsWith(path, prefix []string) bool {
	return len(prefix) <= len(path) && slices.Equal(path[:len(prefix)], prefix)
}
