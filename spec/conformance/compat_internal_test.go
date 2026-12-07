package conformance

import (
	"encoding/json"
	"io/fs"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/compat"
)

// sharedSchema is a breaking case with three findings, one used.
const sharedSchema = "compat/breaking/change-type-in-shared-schema.json"

// editCase decodes a fixture, lets edit change it, and encodes it again.
func editCase(t *testing.T, name string, edit func(c map[string]any)) []byte {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, name)
	if err != nil {
		t.Fatal(err)
	}
	var c map[string]any
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	edit(c)
	out, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func findingsOf(c map[string]any) []any { return c["findings"].([]any) }

func findingOf(c map[string]any, i int) map[string]any { return findingsOf(c)[i].(map[string]any) }

func TestReadCompatCaseRefusesMalformedCases(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		label verdict
		edit  func(c map[string]any)
		want  string
	}{
		{"a member missing", breaking, func(c map[string]any) { delete(c, "findings") }, `missing field "findings"`},
		{"an unknown member", breaking, func(c map[string]any) { c["verdict"] = "breaking" }, `unknown field "verdict"`},
		{"the wrong folder", safe, func(map[string]any) {}, "in safe/"},
		{"an invalid rule", breaking, func(c map[string]any) {
			c["rules"].([]any)[0].(map[string]any)["rule"] = "Not-An-Id"
		}, "rule 0 is invalid"},
		{"a rule of other apps", breaking, func(c map[string]any) {
			c["rules"].([]any)[0].(map[string]any)["call"] = "mailer.send"
		}, "at neither on nor call"},
		{"rules out of order", breaking, func(c map[string]any) {
			r := c["rules"].([]any)
			r[0], r[1] = r[1], r[0]
		}, "rules are sorted by id"},
		{"an unknown code", breaking, func(c map[string]any) { findingOf(c, 0)["code"] = "renamed" }, `unknown code "renamed"`},
		{"an unknown effect", breaking, func(c map[string]any) { findingOf(c, 1)["effect"] = "harmless" }, `effect "harmless"`},
		{"a reason", breaking, func(c map[string]any) { findingOf(c, 0)["reason"] = "number → string" }, `unknown field "reason"`},
		{"an at that names nothing", breaking, func(c map[string]any) {
			findingOf(c, 2)["at"] = "/events/invoice.sent/payload"
		}, "names nothing in before or after"},
		{"an at at a schema", breaking, func(c map[string]any) {
			findingOf(c, 2)["at"] = "/schemas/Invoice"
		}, "must point at an input, output or payload"},
		{"a whole action with a path", breaking, func(c map[string]any) {
			f := findingOf(c, 0)
			f["code"], f["at"] = "action_removed", "/actions/create_invoice"
		}, "empty for a whole action or event"},
		{"an event code at an action", breaking, func(c map[string]any) {
			f := findingOf(c, 0)
			f["code"], f["at"], f["path"] = "event_removed", "/actions/create_invoice", []any{}
		}, "must point at what event_removed names"},
		{"findings out of order", breaking, func(c map[string]any) {
			f := findingsOf(c)
			f[0], f[2] = f[2], f[0]
		}, "findings are sorted"},
		{"a use of no rule of the case", breaking, func(c map[string]any) {
			findingOf(c, 2)["rules"].([]any)[0].(map[string]any)["rule"] = "nobody"
		}, `rule "nobody" is not one of the case's rules`},
		{"a field the map hasn't", breaking, func(c map[string]any) {
			findingOf(c, 2)["rules"].([]any)[0].(map[string]any)["fields"] = []any{"amount"}
		}, `has no map entry "amount"`},
		{"no rules array", breaking, func(c map[string]any) { delete(findingOf(c, 0), "rules") }, `"rules" is an array`},
		{"no major bump", breaking, func(c map[string]any) {
			c["after"].(map[string]any)["version"] = "1.3.0"
		}, "bumps the major version"},
		{"an invalid manifest", breaking, func(c map[string]any) {
			delete(c["after"].(map[string]any), "transport")
		}, `"after" is not a valid manifest`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			_, err := readCompatCase(tt.label, editCase(t, sharedSchema, tt.edit))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("readCompatCase = %v, want an error containing %q", err, tt.want)
			}
		})
	}
}

func TestReadCompatCaseAcceptsTheFixture(t *testing.T) {
	t.Parallel()

	c, err := readCompatCase(breaking, editCase(t, sharedSchema, func(map[string]any) {}))
	if err != nil {
		t.Fatal(err)
	}
	if len(c.rules) != 4 || len(c.findings) != 3 {
		t.Errorf("got %d rules and %d findings, want 4 and 3", len(c.rules), len(c.findings))
	}
}

func TestCheckReport(t *testing.T) {
	t.Parallel()

	c, err := readCompatCase(breaking, editCase(t, sharedSchema, func(map[string]any) {}))
	if err != nil {
		t.Fatal(err)
	}
	// report is the case's findings as a subject would report them.
	report := func() compat.Report {
		var r compat.Report
		for _, f := range c.findings {
			uses := make([]compat.Use, 0, len(f.Rules))
			for _, u := range f.Rules {
				uses = append(uses, compat.Use{Rule: u.Rule, Fields: u.Fields})
			}
			r.Findings = append(r.Findings, compat.Finding{
				Code: f.Code, Effect: f.Effect, At: f.At, Path: f.Path, Reason: "number → string", Rules: uses,
			})
		}
		return r
	}

	if err := checkReport(breaking, c.findings, report()); err != nil {
		t.Errorf("checkReport refuses the case's own findings: %v", err)
	}

	tests := []struct {
		name string
		edit func(r *compat.Report)
		want string
	}{
		{"no findings", func(r *compat.Report) { r.Findings = nil }, "Breaking() = false"},
		{"a missing reason", func(r *compat.Report) { r.Findings[0].Reason = "" }, "one non-empty line"},
		{"a reason of two lines", func(r *compat.Report) { r.Findings[0].Reason = "number\nstring" }, "one non-empty line"},
		{"another effect", func(r *compat.Report) { r.Findings[0].Effect = compat.Safe }, "the findings differ"},
		{"another path", func(r *compat.Report) { r.Findings[1].Path = []string{"total"} }, "the findings differ"},
		{"an unused finding", func(r *compat.Report) { r.Findings[2].Rules = nil }, "Affected()"},
		{"another field", func(r *compat.Report) { r.Findings[2].Rules[0].Fields = nil }, "the findings differ"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			r := report()
			tt.edit(&r)
			if err := checkReport(breaking, c.findings, r); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("checkReport = %v, want an error containing %q", err, tt.want)
			}
		})
	}
}
