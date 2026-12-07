package conformance

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// verdict is a compat folder: the change's verdict (ADR-0020 §6).
type verdict string

const (
	breaking verdict = "breaking"
	safe     verdict = "safe"
)

// compatCase is a compatibility pair as its file has it.
type compatCase struct {
	before, after json.RawMessage
	rules         [][]byte
	findings      []finding
}

// finding is a finding as a fixture writes it: without its reason.
type finding struct {
	Code   compat.Code   `json:"code"`
	Effect compat.Effect `json:"effect"`
	At     string        `json:"at"`
	Path   []string      `json:"path"`
	Rules  []use         `json:"rules"`
}

type use struct {
	Rule   string   `json:"rule"`
	Fields []string `json:"fields"`
}

func (r runner) compat(label verdict) func(t *testing.T, raw []byte) {
	return func(t *testing.T, raw []byte) {
		t.Helper()

		c, err := readCompatCase(label, raw)
		if err != nil {
			t.Fatalf("fixture: %v", err)
		}
		if r.s.Manifest != nil {
			for side, doc := range map[string][]byte{"before": c.before, "after": c.after} {
				if err := r.s.Manifest(doc); err != nil {
					t.Errorf("the subject refuses %q: %v", side, err)
				}
			}
		}
		if r.s.Compare != nil {
			got, err := r.s.Compare(c.before, c.after, c.rules)
			if err != nil {
				t.Fatalf("Compare: %v", err)
			}
			if err := checkReport(label, c.findings, got); err != nil {
				t.Error(err)
			}
		}
	}
}

// checkReport compares a subject's report with a case's findings: the same
// findings in the same order, each reason one non-empty line, and the
// verdict of the case's folder.
func checkReport(label verdict, want []finding, got compat.Report) error {
	var errs []error
	if got.Breaking() != (label == breaking) {
		errs = append(errs, fmt.Errorf("Breaking() = %t, want %t", got.Breaking(), label == breaking))
	}
	if g, w := got.Affected(), affected(want); !slices.Equal(g, w) {
		errs = append(errs, fmt.Errorf("Affected() = %q, want %q", g, w))
	}
	findings := make([]finding, len(got.Findings))
	for i, f := range got.Findings {
		if f.Reason == "" || strings.ContainsAny(f.Reason, "\r\n") {
			errs = append(errs, fmt.Errorf("finding %d's reason must be one non-empty line, got %q", i, f.Reason))
		}
		findings[i] = fromReport(f)
	}
	if !equalFindings(findings, want) {
		errs = append(errs, fmt.Errorf("the findings differ:\n got: %s\nwant: %s", mustMarshal(findings), mustMarshal(want)))
	}
	return errors.Join(errs...)
}

// fromReport is a report's finding as a fixture writes it.
func fromReport(f compat.Finding) finding {
	out := finding{Code: f.Code, Effect: f.Effect, At: f.At, Path: nonNil(f.Path), Rules: []use{}}
	for _, u := range f.Rules {
		out.Rules = append(out.Rules, use{Rule: u.Rule, Fields: nonNil(u.Fields)})
	}
	return out
}

func equalFindings(a, b []finding) bool {
	return slices.EqualFunc(a, b, func(x, y finding) bool {
		return x.Code == y.Code && x.Effect == y.Effect && x.At == y.At && slices.Equal(x.Path, y.Path) &&
			slices.EqualFunc(x.Rules, y.Rules, func(u, v use) bool {
				return u.Rule == v.Rule && slices.Equal(u.Fields, v.Fields)
			})
	})
}

// affected is Report.Affected for a case's findings.
func affected(findings []finding) []string {
	out := []string{}
	for _, f := range findings {
		if f.Effect == compat.Breaking {
			for _, u := range f.Rules {
				out = append(out, u.Rule)
			}
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// readCompatCase decodes a compat case and checks that it is well formed
// (ADR-0020 §6–7): its members, both manifests valid, its rules valid and
// naming the app, every finding's code, effect, at, path and rules, the
// order, the folder and the version bump. It checks the fixture with the
// spec's checker, not the subject.
func readCompatCase(label verdict, raw []byte) (compatCase, error) {
	c, err := fields(raw, "description", "rules", "findings", "before", "after")
	if err != nil {
		return compatCase{}, err
	}
	out := compatCase{before: c["before"], after: c["after"]}
	var errs []error
	for _, side := range []string{"before", "after"} {
		if _, err := validate.Manifest(c[side]); err != nil {
			errs = append(errs, fmt.Errorf("%q is not a valid manifest: %w", side, err))
		}
	}
	if err := bump(label, c["before"], c["after"]); err != nil {
		errs = append(errs, err)
	}

	var head struct {
		App string `json:"app"`
	}
	if err := json.Unmarshal(c["before"], &head); err != nil {
		return compatCase{}, fmt.Errorf("decode before: %w", err)
	}
	maps, rules, err := caseRules(head.App, c["rules"])
	if err != nil {
		errs = append(errs, err)
	}
	out.rules = rules

	if err := strictDecode(c["findings"], &out.findings); err != nil || out.findings == nil {
		return compatCase{}, fmt.Errorf(`"findings" must be an array of findings: %w`, err)
	}
	docs := make([]any, 0, 2)
	for _, side := range []string{"before", "after"} {
		doc, err := decode(c[side])
		if err != nil {
			return compatCase{}, fmt.Errorf("%s: %w", side, err)
		}
		docs = append(docs, doc)
	}
	anyBreaking := false
	for i, f := range out.findings {
		if err := checkFinding(f, docs, maps); err != nil {
			errs = append(errs, fmt.Errorf("finding %d: %w", i, err))
		}
		if i > 0 && compareFindings(out.findings[i-1], f) >= 0 {
			errs = append(errs, fmt.Errorf("finding %d: findings are sorted by at, then path, then code, and unique", i))
		}
		anyBreaking = anyBreaking || f.Effect == compat.Breaking
	}
	if anyBreaking != (label == breaking) {
		errs = append(errs, fmt.Errorf("a case is in breaking/ when any finding is breaking, and in safe/ when none is; this one is in %s/", label))
	}
	if err := errors.Join(errs...); err != nil {
		return compatCase{}, err
	}
	return out, nil
}

// caseRules checks a case's rules: valid rule documents with unique ids,
// sorted, each naming app at on, call or both. It returns each rule's map
// entries by id, and the rules as documents.
func caseRules(app string, raw json.RawMessage) (maps map[string][]string, rules [][]byte, err error) {
	var docs []json.RawMessage
	if err := json.Unmarshal(raw, &docs); err != nil || docs == nil {
		return nil, nil, fmt.Errorf(`"rules" must be an array of rules: %w`, err)
	}
	maps = map[string][]string{}
	var (
		errs []error
		last string
	)
	for i, doc := range docs {
		if err := validate.Rule(doc); err != nil {
			errs = append(errs, fmt.Errorf("rule %d is invalid: %w", i, err))
			continue
		}
		var r struct {
			Rule string            `json:"rule"`
			On   string            `json:"on"`
			Call string            `json:"call"`
			Map  map[string]string `json:"map"`
		}
		if err := json.Unmarshal(doc, &r); err != nil {
			return nil, nil, fmt.Errorf("rule %d: %w", i, err)
		}
		onApp, _, _ := strings.Cut(r.On, ".")
		callApp, _, _ := strings.Cut(r.Call, ".")
		if onApp != app && callApp != app {
			errs = append(errs, fmt.Errorf("rule %q names %q at neither on nor call", r.Rule, app))
		}
		if i > 0 && r.Rule <= last {
			errs = append(errs, fmt.Errorf("rule %q: rules are sorted by id, and unique", r.Rule))
		}
		last = r.Rule
		entries := make([]string, 0, len(r.Map))
		for name := range r.Map {
			entries = append(entries, name)
		}
		maps[r.Rule] = entries
		rules = append(rules, doc)
	}
	return maps, rules, errors.Join(errs...)
}

// The forms of a finding's at (ADR-0020 §2).
var (
	wholeAt = regexp.MustCompile(`^/(actions|events)/[^/]+$`)
	valueAt = payloadSchema
)

// checkFinding checks one finding of a case: a known code and effect, an at
// of the form its code takes that names something in before or after, a
// path of names, and uses that name the case's rules and their map entries,
// sorted.
func checkFinding(f finding, docs []any, maps map[string][]string) error {
	var errs []error
	if !slices.Contains(compat.Codes(), f.Code) {
		errs = append(errs, fmt.Errorf("unknown code %q", f.Code))
	}
	if f.Effect != compat.Breaking && f.Effect != compat.Safe {
		errs = append(errs, fmt.Errorf("effect %q is neither breaking nor safe", f.Effect))
	}
	whole := slices.Contains([]compat.Code{
		compat.CodeActionRemoved, compat.CodeActionAdded, compat.CodeEventRemoved, compat.CodeEventAdded,
	}, f.Code)
	switch {
	case whole && !wholeAt.MatchString(f.At):
		errs = append(errs, fmt.Errorf("at %q must point at an action or event, as %s does", f.At, f.Code))
	case whole && strings.HasPrefix(string(f.Code), "action_") != strings.HasPrefix(f.At, "/actions/"):
		errs = append(errs, fmt.Errorf("at %q must point at what %s names", f.At, f.Code))
	case !whole && !valueAt.MatchString(f.At):
		errs = append(errs, fmt.Errorf("at %q must point at an input, output or payload", f.At))
	}
	if !slices.ContainsFunc(docs, func(doc any) bool { _, ok := jsonpointer.Resolve(doc, f.At); return ok }) {
		errs = append(errs, fmt.Errorf("at %q names nothing in before or after", f.At))
	}
	if f.Path == nil || (whole && len(f.Path) > 0) {
		errs = append(errs, errors.New(`"path" is an array of names, and empty for a whole action or event`))
	}
	for i, u := range f.Rules {
		entries, ok := maps[u.Rule]
		switch {
		case !ok:
			errs = append(errs, fmt.Errorf("rule %q is not one of the case's rules", u.Rule))
		case i > 0 && u.Rule <= f.Rules[i-1].Rule:
			errs = append(errs, fmt.Errorf("rule %q: rules are sorted by id, and unique", u.Rule))
		case u.Fields == nil || !slices.IsSorted(u.Fields) || len(slices.Compact(slices.Clone(u.Fields))) != len(u.Fields):
			errs = append(errs, fmt.Errorf("rule %q: fields are sorted and unique", u.Rule))
		}
		for _, name := range u.Fields {
			if !slices.Contains(entries, name) {
				errs = append(errs, fmt.Errorf("rule %q has no map entry %q", u.Rule, name))
			}
		}
	}
	if f.Rules == nil {
		errs = append(errs, errors.New(`"rules" is an array, empty when no rule uses the finding`))
	}
	return errors.Join(errs...)
}

// compareFindings orders findings as a report does: by at, then path name by
// name, then code.
func compareFindings(a, b finding) int {
	if c := strings.Compare(a.At, b.At); c != 0 {
		return c
	}
	if c := slices.Compare(a.Path, b.Path); c != 0 {
		return c
	}
	return strings.Compare(string(a.Code), string(b.Code))
}

// bump checks that a pair is also an example of §6 versioning: a breaking
// change bumps the major version and a safe one the minor version.
func bump(label verdict, before, after json.RawMessage) error {
	beforeMajor, beforeMinor, err := semver(before)
	if err != nil {
		return fmt.Errorf("before: %w", err)
	}
	afterMajor, afterMinor, err := semver(after)
	if err != nil {
		return fmt.Errorf("after: %w", err)
	}
	switch label {
	case breaking:
		if afterMajor <= beforeMajor {
			return fmt.Errorf("a breaking change bumps the major version, got %d → %d", beforeMajor, afterMajor)
		}
	case safe:
		if afterMajor != beforeMajor || afterMinor <= beforeMinor {
			return fmt.Errorf("a safe change bumps the minor version, got %d.%d → %d.%d", beforeMajor, beforeMinor, afterMajor, afterMinor)
		}
	}
	return nil
}

// strictDecode decodes raw into v, refusing members v doesn't have.
func strictDecode(raw json.RawMessage, v any) error {
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("decode: %w", err)
	}
	return nil
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func mustMarshal(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprintf("%#v", v)
	}
	return string(b)
}
