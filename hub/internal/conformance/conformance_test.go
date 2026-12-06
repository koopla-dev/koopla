// Package conformance runs the hub against the shared fixtures in spec/fixtures
// (ADR-0001 §9). In P0 it only checks that every fixture parses as JSON;
// BORG-391 replaces that with real behaviour.
package conformance_test

import (
	"encoding/json"
	"io/fs"
	"path"
	"testing"

	"github.com/koopla-dev/koopla/spec"
)

func TestFixtures(t *testing.T) {
	t.Parallel()

	var fixtures []string
	err := fs.WalkDir(spec.Fixtures, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && path.Ext(name) == ".json" {
			fixtures = append(fixtures, name)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk spec fixtures: %v", err)
	}

	// Zero fixtures pass in P0. BORG-391 turns an empty directory into a failure.
	t.Logf("conformance: %d fixture(s)", len(fixtures))

	for _, name := range fixtures {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			raw, err := fs.ReadFile(spec.Fixtures, name)
			if err != nil {
				t.Fatalf("read %s: %v", name, err)
			}
			if !json.Valid(raw) {
				t.Errorf("%s is not valid JSON", name)
			}
		})
	}
}
