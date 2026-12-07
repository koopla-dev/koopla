package compat

import (
	"encoding/json"
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"strings"
)

// bounds are a node's bounds, each the tightest of its parts, and its
// pattern and multipleOf, compared for equality only (ADR-0020 §3.3).
type bounds struct {
	lower, upper limit // minimum with exclusiveMinimum, maximum with exclusiveMaximum
	// counts are minLength, maxLength, minItems, maxItems, minProperties and
	// maxProperties, in the order of countKeywords.
	counts       [len(countKeywords)]*big.Float
	uniqueItems  bool
	closed       bool     // additionalProperties: false
	patterns     []string // sorted
	multiplesOfs []string // canonical, sorted
}

// countKeywords are the bounds on a length or a count: a min is tighter when
// it is higher, and a max when it is lower.
var countKeywords = [...]string{"minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"}

// limit is a lower or an upper bound on a number. A nil value is none.
type limit struct {
	value     *big.Float
	exclusive bool
}

// direction is how a change moves the set of values allowed.
type direction int

const (
	same direction = iota
	wider
	narrower
	neither
)

// join is the direction of two changes made together.
func (d direction) join(e direction) direction {
	switch {
	case d == same:
		return e
	case e == same || d == e:
		return d
	}
	return neither
}

// add tightens b with the bounds of one part.
func (b *bounds) add(s map[string]any) {
	if v, ok := num(s["minimum"]); ok {
		b.lower = tighter(b.lower, limit{value: v}, 1)
	}
	if v, ok := num(s["exclusiveMinimum"]); ok {
		b.lower = tighter(b.lower, limit{value: v, exclusive: true}, 1)
	}
	if v, ok := num(s["maximum"]); ok {
		b.upper = tighter(b.upper, limit{value: v}, -1)
	}
	if v, ok := num(s["exclusiveMaximum"]); ok {
		b.upper = tighter(b.upper, limit{value: v, exclusive: true}, -1)
	}
	for i, k := range countKeywords {
		v, ok := num(s[k])
		if !ok {
			continue
		}
		isMin := strings.HasPrefix(k, "min")
		if c := b.counts[i]; c == nil || (isMin && v.Cmp(c) > 0) || (!isMin && v.Cmp(c) < 0) {
			b.counts[i] = v
		}
	}
	if s["uniqueItems"] == true {
		b.uniqueItems = true
	}
	if s["additionalProperties"] == false {
		b.closed = true
	}
	if p, ok := s["pattern"].(string); ok && !slices.Contains(b.patterns, p) {
		b.patterns = append(b.patterns, p)
		slices.Sort(b.patterns)
	}
	if m, ok := s["multipleOf"].(json.Number); ok {
		if c := canonical(m); !slices.Contains(b.multiplesOfs, c) {
			b.multiplesOfs = append(b.multiplesOfs, c)
			slices.Sort(b.multiplesOfs)
		}
	}
}

func num(v any) (*big.Float, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return nil, false
	}
	return number(n)
}

// tighter returns the tighter of two limits: sign is 1 for lower limits,
// where higher is tighter, and -1 for upper ones.
func tighter(a, b limit, sign int) limit {
	if a.value == nil {
		return b
	}
	if c := a.value.Cmp(b.value) * sign; c > 0 || (c == 0 && a.exclusive) {
		return a
	}
	return b
}

// compareLimits says how a limit moved from a to b: sign is 1 for lower
// limits and -1 for upper ones.
func compareLimits(a, b limit, sign int) direction {
	switch {
	case a.value == nil && b.value == nil:
		return same
	case a.value == nil:
		return narrower
	case b.value == nil:
		return wider
	}
	if c := a.value.Cmp(b.value) * sign; c != 0 {
		if c > 0 {
			return wider
		}
		return narrower
	}
	switch {
	case a.exclusive == b.exclusive:
		return same
	case a.exclusive:
		return wider
	default:
		return narrower
	}
}

// diff compares the bounds of before (b) and after (a). It returns the
// direction of every change together, and each change for people, such as
// "minimum > 0 → ≥ 0".
func (b bounds) diff(a bounds) (direction, []string) {
	d := same
	var changes []string
	note := func(dir direction, name, before, after string) {
		if dir != same {
			d = d.join(dir)
			changes = append(changes, fmt.Sprintf("%s %s → %s", name, before, after))
		}
	}

	note(compareLimits(b.lower, a.lower, 1), "minimum", b.lower.text(">", "≥"), a.lower.text(">", "≥"))
	note(compareLimits(b.upper, a.upper, -1), "maximum", b.upper.text("<", "≤"), a.upper.text("<", "≤"))
	for i, k := range countKeywords {
		sign := -1
		if strings.HasPrefix(k, "min") {
			sign = 1
		}
		note(compareLimits(limit{value: b.counts[i]}, limit{value: a.counts[i]}, sign), k, countText(b.counts[i]), countText(a.counts[i]))
	}
	note(flagDirection(b.uniqueItems, a.uniqueItems), "uniqueItems", strconv.FormatBool(b.uniqueItems), strconv.FormatBool(a.uniqueItems))
	note(flagDirection(b.closed, a.closed), "additionalProperties", strconv.FormatBool(!b.closed), strconv.FormatBool(!a.closed))
	if !slices.Equal(b.patterns, a.patterns) {
		note(neither, "pattern", quoted(b.patterns), quoted(a.patterns))
	}
	if !slices.Equal(b.multiplesOfs, a.multiplesOfs) {
		note(neither, "multipleOf", listed(b.multiplesOfs), listed(a.multiplesOfs))
	}
	return d, changes
}

// flagDirection says how a flag that only narrows when set moved.
func flagDirection(before, after bool) direction {
	switch {
	case before == after:
		return same
	case after:
		return narrower
	default:
		return wider
	}
}

func (l limit) text(exclusive, inclusive string) string {
	switch {
	case l.value == nil:
		return "none"
	case l.exclusive:
		return exclusive + " " + l.value.Text('g', -1)
	default:
		return inclusive + " " + l.value.Text('g', -1)
	}
}

func countText(v *big.Float) string {
	if v == nil {
		return "none"
	}
	return v.Text('g', -1)
}

func quoted(patterns []string) string {
	if len(patterns) == 0 {
		return "none"
	}
	out := make([]string, len(patterns))
	for i, p := range patterns {
		out[i] = strconv.Quote(p)
	}
	return strings.Join(out, " and ")
}

func listed(values []string) string {
	if len(values) == 0 {
		return "none"
	}
	return strings.Join(values, " and ")
}
