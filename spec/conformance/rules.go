package conformance

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/mapping"
	"github.com/koopla-dev/koopla/spec/validate"
)

func (r runner) invalidEvent(t *testing.T, raw []byte) {
	t.Helper()
	invalidDocument(t, raw, r.s.Event, validate.CodeSchema)
}

func (r runner) invalidRule(t *testing.T, raw []byte) {
	t.Helper()
	invalidDocument(t, raw, r.s.Rule, validate.CodeSchema)
}

func (r runner) validMapping(t *testing.T, raw []byte) {
	t.Helper()

	c, err := fields(raw, "description", "manifests", "rule")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	manifests := mappingManifests(t, c)
	accepts(t, r.s.Mapping(c["rule"], manifests))
}

func (r runner) invalidMapping(t *testing.T, raw []byte) {
	t.Helper()

	c, err := fields(raw, "description", "manifests", "rule", "error")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	want, err := expectedError(c["error"], c["rule"], validate.MappingCodes()...)
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	manifests := mappingManifests(t, c)
	refuses(t, r.s.Mapping(c["rule"], manifests), want)
}

// mappingManifests reads the manifest fixtures a mapping case names, and
// checks with the spec's checker that the rule and the manifests are valid.
// That checks the fixture, not the subject: a subject's Rule may do more
// than rule.schema.json, such as compile the map, which is what the case
// tests.
func mappingManifests(t *testing.T, c map[string]json.RawMessage) [][]byte {
	t.Helper()

	if err := validate.Rule(c["rule"]); err != nil {
		t.Fatalf("fixture: the case's rule is invalid: %v", err)
	}

	var names []string
	if err := json.Unmarshal(c["manifests"], &names); err != nil || len(names) == 0 {
		t.Fatalf(`fixture: "manifests" must list paths of fixtures in manifests/valid/, got %s`, c["manifests"])
	}
	out := make([][]byte, 0, len(names))
	for _, name := range names {
		if !strings.HasPrefix(name, "manifests/valid/") {
			t.Fatalf(`fixture: "manifests" must list paths of fixtures in manifests/valid/, got %q`, name)
		}
		doc, err := fs.ReadFile(spec.Fixtures, name)
		if err != nil {
			t.Fatalf("fixture: read its manifest: %v", err)
		}
		if _, err := validate.Manifest(doc); err != nil {
			t.Fatalf("the subject refuses the case's manifest %s: %v", name, err)
		}
		out = append(out, doc)
	}
	return out
}

// checkMapping is the checker's Mapping: it does what the hub does with its
// apps' current manifests (README §9). It finds the apps that on and call
// name, compiles the map and checks it.
func checkMapping(rule []byte, manifests [][]byte) error {
	if err := validate.Rule(rule); err != nil {
		return fmt.Errorf("the rule: %w", err)
	}
	var r struct {
		On   string            `json:"on"`
		Call string            `json:"call"`
		Map  map[string]string `json:"map"`
	}
	if err := json.Unmarshal(rule, &r); err != nil {
		return fmt.Errorf("decode the rule: %w", err)
	}
	apps := map[string]*validate.CheckedManifest{}
	for _, doc := range manifests {
		m, err := validate.Manifest(doc)
		if err != nil {
			return fmt.Errorf("a manifest: %w", err)
		}
		var head struct {
			App string `json:"app"`
		}
		if err := json.Unmarshal(doc, &head); err != nil {
			return fmt.Errorf("decode a manifest: %w", err)
		}
		apps[head.App] = m
	}

	// The schema's patterns guarantee one dot after the app id.
	fromApp, event, _ := strings.Cut(r.On, ".")
	toApp, action, _ := strings.Cut(r.Call, ".")
	var problems []validate.Problem
	from, ok := apps[fromApp]
	if !ok {
		problems = append(problems, validate.Problem{Code: validate.CodeAppNotFound, At: "/on", Message: fmt.Sprintf("no app %q", fromApp)})
	}
	to, ok := apps[toApp]
	if !ok {
		problems = append(problems, validate.Problem{Code: validate.CodeAppNotFound, At: "/call", Message: fmt.Sprintf("no app %q", toApp)})
	}
	if len(problems) > 0 {
		return &validate.InvalidError{Problems: problems}
	}

	m, err := mapping.Compile(r.Map)
	if err != nil {
		return err
	}
	_, err = m.Check(context.Background(), from, event, to, action)
	return err
}

// compareVersions is the checker's Compare: it checks both manifests and
// each rule, compiles the rules' maps, and compares (ADR-0020 §7).
func compareVersions(before, after []byte, rules [][]byte) (compat.Report, error) {
	b, err := validate.Manifest(before)
	if err != nil {
		return compat.Report{}, fmt.Errorf("before: %w", err)
	}
	a, err := validate.Manifest(after)
	if err != nil {
		return compat.Report{}, fmt.Errorf("after: %w", err)
	}
	compiled := make([]compat.Rule, 0, len(rules))
	for _, doc := range rules {
		if err := validate.Rule(doc); err != nil {
			return compat.Report{}, fmt.Errorf("a rule: %w", err)
		}
		var r struct {
			Rule string            `json:"rule"`
			On   string            `json:"on"`
			Call string            `json:"call"`
			Map  map[string]string `json:"map"`
		}
		if err := json.Unmarshal(doc, &r); err != nil {
			return compat.Report{}, fmt.Errorf("decode a rule: %w", err)
		}
		m, err := mapping.Compile(r.Map)
		if err != nil {
			return compat.Report{}, fmt.Errorf("rule %q: %w", r.Rule, err)
		}
		compiled = append(compiled, compat.Rule{ID: r.Rule, On: ref(r.On), Call: ref(r.Call), Map: m})
	}
	return compat.Compare(b, a, compiled)
}

// ref splits "app.name". The rule schema's patterns guarantee the dot.
func ref(s string) compat.Ref {
	app, name, _ := strings.Cut(s, ".")
	return compat.Ref{App: app, Name: name}
}
