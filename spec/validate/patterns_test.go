// A manifest that breaks one of manifest.schema.json's patterns gets the plain
// message from manifest.patterns.json, and a name that breaks a length limit
// says the limit: the same messages the TypeScript checker gives (BORG-453).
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
	"github.com/koopla-dev/koopla/spec/validate"
)

var update = flag.Bool("update", false, "rewrite spec/testdata/plain-messages.json from the Go checker")

// golden lists, for every invalid manifest fixture, the problems that carry a
// plain message: a pattern's, a name's length limit, or several of them joined
// by "; ". The TypeScript checker's test/patterns.test.ts reads the same file,
// so the build fails when the two checkers disagree.
const golden = "../testdata/plain-messages.json"

// lengthMessage is how both checkers word a name's length limit. The test in
// test/patterns.test.ts matches the same words.
var lengthMessage = regexp.MustCompile(`^must be at (least|most) [0-9]+ characters?$`)

// isPlain reports whether every part of a message is a plain one.
func isPlain(table map[string]string, message string) bool {
	plain := map[string]bool{}
	for _, m := range table {
		plain[m] = true
	}
	for part := range strings.SplitSeq(message, "; ") {
		if !plain[part] && !lengthMessage.MatchString(part) {
			return false
		}
	}
	return true
}

// nameDef returns a subschema of manifest.schema.json's $defs.
func nameDef(t *testing.T, name string) map[string]any {
	t.Helper()

	var schema map[string]any
	if err := json.Unmarshal(spec.ManifestSchema, &schema); err != nil {
		t.Fatal(err)
	}
	defs, _ := schema["$defs"].(map[string]any)
	def, ok := defs[name].(map[string]any)
	if !ok {
		t.Fatalf("manifest.schema.json has no $defs/%s", name)
	}
	return def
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

	entries, err := fs.ReadDir(spec.Fixtures, "manifests/invalid")
	if err != nil {
		t.Fatalf("read manifests/invalid: %v", err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			names = append(names, e.Name())
		}
	}
	return names
}

// table is manifest.patterns.json: the plain messages, by the pointer of the
// subschema whose pattern each replaces.
func table(t *testing.T) map[string]string {
	t.Helper()

	var messages map[string]string
	if err := json.Unmarshal(spec.ManifestPatterns, &messages); err != nil {
		t.Fatalf("decode manifest.patterns.json: %v", err)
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

	messages := table(t)
	// One fixture in spec/fixtures per mapped pattern, the same ones
	// test/patterns.test.ts uses. A name that breaks its pattern is reported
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
// problems on every invalid manifest fixture with the golden file that the
// TypeScript test also compares with. Run with -update after changing a
// fixture or a message, and commit the result: the TypeScript test then
// checks that its checker agrees.
func TestPlainMessagesMatchTypeScript(t *testing.T) {
	t.Parallel()

	messages := table(t)
	got := map[string][]plainProblem{}
	for _, name := range invalidManifests(t) {
		_, err := validate.Manifest(invalidManifest(t, name).Document)
		var invalid *validate.InvalidError
		if !errors.As(err, &invalid) {
			continue
		}
		for _, p := range invalid.Problems {
			if isPlain(messages, p.Message) {
				got[name] = append(got[name], plainProblem{At: p.At, Message: p.Message})
			}
		}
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

	// Every rule manifest.schema.json sets on a name has a plain message, so
	// this is a rule it doesn't set, in an app's own schema.
	t.Run("a name that breaks propertyNames otherwise", func(t *testing.T) {
		t.Parallel()

		m, err := validate.Manifest(withInput(`{"type": "object", "propertyNames": {"enum": ["ok"]}}`))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"ok": 1, "refund": 2}`)))
		want := []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "invalid propertyName 'refund'"}}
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
			Message: "must be at most " + strconv.Itoa(int(limit)) + " characters; " + table(t)["/$defs/actionName"],
		}}
		if diff := cmp.Diff(want, manifestProblems(t, raw)); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})

	// TypeScript says the limit for a name in an app's own schema too.
	// TODO(BORG-435): the problem is at "/abcd" once #276 is fixed upstream.
	t.Run("a name in an app's own schema", func(t *testing.T) {
		t.Parallel()

		m, err := validate.Manifest(withInput(`{"type": "object", "propertyNames": {"maxLength": 3}}`))
		if err != nil {
			t.Fatalf("Manifest: %v", err)
		}
		got := problems(t, m.Check(validate.ActionInput("submit"), []byte(`{"abcd": 1}`)))
		want := []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "must be at most 3 characters"}}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("problems (-want +got):\n%s", diff)
		}
	})
}
