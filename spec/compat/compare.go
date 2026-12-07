package compat

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// ErrDifferentApps means before and after have different app ids.
var ErrDifferentApps = errors.New("compat: the manifests belong to different apps")

// Compare compares after with before, two versions of one app's manifest,
// and finds which of rules use each change (README §6). Rules that name the
// app at neither end are ignored. It fails with an error wrapping
// ErrDifferentApps when the manifests belong to different apps.
func Compare(before, after *validate.CheckedManifest, rules []Rule) (Report, error) {
	b, err := decode(before.Document())
	if err != nil {
		return Report{}, fmt.Errorf("compat: before: %w", err)
	}
	a, err := decode(after.Document())
	if err != nil {
		return Report{}, fmt.Errorf("compat: after: %w", err)
	}
	app, _ := b["app"].(string)
	if afterApp, _ := a["app"].(string); afterApp != app {
		return Report{}, fmt.Errorf("%w: %q and %q", ErrDifferentApps, app, afterApp)
	}

	c := comparison{
		found:   &findings{},
		total:   &meter{left: maxTotalNodes},
		changed: changedRefs(flattener{doc: b}, flattener{doc: a}),
		before:  b,
		after:   a,
	}
	c.members("actions", []string{"input", "output"})
	c.members("events", []string{"payload"})

	found := c.found
	users := usersOf(app, rules)
	for i := range found.list {
		found.list[i].Rules = users.of(found.list[i], found.loops[found.list[i].At])
	}
	slices.SortFunc(found.list, func(x, y Finding) int {
		if c := strings.Compare(x.At, y.At); c != 0 {
			return c
		}
		if c := slices.Compare(x.Path, y.Path); c != 0 {
			return c
		}
		return strings.Compare(string(x.Code), string(y.Code))
	})
	return Report{Findings: found.list}, nil
}

// comparison is one Compare: the two decoded manifests, what it found, the
// budget all its walks share, and the $refs whose schemas changed.
type comparison struct {
	before, after map[string]any
	found         *findings
	total         *meter          // the budget all its walks share
	changed       map[string]bool // the $refs whose schemas changed
}

// members compares the actions or the events of two manifests: each one
// removed or added, and the schemas of each one in both.
func (c comparison) members(member string, schemas []string) {
	found := c.found
	bm, _ := c.before[member].(map[string]any)
	am, _ := c.after[member].(map[string]any)
	removed, added := CodeActionRemoved, CodeActionAdded
	if member == "events" {
		removed, added = CodeEventRemoved, CodeEventAdded
	}

	for _, name := range slices.Sorted(maps.Keys(bm)) {
		at := jsonpointer.New(member, name)
		ad, ok := am[name].(map[string]any)
		if !ok {
			found.add(Finding{Code: removed, Effect: Breaking, At: at, Path: []string{}, Reason: "removed"})
			continue
		}
		bd, _ := bm[name].(map[string]any)
		for _, schema := range schemas {
			e := gives
			if schema == "input" {
				e = accepts
			}
			m := &meter{left: maxNodes, total: c.total}
			w := walk{
				before: flattener{doc: c.before, meter: m}, after: flattener{doc: c.after, meter: m},
				at: jsonpointer.New(member, name, schema), end: e, found: found, meter: m,
				changed: c.changed, open: map[string][]string{},
			}
			w.run(bd[schema], ad[schema])
		}
	}
	for _, name := range slices.Sorted(maps.Keys(am)) {
		if _, ok := bm[name]; !ok {
			found.add(Finding{Code: added, Effect: Safe, At: jsonpointer.New(member, name), Path: []string{}, Reason: "added"})
		}
	}
}

// decode decodes a manifest, keeping numbers as written.
func decode(doc []byte) (map[string]any, error) {
	dec := json.NewDecoder(bytes.NewReader(doc))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	return m, nil
}
