// The spec checks itself (ADR-0003 §5): the schema ids name the spec version,
// every JSON example in README.md is a fixture, and every §6 row has a
// compatibility pair. The fixtures themselves run through spec/conformance
// (ADR-0004 §4).
package spec_test

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec"
)

// schemas are the spec's JSON Schemas, by file name.
var schemas = []struct {
	file   string
	schema []byte
}{
	{file: "manifest.schema.json", schema: spec.ManifestSchema},
	{file: "call.schema.json", schema: spec.CallSchema},
	{file: "event.schema.json", schema: spec.EventSchema},
	{file: "rule.schema.json", schema: spec.RuleSchema},
	{file: "hub-api.schema.json", schema: spec.HubAPISchema},
}

func TestSchemaIDsNameTheSpecVersion(t *testing.T) {
	t.Parallel()

	manifest := unmarshal(t, "manifest.schema.json", spec.ManifestSchema)
	version, ok := lookup(manifest, "properties", "koopla", "const")
	if !ok {
		t.Fatal(`manifest.schema.json: properties.koopla has no "const" spec version`)
	}

	for _, s := range schemas {
		want := "https://koopla.dev/spec/" + version + "/" + s.file
		got, _ := lookup(unmarshal(t, s.file, s.schema), "$id")
		if got != want {
			t.Errorf("%s: $id is %q, want %q", s.file, got, want)
		}
	}
}

// A pattern can't $ref another, so rule.schema.json writes the patterns of on
// and call out in full. They must stay the app id's and the event or action
// name's, joined by a dot (README §9).
func TestRuleAddressesJoinManifestPatterns(t *testing.T) {
	t.Parallel()

	manifest := unmarshal(t, "manifest.schema.json", spec.ManifestSchema)
	rule := unmarshal(t, "rule.schema.json", spec.RuleSchema)
	def := func(name string) string {
		t.Helper()
		p, ok := lookup(manifest, "$defs", name, "pattern")
		if !ok {
			t.Fatalf("manifest.schema.json: $defs.%s has no pattern", name)
		}
		return strings.TrimSuffix(strings.TrimPrefix(p, "^"), "$")
	}

	for member, name := range map[string]string{"on": "eventName", "call": "actionName"} {
		want := "^" + def("appId") + `\.` + def(name) + "$"
		if got, _ := lookup(rule, "properties", member, "pattern"); got != want {
			t.Errorf("rule.schema.json: %s's pattern is %q, want appId and %s joined by a dot, %q", member, got, name, want)
		}
	}
	if got, _ := lookup(rule, "properties", "rule", "$ref"); got != "manifest.schema.json#/$defs/appId" {
		t.Errorf(`rule.schema.json: rule's $ref is %q, want the app id's`, got)
	}
}

func TestReadmeExamplesAreFixtures(t *testing.T) {
	t.Parallel()

	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatalf("read README.md: %v", err)
	}
	examples, err := jsonExamples(string(readme))
	if err != nil {
		t.Fatalf("README.md: %v", err)
	}
	if len(examples) == 0 {
		t.Fatal("README.md has no JSON examples")
	}

	for _, ex := range examples {
		t.Run(ex.fixture, func(t *testing.T) {
			t.Parallel()

			raw, err := fs.ReadFile(spec.Fixtures, ex.fixture)
			if err != nil {
				t.Fatalf("README.md line %d names fixture %s: %v", ex.line, ex.fixture, err)
			}
			var got, want any
			if err := json.Unmarshal([]byte(ex.body), &got); err != nil {
				t.Fatalf("README.md line %d: example is not valid JSON: %v", ex.line, err)
			}
			if err := json.Unmarshal(raw, &want); err != nil {
				t.Fatalf("%s is not valid JSON: %v", ex.fixture, err)
			}
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("README.md line %d differs from %s (-fixture +README):\n%s", ex.line, ex.fixture, diff)
			}
		})
	}
}

func unmarshal(t *testing.T, name string, raw []byte) any {
	t.Helper()

	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("%s is not valid JSON: %v", name, err)
	}
	return doc
}

// lookup returns the string at the end of a path of object keys.
func lookup(doc any, keys ...string) (string, bool) {
	for _, key := range keys {
		obj, ok := doc.(map[string]any)
		if !ok {
			return "", false
		}
		doc = obj[key]
	}
	s, ok := doc.(string)
	return s, ok
}

func TestEveryCompatibilityRowHasAPair(t *testing.T) {
	t.Parallel()

	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatalf("read README.md: %v", err)
	}
	rows := compatRows(string(readme))
	if len(rows) == 0 {
		t.Fatal("README.md §6 has no table of changes")
	}

	// Each pair's description starts with the row it covers (ADR-0004 §2).
	covered := map[string]bool{}
	for _, folder := range []string{"breaking", "safe"} {
		dir := path.Join("compat", folder)
		entries, err := fs.ReadDir(spec.Fixtures, dir)
		if err != nil {
			t.Fatalf("read fixtures/%s: %v", dir, err)
		}
		for _, e := range entries {
			raw, err := fs.ReadFile(spec.Fixtures, path.Join(dir, e.Name()))
			if err != nil {
				t.Fatalf("read %s: %v", e.Name(), err)
			}
			var pair struct {
				Description string `json:"description"`
			}
			if err := json.Unmarshal(raw, &pair); err != nil {
				t.Fatalf("%s/%s: %v", dir, e.Name(), err)
			}
			row, _, _ := strings.Cut(pair.Description, " (§6)")
			if kind, ok := rows[row]; !ok || kind != folder {
				t.Errorf("%s/%s: the description must start with a %s row of §6 and \" (§6)\", got %q", dir, e.Name(), folder, pair.Description)
			}
			covered[row] = true
		}
	}
	for row, kind := range rows {
		if !covered[row] {
			t.Errorf("§6 row %q has no pair in fixtures/compat/%s", row, kind)
		}
	}
}

// compatRow matches a row of the §6 table, such as
// "| Remove an action or event | breaking · major |".
var compatRow = regexp.MustCompile(`^\| ([^|]+?) +\| (breaking|safe) · (major|minor) +\|$`)

// compatRows returns the changes in README §6 and whether each is breaking or
// safe.
func compatRows(markdown string) map[string]string {
	rows := map[string]string{}
	_, section, _ := strings.Cut(markdown, "\n## 6. ")
	section, _, _ = strings.Cut(section, "\n## ")
	for line := range strings.Lines(section) {
		if m := compatRow.FindStringSubmatch(strings.TrimRight(line, "\n")); m != nil {
			rows[m[1]] = m[2]
		}
	}
	return rows
}

// example is a json code block in the README and the fixture it stands for.
type example struct {
	fixture string // path under spec/fixtures
	line    int    // line of the opening fence
	body    string
}

var fixtureComment = regexp.MustCompile(`^<!-- fixture: (\S+) -->$`)

// jsonExamples returns every json code block in a Markdown document. Each must
// follow a <!-- fixture: <path> --> comment, with only blank lines between.
func jsonExamples(markdown string) ([]example, error) {
	var (
		examples []example
		fixture  string // from the last fixture comment, until a block uses it
		fence    string // language of the open code block; "" when none is open
		current  example
		body     strings.Builder
	)

	lines := bufio.NewScanner(strings.NewReader(markdown))
	for n := 1; lines.Scan(); n++ {
		line := lines.Text()

		if fence != "" {
			switch {
			case line == "```":
				if fence == "json" {
					current.body = body.String()
					examples = append(examples, current)
					body.Reset()
				}
				fence = ""
			case fence == "json":
				body.WriteString(line)
				body.WriteByte('\n')
			}
			continue
		}

		if info, ok := strings.CutPrefix(line, "```"); ok {
			// The language is the info string's first word; the rest is meta
			// such as title="Request", which the site reads (ADR-0028 §3).
			lang, _, _ := strings.Cut(info, " ")
			if lang == "json" {
				if fixture == "" {
					return nil, fmt.Errorf("line %d: a json example needs a <!-- fixture: <path> --> comment before it", n)
				}
				current = example{fixture: fixture, line: n}
				fixture = ""
			} else if fixture != "" {
				return nil, fmt.Errorf("line %d: the fixture comment for %s must be followed by a json example", n, fixture)
			}
			fence = lang
			if fence == "" {
				fence = "text"
			}
			continue
		}

		if m := fixtureComment.FindStringSubmatch(line); m != nil {
			fixture = m[1]
			continue
		}
		if fixture != "" && strings.TrimSpace(line) != "" {
			return nil, fmt.Errorf("line %d: the fixture comment for %s must be followed by a json example", n, fixture)
		}
	}
	if err := lines.Err(); err != nil {
		return nil, err
	}
	if fence != "" {
		return nil, fmt.Errorf("a %s code block is never closed", fence)
	}
	if fixture != "" {
		return nil, fmt.Errorf("the fixture comment for %s is not followed by a json example", fixture)
	}
	return examples, nil
}
