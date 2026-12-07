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

// The budgets of nodes read (ADR-0020 §3.5): each input, output or payload
// reads at most maxNodes, and one Compare at most maxTotalNodes in all, so a
// manifest whose shared schemas fan out can't make it run for long.
const (
	maxNodes      = 10_000
	maxTotalNodes = 50_000
)

// meter counts the nodes a walk has left to read, within the total left to
// its Compare.
type meter struct {
	left  int
	total *meter // nil for the total itself
	// over reports whether a node went unread: the walk is incomplete.
	over bool
}

// spend takes one node from the budgets, and reports false when either has
// none left.
func (m *meter) spend() bool {
	if m.left == 0 || (m.total != nil && !m.total.spend()) {
		m.over = true
		return false
	}
	m.left--
	return true
}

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
	meter         *meter
	// changed holds each $ref whose schema differs between the manifests.
	changed map[string]bool
	// open holds each pair of schemas being compared on the way down, by
	// their canonical JSON, with its path.
	open map[string][]string
}

// run compares the schemas of the input, output or payload. When the budget
// runs out, a change it may not have read is one breaking schema_changed at
// the root, by §4's caution.
//
// Its findings so far are incomplete then, so they give way to that one.
func (w *walk) run(before, after any) {
	if !w.differs(before, after) {
		return
	}
	start := len(w.found.list)
	w.compare([]any{before}, []any{after}, []string{}, 0)
	if w.meter.over {
		w.found.drop(w.at, start)
		w.add(CodeSchemaChanged, Breaking, []string{}, "too large to compare node by node")
	}
}

// differs reports whether two schemas differ as written, or in a schema
// their $refs reach.
func (w *walk) differs(before, after any) bool {
	return canonical(before) != canonical(after) || w.reachesChange(before)
}

// reachesChange reports whether a $ref in v names a schema that changed.
func (w *walk) reachesChange(v any) bool {
	return slices.ContainsFunc(refsIn(v, map[string]bool{}, nil), func(ref string) bool { return w.changed[ref] })
}

// changedRefs returns each $ref in either manifest whose schema differs
// between them, itself or in a schema its $refs reach. It reads each schema
// a $ref names once per manifest.
func changedRefs(before, after flattener) map[string]bool {
	seen := map[string]bool{}
	queue := refsIn(after.doc, seen, refsIn(before.doc, seen, nil))
	users := map[string][]string{} // a $ref → the $refs whose schemas hold it
	var changed []string
	for len(queue) > 0 {
		ref := queue[0]
		queue = queue[1:]
		b, _ := before.resolve(ref)
		a, _ := after.resolve(ref)
		if canonical(b) != canonical(a) {
			changed = append(changed, ref)
		}
		for _, inner := range refsIn(a, map[string]bool{}, refsIn(b, map[string]bool{}, nil)) {
			users[inner] = append(users[inner], ref)
			if !seen[inner] {
				seen[inner] = true
				queue = append(queue, inner)
			}
		}
	}
	out := map[string]bool{}
	for len(changed) > 0 {
		ref := changed[0]
		changed = changed[1:]
		if out[ref] {
			continue
		}
		out[ref] = true
		changed = append(changed, users[ref]...)
	}
	return out
}

// refsIn appends to out each $ref in v that isn't in seen, and marks it seen.
func refsIn(v any, seen map[string]bool, out []string) []string {
	switch v := v.(type) {
	case map[string]any:
		if ref, ok := v["$ref"].(string); ok && !seen[ref] {
			seen[ref] = true
			out = append(out, ref)
		}
		for _, x := range v {
			out = refsIn(x, seen, out)
		}
	case []any:
		for _, x := range v {
			out = refsIn(x, seen, out)
		}
	}
	return out
}

// compare compares the schemas at path, each flattened together, at a depth
// of property and items steps from the root.
//
// A pair of schemas already being compared further up is a loop through a
// recursive $ref: its findings are reported there, so the walk stops and
// records the loop for the rules that read through it (ADR-0020 §3.5, §5).
func (w *walk) compare(before, after []any, path []string, depth int) {
	cb, ca := canonical(before), canonical(after)
	if cb == ca && !w.reachesChange(before) {
		return // the same schemas, and every $ref in them names the same
	}
	key := cb + "\x00" + ca
	if from, ok := w.open[key]; ok {
		if len(from) < len(path) {
			w.found.loop(w.at, path, from)
		}
		return
	}
	if !w.meter.spend() {
		return
	}
	if depth > maxDepth {
		// $refs stay unresolved, so a recursive schema ends here.
		if canonical(before) != canonical(after) {
			w.add(CodeSchemaChanged, Breaking, path, "changed below a depth of 8")
		}
		return
	}
	w.open[key] = path
	defer delete(w.open, key)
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
func (w *walk) properties(b, a node, path []string, depth int) {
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

func (w *walk) add(code Code, effect Effect, path []string, reason string) {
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
	// loops are where each walk stopped at a recursive $ref, by at.
	loops map[string][]loop
}

// loop says that the schema at from is the schema at to, a shorter path:
// what lies under from is what lies under to.
type loop struct{ from, to []string }

// drop removes the findings of at from the start-th on, and the loops of at.
// A walk adds the findings of its at only, so they are the last ones.
func (fs *findings) drop(at string, start int) {
	for _, f := range fs.list[start:] {
		delete(fs.index, findingKey(f))
	}
	fs.list = fs.list[:start]
	delete(fs.loops, at)
}

func (fs *findings) loop(at string, from, to []string) {
	l := loop{from: slices.Clone(from), to: slices.Clone(to)}
	if slices.ContainsFunc(fs.loops[at], func(m loop) bool {
		return slices.Equal(m.from, l.from) && slices.Equal(m.to, l.to)
	}) {
		return
	}
	if fs.loops == nil {
		fs.loops = map[string][]loop{}
	}
	fs.loops[at] = append(fs.loops[at], l)
}

func (fs *findings) add(f Finding) {
	key := findingKey(f)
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

// findingKey is what at most one finding has: its at, path and code.
func findingKey(f Finding) string { return fmt.Sprintf("%s\x00%q\x00%s", f.At, f.Path, f.Code) }
