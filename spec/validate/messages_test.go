// A manifest that breaks one of manifest.schema.json's patterns or length
// limits gets the plain message from manifest.messages.json, and so does a
// name that breaks a length limit: the same messages the TypeScript checker
// gives (BORG-453, BORG-455).
package validate_test

import (
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"maps"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

var update = flag.Bool("update", false, "rewrite spec/testdata/plain-messages.json from the Go checker")

// golden lists, for every invalid manifest and payload fixture, the problems
// that carry a plain message: a pattern's, a length limit's, or several of
// them joined by "; ". Its keys are the fixtures' paths in spec/fixtures. The
// TypeScript checker's test/messages.test.ts reads the same file, so the
// build fails when the two checkers disagree.
const golden = "../testdata/plain-messages.json"

// isPlain reports whether every part of a message is a plain one from table.
func isPlain(table messageTable, message string) bool {
	plain := map[string]bool{}
	for _, m := range table.Patterns {
		plain[m] = true
	}
	var lengths []*regexp.Regexp
	for _, p := range table.Lengths {
		for _, m := range []string{p.One, p.Other} {
			lengths = append(lengths, regexp.MustCompile("^"+strings.ReplaceAll(regexp.QuoteMeta(m), regexp.QuoteMeta("{limit}"), "[0-9]+")+"$"))
		}
	}
	for part := range strings.SplitSeq(message, "; ") {
		if !plain[part] && !slices.ContainsFunc(lengths, func(re *regexp.Regexp) bool { return re.MatchString(part) }) {
			return false
		}
	}
	return true
}

// nameDef returns a subschema of manifest.schema.json's $defs.
func nameDef(t *testing.T, name string) map[string]any {
	t.Helper()

	def, ok := subschema(t, "/$defs/"+name)
	if !ok {
		t.Fatalf("manifest.schema.json has no $defs/%s", name)
	}
	return def
}

// subschema returns the subschema of manifest.schema.json at a JSON Pointer.
func subschema(t *testing.T, at string) (map[string]any, bool) {
	t.Helper()

	var schema any
	if err := json.Unmarshal(spec.ManifestSchema, &schema); err != nil {
		t.Fatal(err)
	}
	node, _ := jsonpointer.Resolve(schema, at)
	def, ok := node.(map[string]any)
	return def, ok
}

// lengthLimited returns "<pointer> <keyword>" for every minLength and
// maxLength in node, a part of manifest.schema.json at the pointer at.
func lengthLimited(node any, at string) []string {
	var found []string
	switch n := node.(type) {
	case map[string]any:
		for key, value := range n {
			if key == "minLength" || key == "maxLength" {
				found = append(found, at+" "+key)
			}
			found = append(found, lengthLimited(value, at+jsonpointer.New(key))...)
		}
	case []any:
		for i, value := range n {
			found = append(found, lengthLimited(value, at+jsonpointer.New(strconv.Itoa(i)))...)
		}
	}
	return found
}

// names returns the pointer of every subschema a propertyNames in
// manifest.schema.json refers to.
func names(node any) map[string]bool {
	found := map[string]bool{}
	switch n := node.(type) {
	case map[string]any:
		if sub, ok := n["propertyNames"].(map[string]any); ok {
			if ref, ok := sub["$ref"].(string); ok {
				found[strings.TrimPrefix(ref, "#")] = true
			}
		}
		for _, value := range n {
			maps.Copy(found, names(value))
		}
	case []any:
		for _, value := range n {
			maps.Copy(found, names(value))
		}
	}
	return found
}

type invalidCase struct {
	Error struct {
		Code validate.Code `json:"code"`
		At   string        `json:"at"`
	} `json:"error"`
	Document json.RawMessage `json:"document"`
}

func invalidManifest(t *testing.T, name string) invalidCase {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, path.Join("manifests/invalid", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	var c invalidCase
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatalf("decode %s: %v", name, err)
	}
	return c
}

func invalidManifests(t *testing.T) []string {
	t.Helper()

	return fixtureNames(t, "manifests/invalid")
}

// payloadProblems checks the value of the payloads/invalid fixture name
// against its manifest's schema.
func payloadProblems(t *testing.T, name string) error {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, path.Join("payloads/invalid", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	var c struct {
		Manifest string          `json:"manifest"`
		Schema   string          `json:"schema"`
		Value    json.RawMessage `json:"value"`
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatalf("decode %s: %v", name, err)
	}
	doc, err := fs.ReadFile(spec.Fixtures, c.Manifest)
	if err != nil {
		t.Fatalf("read %s: %v", c.Manifest, err)
	}
	m, err := validate.Manifest(doc)
	if err != nil {
		t.Fatalf("Manifest(%s): %v", c.Manifest, err)
	}
	return m.Check(c.Schema, c.Value)
}

// fixtureNames lists the *.json files in dir, a folder of spec/fixtures.
func fixtureNames(t *testing.T, dir string) []string {
	t.Helper()

	entries, err := fs.ReadDir(spec.Fixtures, dir)
	if err != nil {
		t.Fatalf("read %s: %v", dir, err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			names = append(names, e.Name())
		}
	}
	return names
}

// messageTable is manifest.messages.json.
type messageTable struct {
	// Patterns holds the plain messages, by the pointer of the subschema
	// whose pattern each replaces.
	Patterns map[string]string `json:"patterns"`
	// Lengths holds the message for each length keyword, for a limit of one
	// and any other, with "{limit}" where the limit goes.
	Lengths map[string]struct {
		One   string `json:"one"`
		Other string `json:"other"`
	} `json:"lengths"`
}

func table(t *testing.T) messageTable {
	t.Helper()

	var messages messageTable
	if err := json.Unmarshal(spec.ManifestMessages, &messages); err != nil {
		t.Fatalf("decode manifest.messages.json: %v", err)
	}
	return messages
}

func manifestProblems(t *testing.T, doc []byte) []validate.Problem {
	t.Helper()

	_, err := validate.Manifest(doc)
	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidError", err)
	}
	return invalid.Problems
}

func TestManifestPatternMessages(t *testing.T) {
	t.Parallel()

	messages := table(t).Patterns
	// One fixture in spec/fixtures per mapped pattern, the same ones
	// test/messages.test.ts uses. A name that breaks its pattern is reported
	// at the member, through propertyNames.
	cases := map[string]string{
		"/properties/version":                   "version-not-semver.json",
		"/properties/group":                     "group-leading-space.json",
		"/$defs/url":                            "transport-url-not-http.json",
		"/$defs/appId":                          "app-uppercase.json",
		"/$defs/actionName":                     "action-name-camel-case.json",
		"/$defs/eventName":                      "event-name-without-dot.json",
		"/$defs/schemaName":                     "schema-name-with-hyphen.json",
		"/$defs/schema/anyOf/1/properties/$ref": "ref-outside-schemas.json",
	}
	if diff := cmp.Diff(slices.Sorted(maps.Keys(messages)), slices.Sorted(maps.Keys(cases))); diff != "" {
		t.Fatalf("a mapped pattern has no case here (-table +cases):\n%s", diff)
	}

	for at, name := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			c := invalidManifest(t, name)
			want := validate.Problem{Code: c.Error.Code, At: c.Error.At, Message: messages[at]}
			if got := manifestProblems(t, c.Document); !slices.Contains(got, want) {
				t.Errorf("problems = %v, want one that is %v", got, want)
			}
		})
	}
}

// Every length limit in manifest.schema.json outside a name gets its plain
// message, with the limit read from the schema (BORG-455). Names are covered
// by TestNameLengthMessages.
func TestManifestLengthMessages(t *testing.T) {
	t.Parallel()

	var schema any
	if err := json.Unmarshal(spec.ManifestSchema, &schema); err != nil {
		t.Fatal(err)
	}
	nameDefs := names(schema)
	var limits []string
	for _, limit := range lengthLimited(schema, "") {
		at, _, _ := strings.Cut(limit, " ")
		if !nameDefs[at] {
			limits = append(limits, limit)
		}
	}

	// One fixture in spec/fixtures per length limit, the same ones
	// test/messages.test.ts uses.
	cases := map[string]string{
		"/properties/version maxLength": "version-too-long.json",
		"/properties/group minLength":   "group-empty.json",
		"/properties/group maxLength":   "group-too-long.json",
		"/$defs/url maxLength":          "transport-url-too-long.json",
		"/$defs/appId maxLength":        "app-too-long.json",
	}
	if diff := cmp.Diff(slices.Sorted(slices.Values(limits)), slices.Sorted(maps.Keys(cases))); diff != "" {
		t.Fatalf("a length limit has no case here (-schema +cases):\n%s", diff)
	}

	words := table(t).Lengths
	for limit, name := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			at, keyword, _ := strings.Cut(limit, " ")
			def, _ := subschema(t, at)
			n, ok := def[keyword].(float64)
			if !ok {
				t.Fatalf("%s has no %s", at, keyword)
			}
			message := words[keyword].Other
			if n == 1 {
				message = words[keyword].One
			}
			c := invalidManifest(t, name)
			want := validate.Problem{
				Code: c.Error.Code, At: c.Error.At,
				Message: strings.ReplaceAll(message, "{limit}", strconv.Itoa(int(n))),
			}
			if got := manifestProblems(t, c.Document); !slices.Contains(got, want) {
				t.Errorf("problems = %v, want one that is %v", got, want)
			}
		})
	}
}

func TestNoRegularExpressionInAnyInvalidManifestsProblems(t *testing.T) {
	t.Parallel()

	for _, name := range invalidManifests(t) {
		_, err := validate.Manifest(invalidManifest(t, name).Document)
		var invalid *validate.InvalidError
		if !errors.As(err, &invalid) {
			continue // a fixture the §5 checks refuse fails conformance, not here
		}
		for _, p := range invalid.Problems {
			if strings.Contains(p.Message, "match pattern") {
				t.Errorf("%s: %v", name, p)
			}
		}
	}
}

type plainProblem struct {
	At      string `json:"at"`
	Message string `json:"message"`
}

// TestPlainMessagesMatchTypeScript compares the Go checker's plain-message
// problems on every invalid manifest and payload fixture with the golden file
// that the TypeScript test also compares with. Run with -update after changing
// a fixture or a message, and commit the result: the TypeScript test then
// checks that its checker agrees.
func TestPlainMessagesMatchTypeScript(t *testing.T) {
	t.Parallel()

	messages := table(t)
	got := map[string][]plainProblem{}
	add := func(fixture string, err error) {
		var invalid *validate.InvalidError
		if !errors.As(err, &invalid) {
			return
		}
		for _, p := range invalid.Problems {
			if p.Code == validate.CodePatternNotPortable || isPlain(messages, p.Message) {
				got[fixture] = append(got[fixture], plainProblem{At: p.At, Message: p.Message})
			}
		}
	}
	for _, name := range invalidManifests(t) {
		_, err := validate.Manifest(invalidManifest(t, name).Document)
		add(path.Join("manifests/invalid", name), err)
	}
	for _, name := range fixtureNames(t, "payloads/invalid") {
		add(path.Join("payloads/invalid", name), payloadProblems(t, name))
	}

	if *update {
		out, err := json.MarshalIndent(got, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(golden, append(out, '\n'), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(golden)
	if err != nil {
		t.Fatalf("read the golden file: %v", err)
	}
	var want map[string][]plainProblem
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatalf("decode the golden file: %v", err)
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("plain messages differ from %s (-golden +go); if the change is intended, run go test ./spec/validate -run TestPlainMessagesMatchTypeScript -update:\n%s", golden, diff)
	}
}

func TestPatternFallback(t *testing.T) {
	t.Parallel()

	t.Run("a pattern in an app's own schema, even one the spec also uses", func(t *testing.T) {
		t.Parallel()

		var schema map[string]any
		if err := json.Unmarshal(spec.ManifestSchema, &schema); err != nil {
			t.Fatal(err)
		}
		props, _ := schema["properties"].(map[string]any)
		version, _ := props["version"].(map[string]any)
		semver, _ := version["pattern"].(string)
		input, err := json.Marshal(map[string]any{
			"type":       "object",
			"properties": map[string]any{"v": map[string]any{"type": "string", "pattern": semver}},
		})
		if err != nil {
			t.Fatal(err)
		}

		m, err := validate.Manifest(withInput(string(input)))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"v": "1.2"}`)))
		if len(got) != 1 || got[0].At != "/v" || !strings.HasPrefix(got[0].Message, "'1.2' does not match pattern ") {
			t.Errorf("problems = %v, want one at /v with the generic pattern message", got)
		}
	})

	t.Run("a length limit in an app's own schema, which keeps the validator's message", func(t *testing.T) {
		t.Parallel()

		m, err := validate.Manifest(withInput(`{"type": "object", "properties": {"code": {"type": "string", "maxLength": 3}}}`))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"code": "abcd"}`)))
		want := []validate.Problem{{Code: validate.CodeSchema, At: "/code", Message: "maxLength: got 4, want 3"}}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})

	// Every rule manifest.schema.json sets on a name has a plain message, so
	// this is a rule it doesn't set, in an app's own schema.
	t.Run("a name that breaks propertyNames otherwise", func(t *testing.T) {
		t.Parallel()

		m, err := validate.Manifest(withInput(`{"type": "object", "propertyNames": {"enum": ["ok"]}}`))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"ok": 1, "refund": 2}`)))
		want := []validate.Problem{{Code: validate.CodeSchema, At: "/refund", Message: "invalid propertyName 'refund'"}}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})

	t.Run("a call, which names its action by the manifest's pattern", func(t *testing.T) {
		t.Parallel()

		raw, err := fs.ReadFile(spec.Fixtures, "calls/invalid/method-camel-case.json")
		if err != nil {
			t.Fatal(err)
		}
		var c invalidCase
		if err := json.Unmarshal(raw, &c); err != nil {
			t.Fatal(err)
		}
		got := problems(t, validate.Call(c.Document))
		if !slices.ContainsFunc(got, func(p validate.Problem) bool {
			return p.At == c.Error.At && strings.Contains(p.Message, "does not match pattern")
		}) {
			t.Errorf("problems = %v, want the generic pattern message at /method", got)
		}
	})
}

func TestNameLengthMessages(t *testing.T) {
	t.Parallel()

	// The limit in each message is the one in the schema, never a copy.
	for name, def := range map[string]string{
		"action-name-too-long.json": "actionName",
		"event-name-too-long.json":  "eventName",
		"schema-name-too-long.json": "schemaName",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			limit, ok := nameDef(t, def)["maxLength"].(float64)
			if !ok {
				t.Fatalf("$defs/%s has no maxLength", def)
			}
			c := invalidManifest(t, name)
			want := []validate.Problem{{
				Code: c.Error.Code, At: c.Error.At,
				Message: "must be at most " + strconv.Itoa(int(limit)) + " characters",
			}}
			if diff := cmp.Diff(want, manifestProblems(t, c.Document)); diff != "" {
				t.Errorf("problems (-want +got):\n%s", diff)
			}
		})
	}

	t.Run("every broken rule of one name in one problem", func(t *testing.T) {
		t.Parallel()

		limit, _ := nameDef(t, "actionName")["maxLength"].(float64)
		name := "Void" + strings.Repeat("X", int(limit))
		var doc map[string]any
		if err := json.Unmarshal(invalidManifest(t, "action-name-too-long.json").Document, &doc); err != nil {
			t.Fatal(err)
		}
		doc["actions"] = map[string]any{name: map[string]any{"input": map[string]any{"type": "object"}, "output": true}}
		raw, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}

		want := []validate.Problem{{
			Code: validate.CodeSchema, At: "/actions/" + name,
			Message: "must be at most " + strconv.Itoa(int(limit)) + " characters; " + table(t).Patterns["/$defs/actionName"],
		}}
		if diff := cmp.Diff(want, manifestProblems(t, raw)); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})

	// TypeScript says the limit for a name in an app's own schema too.
	t.Run("a name in an app's own schema", func(t *testing.T) {
		t.Parallel()

		m, err := validate.Manifest(withInput(`{"type": "object", "propertyNames": {"maxLength": 3}}`))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"abcd": 1}`)))
		want := []validate.Problem{{Code: validate.CodeSchema, At: "/abcd", Message: "must be at most 3 characters"}}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})
}

// An empty value that breaks minLength shows only the length message: its
// pattern failure at the same place would only repeat that it is empty
// (BORG-456). A value with characters that breaks both shows both.
func TestEmptyValueHidesItsPattern(t *testing.T) {
	t.Parallel()

	t.Run("an empty group", func(t *testing.T) {
		t.Parallel()

		doc := []byte(`{"koopla": "0.1", "app": "forms", "version": "1.0.0", "group": "", "transport": {"kind": "websocket"}}`)
		want := []validate.Problem{{Code: validate.CodeSchema, At: "/group", Message: "must be at least 1 character"}}
		if diff := cmp.Diff(want, manifestProblems(t, doc)); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})

	m, err := validate.Manifest(withInput(`{"type": "object", "properties": {"code": {"type": "string", "minLength": 3, "pattern": "^[a-z]+$"}}}`))
	if err != nil {
		t.Fatalf("Manifest: %v", err)
	}
	for value, want := range map[string][]string{
		`""`:  {"minLength: "},
		`"A"`: {"'A' does not match pattern ", "minLength: "},
	} {
		t.Run("a value of "+value+" in an app's own schema", func(t *testing.T) {
			t.Parallel()

			got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"code": `+value+`}`)))
			if len(got) != len(want) {
				t.Fatalf("problems = %v, want %d at /code", got, len(want))
			}
			for i, p := range got {
				if p.At != "/code" || !strings.HasPrefix(p.Message, want[i]) {
					t.Errorf("problem %d = %v, want at /code starting %q", i, p, want[i])
				}
			}
		})
	}
}
