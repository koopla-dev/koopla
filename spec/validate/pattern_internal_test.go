package validate

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec"
)

// TestPatternCases reads every case of spec/testdata/patterns.json, which
// test/pattern.test.ts reads too, so the two checkers accept the same
// patterns and refuse the rest with the same message.
func TestPatternCases(t *testing.T) {
	t.Parallel()

	raw, err := os.ReadFile("../testdata/patterns.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Cases []struct {
			Pattern string `json:"pattern"`
			Message string `json:"message"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	for _, c := range table.Cases {
		_, err := compilePattern(c.Pattern)
		var notPortable *notPortableError
		switch {
		case c.Message == "" && err != nil:
			t.Errorf("compilePattern(%q) = %v, want it portable", c.Pattern, err)
		case c.Message != "" && !errors.As(err, &notPortable):
			t.Errorf("compilePattern(%q) = %v, want %q", c.Pattern, err, c.Message)
		case c.Message != "" && err.Error() != c.Message:
			t.Errorf("compilePattern(%q):\n got %q\nwant %q", c.Pattern, err, c.Message)
		}
	}
}

func TestTranslatePatternRewritesOnlyWhatDiffers(t *testing.T) {
	t.Parallel()

	for pattern, want := range map[string]string{
		`^[a-z]+(?:-[a-z]+)*$`: `^[a-z]+(?:-[a-z]+)*$`,
		`\d\D\w\W\p{L}\P{Lu}`:  `\d\D\w\W\p{L}\P{Lu}`,
		`a.b`:                  `a` + re2Dot + `b`,
		`[.]`:                  `[.]`,
		`\s\S`:                 `[` + re2Space + `][^` + re2Space + `]`,
		`[^\s@]`:               `[^` + re2Space + `@]`,
		`[\S]`:                 `[` + re2NotSpace + `]`,
		`[-a-z-]`:              `[\-a-z\-]`,
		`\/\-?`:                ``, // \- is refused outside a set
	} {
		got, err := translatePattern(pattern)
		if want == "" {
			if err == nil {
				t.Errorf("translatePattern(%q) = %q, want an error", pattern, got)
			}
			continue
		}
		if err != nil || got != want {
			t.Errorf("translatePattern(%q) = %q, %v, want %q", pattern, got, err, want)
		}
	}
}

// TestPortablePatternsMatchLikeECMAScript checks the tokens Go rewrites
// against what ECMA-262 says they match with the u flag (README §5).
func TestPortablePatternsMatchLikeECMAScript(t *testing.T) {
	t.Parallel()

	space := "\t\n\v\f\r \u00a0\u1680\u2000\u2005\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
	for _, c := range []struct {
		pattern, value string
		want           bool
	}{
		{`^.$`, "\t", true},
		{`^.$`, "😀", true},
		{`^.$`, "\n", false},
		{`^.$`, "\r", false},
		{`^.$`, "\u2028", false},
		{`^.$`, "\u2029", false},
		{`^\s+$`, space, true},
		{`^\s$`, "\u200b", false},
		{`^\s$`, "\u0085", false},
		{`^[\s]+$`, space, true},
		{`^\S$`, "\u00a0", false},
		{`^\S$`, "\u200b", true},
		{`^\S$`, "\U0010ffff", true},
		{`^[\S]$`, "\u3000", false},
		{`^[^\S]+$`, space, true},
		{`^[^\s]$`, "\u0085", true},
		{`^\d$`, "١", false},
		{`^\w$`, "é", false},
		{`^a$`, "a\n", false},
		{`^\p{Cn}$`, "\u0378", true},
		{`^\P{C}$`, "\u0378", false},
	} {
		re, err := compilePattern(c.pattern)
		if err != nil {
			t.Fatalf("compilePattern(%q): %v", c.pattern, err)
		}
		if got := re.MatchString(c.value); got != c.want {
			t.Errorf("%q matches %q = %t, want %t", c.pattern, c.value, got, c.want)
		}
	}
}

func TestPortableRegexpReadsAsItsPattern(t *testing.T) {
	t.Parallel()

	re, err := compilePattern(`^\S.$`)
	if err != nil {
		t.Fatal(err)
	}
	if got := re.String(); got != `^\S.$` {
		t.Errorf("String() = %q, want the pattern", got)
	}
}

// TestRE2CompilesTheLargestPortablePatterns checks that the limits of
// README §5 keep every portable pattern within RE2's: its nesting depth and
// its program size (ADR-0003 §3).
func TestRE2CompilesTheLargestPortablePatterns(t *testing.T) {
	t.Parallel()

	for name, pattern := range map[string]string{
		"nested groups":         strings.Repeat("(", 500) + strings.Repeat(")", 500),
		"nested starred groups": strings.Repeat("(", 333) + strings.Repeat(")*", 333),
		"nested alternatives":   strings.Repeat("(|", 333) + strings.Repeat(")", 333),
		"counted sets":          strings.Repeat(`[\S\s]{1000}`, 83),
		"counted properties":    strings.Repeat(`(\P{L}{10}){100}`, 62),
		"counted dots":          strings.Repeat(`(?:.{10}){100}`, 71),
	} {
		if n := len([]rune(pattern)); n > maxPatternLength {
			t.Fatalf("%s: %d characters", name, n)
		}
		if _, err := compilePattern(pattern); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// TestSpecSchemasUsePortablePatterns walks the spec's own schemas, because
// check 3 only walks manifests, and the same engine compiles both.
func TestSpecSchemasUsePortablePatterns(t *testing.T) {
	t.Parallel()

	for name, raw := range map[string][]byte{
		"manifest.schema.json": spec.ManifestSchema,
		"call.schema.json":     spec.CallSchema,
		"event.schema.json":    spec.EventSchema,
		"rule.schema.json":     spec.RuleSchema,
		"hub-api.schema.json":  spec.HubAPISchema,
	} {
		var doc any
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		count := 0
		WalkSchema(doc, "", func(schema map[string]any, at string) {
			if _, ok := schema["pattern"]; ok {
				count++
			}
			for _, p := range patternProblems(schema, at) {
				t.Errorf("%s: %v", name, p)
			}
		})
		if name == "manifest.schema.json" && count == 0 {
			t.Errorf("%s: found no pattern, so the walk is broken", name)
		}
	}
}
