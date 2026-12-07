package domain_test

import (
	"encoding/json"
	"io/fs"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/compat"
)

// compatCase is a spec/fixtures/compat case, its manifests parsed by the
// hub and its rules compiled.
type compatCase struct {
	before, after domain.Manifest
	rules         []domain.Rule
	findings      []compat.Finding
}

func readCompatCase(t *testing.T, name string) compatCase {
	t.Helper()

	var raw struct {
		Before   json.RawMessage   `json:"before"`
		After    json.RawMessage   `json:"after"`
		Rules    []json.RawMessage `json:"rules"`
		Findings []struct {
			Code   compat.Code   `json:"code"`
			Effect compat.Effect `json:"effect"`
			At     string        `json:"at"`
			Path   []string      `json:"path"`
			Rules  []compat.Use  `json:"rules"`
		} `json:"findings"`
	}
	if err := json.Unmarshal(fixture(t, name), &raw); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	c := compatCase{before: parse(t, string(raw.Before)), after: parse(t, string(raw.After))}
	for _, doc := range raw.Rules {
		c.rules = append(c.rules, parseRule(t, "rules.yaml", string(doc)))
	}
	for _, f := range raw.Findings {
		c.findings = append(c.findings, compat.Finding{Code: f.Code, Effect: f.Effect, At: f.At, Path: f.Path, Rules: f.Rules})
	}
	return c
}

func record(m domain.Manifest) *domain.ManifestRecord {
	return &domain.ManifestRecord{Manifest: m, PublishedAt: time.Date(2026, 12, 1, 9, 12, 44, 0, time.UTC)}
}

// withDocument returns m's document changed by edit, parsed again.
func withDocument(t *testing.T, m domain.Manifest, edit func(doc map[string]any)) domain.Manifest {
	t.Helper()
	var doc map[string]any
	if err := json.Unmarshal(m.Document, &doc); err != nil {
		t.Fatal(err)
	}
	edit(doc)
	out, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return parse(t, string(out))
}

func atVersion(t *testing.T, m domain.Manifest, version string) domain.Manifest {
	t.Helper()
	return withDocument(t, m, func(doc map[string]any) { doc["version"] = version })
}

// TestCheckContractRunsEveryCompatCase runs each compat fixture through the
// check, before as the live manifest and after as the one checked, and
// expects the fixture's findings (ADR-0021 §10).
func TestCheckContractRunsEveryCompatCase(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "compat/*/*.json")
	if err != nil || len(names) == 0 {
		t.Fatalf("no compat fixtures: %v", err)
	}
	for _, name := range names {
		t.Run(strings.TrimSuffix(name, ".json"), func(t *testing.T) {
			t.Parallel()

			c := readCompatCase(t, name)
			got, err := domain.CheckContract(c.after, record(c.before), nil, c.rules)
			if err != nil {
				t.Fatalf("CheckContract: %v", err)
			}
			if diff := cmp.Diff(c.findings, got.Report.Findings, withoutReason); diff != "" {
				t.Errorf("findings (-want +got):\n%s", diff)
			}
			if want := path.Base(path.Dir(name)) == "breaking"; got.Report.Breaking() != want {
				t.Errorf("Breaking() = %t, want %t", got.Report.Breaking(), want)
			}
			if got.Publish != domain.PublishNew {
				t.Errorf("Publish = %s, want new", got.Publish)
			}
		})
	}
}

var withoutReason = cmp.FilterPath(func(p cmp.Path) bool {
	f, ok := p.Last().(cmp.StructField)
	return ok && f.Name() == "Reason"
}, cmp.Ignore())

func TestCheckContract(t *testing.T) {
	t.Parallel()

	removed := readCompatCase(t, "compat/breaking/remove-input-field.json")
	removedAction := readCompatCase(t, "compat/breaking/remove-action.json")
	before, after := removed.before, removed.after // invoicer 1.2.0 and 2.0.0
	// other names neither end's app, so it is neither compared nor counted.
	other := parseRule(t, "rules/other.yaml", `{"rule": "other", "on": "shop.order.paid", "call": "mailer.send", "map": {"to": "$.email"}}`)
	rules := append([]domain.Rule{other}, removed.rules...)
	unbumped := atVersion(t, after, "1.3.0")

	for _, tt := range []struct {
		name       string
		m          domain.Manifest
		live, same *domain.ManifestRecord
		rules      []domain.Rule
		// The check's other fields are compared on their own.
		publish  domain.PublishOutcome
		next     string
		using    int
		findings int
		uses     []domain.RuleUse
	}{
		{
			name: "no live manifest", m: before, publish: domain.PublishNew,
		},
		{
			name: "unchanged", m: before, live: record(before), same: record(before), rules: rules,
			publish: domain.PublishUnchanged, using: 4, uses: []domain.RuleUse{},
		},
		{
			name: "a transport-only difference is unchanged",
			m: withDocument(t, before, func(doc map[string]any) {
				doc["transport"] = map[string]any{"kind": "http", "url": "http://localhost:3000/koopla"}
			}),
			live: record(before), same: record(before), rules: rules,
			publish: domain.PublishUnchanged, using: 4, uses: []domain.RuleUse{},
		},
		{
			name: "a changed contract under a stored version conflicts",
			m:    atVersion(t, after, "1.2.0"), live: record(before), same: record(before), rules: rules,
			publish: domain.PublishConflict, next: "2.0.0", using: 4, findings: 1,
			uses: []domain.RuleUse{invoiceOnOrderUse(removed.rules, map[string]string{"currency": "$.currency"})},
		},
		{
			name: "a breaking change under a new major needs no next version",
			m:    after, live: record(before), rules: rules,
			publish: domain.PublishNew, using: 4, findings: 1,
			uses: []domain.RuleUse{invoiceOnOrderUse(removed.rules, map[string]string{"currency": "$.currency"})},
		},
		{
			name: "a breaking change under the same major needs the next one",
			m:    unbumped, live: record(before), rules: rules,
			publish: domain.PublishNew, next: "2.0.0", using: 4, findings: 1,
			uses: []domain.RuleUse{invoiceOnOrderUse(removed.rules, map[string]string{"currency": "$.currency"})},
		},
		{
			name: "the next major is the live one's plus one, whatever the version checked",
			m:    atVersion(t, after, "0.9.0"), live: record(atVersion(t, before, "9.4.1")), rules: rules,
			publish: domain.PublishNew, next: "10.0.0", using: 4, findings: 1,
			uses: []domain.RuleUse{invoiceOnOrderUse(removed.rules, map[string]string{"currency": "$.currency"})},
		},
		{
			name: "rules that use a removed action as a whole have no entries",
			m:    removedAction.after, live: record(removedAction.before), rules: removedAction.rules,
			publish: domain.PublishNew, using: 4, findings: 1,
			uses: []domain.RuleUse{
				{
					ID: "void-on-paid", On: domain.EventAddress{App: "invoicer", Event: "invoice.paid"},
					Call: domain.ActionAddress{App: "invoicer", Action: "void_invoice"}, Entries: map[string]string{},
				},
				{
					ID: "void-on-refund", On: domain.EventAddress{App: "shop", Event: "order.refunded"},
					Call: domain.ActionAddress{App: "invoicer", Action: "void_invoice"}, Entries: map[string]string{},
				},
			},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got, err := domain.CheckContract(tt.m, tt.live, tt.same, tt.rules)
			if err != nil {
				t.Fatalf("CheckContract: %v", err)
			}
			if got.App != tt.m.App || got.Version.String() != tt.m.Version.String() || got.Live != tt.live {
				t.Errorf("App, Version, Live = %s, %s, %v; want the manifest's and the live record", got.App, got.Version, got.Live)
			}
			if got.Publish != tt.publish {
				t.Errorf("Publish = %s, want %s", got.Publish, tt.publish)
			}
			if got.NextVersion.String() != tt.next {
				t.Errorf("NextVersion = %q, want %q", got.NextVersion, tt.next)
			}
			if got.Using != tt.using {
				t.Errorf("Using = %d, want %d", got.Using, tt.using)
			}
			if len(got.Report.Findings) != tt.findings {
				t.Errorf("findings = %d, want %d: %+v", len(got.Report.Findings), tt.findings, got.Report.Findings)
			}
			if diff := cmp.Diff(tt.uses, got.Rules); diff != "" {
				t.Errorf("Rules (-want +got):\n%s", diff)
			}
		})
	}
}

func invoiceOnOrderUse(rules []domain.Rule, entries map[string]string) domain.RuleUse {
	for _, r := range rules {
		if r.ID == "invoice-on-order" {
			return domain.RuleUse{ID: r.ID, On: r.On, Call: r.Call, Entries: entries}
		}
	}
	panic("the fixture has no invoice-on-order")
}

func TestVersionNextMajor(t *testing.T) {
	t.Parallel()

	for in, want := range map[string]string{
		"3.0.2": "4.0.0", "0.4.1-rc.1": "1.0.0", "9.9.9+build": "10.0.0", "199.0.0": "200.0.0",
		"99999999999999999999.1.0": "100000000000000000000.0.0",
	} {
		v := mustVersion(t, in)
		if got := v.NextMajor(); got.String() != want {
			t.Errorf("%s.NextMajor() = %s, want %s", in, got, want)
		}
		if got := v.NextMajor().CompareMajor(v); got != 1 {
			t.Errorf("%s.NextMajor().CompareMajor(%s) = %d, want 1", in, in, got)
		}
	}
}
