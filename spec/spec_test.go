// The spec checks itself (ADR-0003 §5): the schemas compile, every valid
// fixture passes its schema, and every JSON example in README.md is a fixture.
package spec_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/koopla-dev/koopla/spec"
)

// kinds pairs each fixture folder with the schema its documents follow.
var kinds = []struct {
	folder string // under spec/fixtures
	file   string // the schema's file name in spec/
	schema []byte
}{
	{folder: "manifests", file: "manifest.schema.json", schema: spec.ManifestSchema},
	{folder: "calls", file: "call.schema.json", schema: spec.CallSchema},
}

func TestSchemaIDsNameTheSpecVersion(t *testing.T) {
	t.Parallel()

	manifest := unmarshal(t, "manifest.schema.json", spec.ManifestSchema)
	version, ok := lookup(manifest, "properties", "koopla", "const")
	if !ok {
		t.Fatal(`manifest.schema.json: properties.koopla has no "const" spec version`)
	}

	for _, k := range kinds {
		want := "https://koopla.dev/spec/" + version + "/" + k.file
		got, _ := lookup(unmarshal(t, k.file, k.schema), "$id")
		if got != want {
			t.Errorf("%s: $id is %q, want %q", k.file, got, want)
		}
	}
}

func TestValidFixturesPassTheirSchema(t *testing.T) {
	t.Parallel()

	schemas := compile(t)
	for _, k := range kinds {
		files := jsonFiles(t, k.folder+"/valid")
		if len(files) == 0 {
			t.Errorf("fixtures/%s/valid has no fixtures", k.folder)
		}
		for _, name := range files {
			t.Run(name, func(t *testing.T) {
				t.Parallel()

				raw, err := fs.ReadFile(spec.Fixtures, name)
				if err != nil {
					t.Fatalf("read %s: %v", name, err)
				}
				doc := unmarshal(t, name, raw)
				if err := schemas[k.folder].Validate(doc); err != nil {
					t.Errorf("%s does not pass %s:\n%v", name, k.file, err)
				}
			})
		}
	}
}

func TestEveryFixtureFolderHasASchema(t *testing.T) {
	t.Parallel()

	known := make(map[string]bool, len(kinds))
	for _, k := range kinds {
		known[k.folder] = true
	}
	entries, err := fs.ReadDir(spec.Fixtures, ".")
	if err != nil {
		t.Fatalf("read fixtures: %v", err)
	}
	for _, e := range entries {
		if e.IsDir() && !known[e.Name()] {
			t.Errorf("fixtures/%s has no schema: add it to kinds in spec_test.go", e.Name())
		}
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

// compile adds every schema under its $id, so references between them resolve
// without a network, then compiles each one. Compiling also checks a schema
// against the JSON Schema 2020-12 meta-schema.
func compile(t *testing.T) map[string]*jsonschema.Schema {
	t.Helper()

	c := jsonschema.NewCompiler()
	ids := make(map[string]string, len(kinds))
	for _, k := range kinds {
		doc := unmarshal(t, k.file, k.schema)
		id, ok := lookup(doc, "$id")
		if !ok {
			t.Fatalf("%s has no $id", k.file)
		}
		if err := c.AddResource(id, doc); err != nil {
			t.Fatalf("add %s: %v", k.file, err)
		}
		ids[k.folder] = id
	}

	schemas := make(map[string]*jsonschema.Schema, len(kinds))
	for _, k := range kinds {
		sch, err := c.Compile(ids[k.folder])
		if err != nil {
			t.Fatalf("compile %s: %v", k.file, err)
		}
		schemas[k.folder] = sch
	}
	return schemas
}

func unmarshal(t *testing.T, name string, raw []byte) any {
	t.Helper()

	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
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

// jsonFiles lists the *.json files under dir in spec.Fixtures.
func jsonFiles(t *testing.T, dir string) []string {
	t.Helper()

	var files []string
	err := fs.WalkDir(spec.Fixtures, dir, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && path.Ext(name) == ".json" {
			files = append(files, name)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk fixtures/%s: %v", dir, err)
	}
	return files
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

		if lang, ok := strings.CutPrefix(line, "```"); ok {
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
