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

	found := &findings{}
	compareMembers(found, b, a, "actions", []string{"input", "output"})
	compareMembers(found, b, a, "events", []string{"payload"})

	users := usersOf(app, rules)
	for i := range found.list {
		found.list[i].Rules = users.of(found.list[i])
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

// compareMembers compares the actions or the events of two manifests: each
// one removed or added, and the schemas of each one in both.
func compareMembers(found *findings, b, a map[string]any, member string, schemas []string) {
	bm, _ := b[member].(map[string]any)
	am, _ := a[member].(map[string]any)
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
			w := walk{before: flattener{doc: b}, after: flattener{doc: a}, at: jsonpointer.New(member, name, schema), end: e, found: found}
			w.compare([]any{bd[schema]}, []any{ad[schema]}, []string{}, 0)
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
