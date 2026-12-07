package compat

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// maxDepth is how deep the walk compares schemas node by node, as in
// validate's Lookup and Samples. Below it, subtrees are compared as
// canonical JSON (ADR-0020 §3.5).
const maxDepth = 8

// end is which way values flow at an input, an output or a payload
// (ADR-0020 §4).
type end int

const (
	// accepts is an action's input: accepting less is breaking.
	accepts end = iota
	// gives is an action's output or an event's payload: giving more is
	// breaking.
	gives
)

// effect is the effect of a change that moves the values allowed in dir.
func (e end) effect(dir direction) Effect {
	if (e == accepts && dir == wider) || (e == gives && dir == narrower) {
		return Safe
	}
	return Breaking
}

// walk compares the schemas of one input, output or payload in two
// manifests, and collects its findings.
type walk struct {
	before, after flattener
	at            string
	end           end
	found         *findings
}

// compare compares the schemas at path, each flattened together, at a depth
// of property and items steps from the root.
func (w walk) compare(before, after []any, path []string, depth int) {
	if depth > maxDepth {
		// $refs stay unresolved, so a recursive schema ends here.
		if canonical(before) != canonical(after) {
			w.add(CodeSchemaChanged, Breaking, path, "changed below a depth of 8")
		}
		return
	}
	b, a := w.before.flatten(before), w.after.flatten(after)

	if b.types != a.types {
		w.add(CodeTypeChanged, w.end.effect(typesDirection(b.types, a.types)), path, b.types.String()+" → "+a.types.String())
	}
	if dir, reason := valuesDiff(b.values, a.values); dir != same {
		w.add(CodeValuesChanged, w.end.effect(dir), path, reason)
	}
	if dir, changes := b.bounds.diff(a.bounds); dir != same {
		w.add(CodeConstraintChanged, w.end.effect(dir), path, strings.Join(changes, ", "))
	}
	if changed := wholeDiff(b.whole, a.whole); len(changed) > 0 {
		w.add(CodeSchemaChanged, Breaking, path, strings.Join(changed, ", "))
	}
	w.properties(b, a, path, depth)
	if len(b.items) > 0 || len(a.items) > 0 {
		w.compare(b.items, a.items, path, depth+1)
	}
}

// properties compares the properties of two nodes: removed, added, required
// or not, and each one declared on both sides.
func (w walk) properties(b, a node, path []string, depth int) {
	names := slices.Sorted(maps.Keys(b.properties))
	for name := range a.properties {
		if _, ok := b.properties[name]; !ok {
			names = append(names, name)
		}
	}
	for name := range b.required {
		names = append(names, name)
	}
	for name := range a.required {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range slices.Compact(names) {
		at := append(slices.Clip(path), name)
		bp, inBefore := b.properties[name]
		ap, inAfter := a.properties[name]
		switch {
		case inBefore && !inAfter:
			w.add(CodeFieldRemoved, Breaking, at, "removed")
		case !inBefore && inAfter:
			effect, reason := Safe, "added"
			if a.required[name] {
				reason = "added, required"
				if w.end == accepts {
					effect = Breaking
				}
			}
			w.add(CodeFieldAdded, effect, at, reason)
		default:
			switch {
			case !b.required[name] && a.required[name]:
				w.add(CodeRequiredAdded, w.end.effect(narrower), at, "now required")
			case b.required[name] && !a.required[name]:
				w.add(CodeRequiredRemoved, w.end.effect(wider), at, "no longer required")
			}
			if inBefore {
				w.compare(bp, ap, at, depth+1)
			}
		}
	}
}

func (w walk) add(code Code, effect Effect, path []string, reason string) {
	w.found.add(Finding{Code: code, Effect: effect, At: w.at, Path: slices.Clone(path), Reason: reason})
}

// typesDirection says how the set of types moved from b to a.
func typesDirection(b, a types) direction {
	switch {
	case b == a:
		return same
	case a&b == b:
		return wider
	case a&b == a:
		return narrower
	}
	return neither
}

// valuesDiff says how the values allowed moved from b to a, nil being any
// value, and how for people.
func valuesDiff(b, a []string) (direction, string) {
	switch {
	case b == nil && a == nil:
		return same, ""
	case b == nil:
		return narrower, "any value → " + valuesText(a)
	case a == nil:
		return wider, valuesText(b) + " → any value"
	}
	var removed, added []string
	for _, v := range b {
		if _, ok := slices.BinarySearch(a, v); !ok {
			removed = append(removed, v)
		}
	}
	for _, v := range a {
		if _, ok := slices.BinarySearch(b, v); !ok {
			added = append(added, v)
		}
	}
	var parts []string
	if len(removed) > 0 {
		parts = append(parts, strings.Join(removed, ", ")+" removed")
	}
	if len(added) > 0 {
		parts = append(parts, strings.Join(added, ", ")+" added")
	}
	switch {
	case len(removed) == 0 && len(added) == 0:
		return same, ""
	case len(removed) == 0:
		return wider, strings.Join(parts, ", ")
	case len(added) == 0:
		return narrower, strings.Join(parts, ", ")
	}
	return neither, strings.Join(parts, ", ")
}

func valuesText(values []string) string {
	if len(values) == 0 {
		return "no value"
	}
	return strings.Join(values, ", ")
}

// wholeDiff names each keyword compared whole that differs, as "anyOf
// changed", "not added" or "not removed".
func wholeDiff(b, a map[string][]string) []string {
	var out []string
	for _, k := range wholeKeywords {
		bv, av := b[k], a[k]
		switch {
		case slices.Equal(bv, av):
		case len(bv) == 0:
			out = append(out, k+" added")
		case len(av) == 0:
			out = append(out, k+" removed")
		default:
			out = append(out, k+" changed")
		}
	}
	return out
}

// findings collects findings, merging two at one at, path and code: the
// reasons join with "; ", and the effect is breaking if either is
// (ADR-0020 §3.4).
type findings struct {
	list  []Finding
	index map[string]int
}

func (fs *findings) add(f Finding) {
	key := fmt.Sprintf("%s\x00%q\x00%s", f.At, f.Path, f.Code)
	if i, ok := fs.index[key]; ok {
		prev := &fs.list[i]
		prev.Reason += "; " + f.Reason
		if f.Effect == Breaking {
			prev.Effect = Breaking
		}
		return
	}
	if fs.index == nil {
		fs.index = map[string]int{}
	}
	fs.index[key] = len(fs.list)
	fs.list = append(fs.list, f)
}
