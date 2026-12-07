package domain_test

import (
	"encoding/json"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/compat"
)

func TestNextVersion(t *testing.T) {
	t.Parallel()

	breaking := domain.CompatFinding{Code: compat.CodeActionRemoved, Effect: compat.Breaking, At: "/actions/send_receipt"}
	safe := domain.CompatFinding{Code: compat.CodeActionAdded, Effect: compat.Safe, At: "/actions/send_sms"}
	used := breaking
	used.Rules = []compat.Use{{Rule: "receipt-on-order"}}

	tests := []struct {
		name    string
		highest string // "" for none
		report  domain.CompatReport
		want    string
	}{
		{"the app's first manifest", "", domain.CompatReport{}, "1.0.0"},
		{"a breaking finding no rule uses", "1.3.2", domain.CompatReport{Findings: []domain.CompatFinding{breaking}}, "2.0.0"},
		{"a breaking finding a rule uses", "1.3.2", domain.CompatReport{Findings: []domain.CompatFinding{used}}, "2.0.0"},
		{"breaking and safe findings", "1.3.2", domain.CompatReport{Findings: []domain.CompatFinding{safe, breaking}}, "2.0.0"},
		{"a safe finding", "1.3.2", domain.CompatReport{Findings: []domain.CompatFinding{safe}}, "1.4.0"},
		{"no finding", "1.3.2", domain.CompatReport{}, "1.3.3"},
		// The highest version stored need not be the current one: someone
		// made 1.0.0 current again, and the next version still follows 4.1.0.
		{"no finding, from a highest that isn't current", "4.1.0", domain.CompatReport{}, "4.1.1"},
		{"a safe finding, from a highest that isn't current", "4.1.0", domain.CompatReport{Findings: []domain.CompatFinding{safe}}, "4.2.0"},
		// Prerelease and build parts are dropped before the bump.
		{"no finding after a prerelease", "2.0.0-rc.1+build.7", domain.CompatReport{}, "2.0.1"},
		{"a safe finding after a prerelease", "2.0.0-rc.1", domain.CompatReport{Findings: []domain.CompatFinding{safe}}, "2.1.0"},
		{"a breaking finding after a prerelease", "0.4.1-rc.1", domain.CompatReport{Findings: []domain.CompatFinding{breaking}}, "1.0.0"},
		{"numbers past 9 carry", "9.99.99", domain.CompatReport{}, "9.99.100"},
	}
	for _, tt := range tests {
		var highest *domain.Version
		if tt.highest != "" {
			v := mustVersion(t, tt.highest)
			highest = &v
		}
		got := domain.NextVersion(highest, tt.report)
		if got.String() != tt.want {
			t.Errorf("%s: NextVersion(%s) = %s, want %s", tt.name, tt.highest, got, tt.want)
		}
		if highest != nil && got.Compare(*highest) <= 0 {
			t.Errorf("%s: NextVersion(%s) = %s, not above it", tt.name, tt.highest, got)
		}
		if _, err := domain.ParseVersion(got.String()); err != nil {
			t.Errorf("%s: NextVersion(%s) = %q, which doesn't parse: %v", tt.name, tt.highest, got, err)
		}
	}
}

// TestNextVersionOfARemovedTool runs §5's rule on what a sync compares: the
// manifests of two tool lists, one without a tool. A removed tool is a
// removed action, which is always a new major version.
func TestNextVersionOfARemovedTool(t *testing.T) {
	t.Parallel()

	tools := []domain.MCPTool{
		{Name: "send_email", InputSchema: json.RawMessage(`{"type":"object"}`)},
		{Name: "send_receipt", InputSchema: json.RawMessage(`{"type":"object"}`)},
	}
	before := mcpContract(t, tools, "1.0.0")
	after := mcpContract(t, tools[:1], "1.0.1")

	report, err := domain.CompareContracts(before, after, nil)
	if err != nil {
		t.Fatal(err)
	}
	highest := mustVersion(t, "1.0.0")
	if got := domain.NextVersion(&highest, report); got.String() != "2.0.0" {
		t.Errorf("NextVersion after removing a tool = %s, want 2.0.0", got)
	}
	report, err = domain.CompareContracts(after, before, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := domain.NextVersion(&highest, report); got.String() != "1.1.0" {
		t.Errorf("NextVersion after adding a tool = %s, want 1.1.0", got)
	}
}

func mcpContract(t *testing.T, tools []domain.MCPTool, version string) *domain.Contract {
	t.Helper()
	doc, err := domain.TranslateMCPTools(tools).Manifest("mailer", version, "")
	if err != nil {
		t.Fatal(err)
	}
	m, err := domain.ParseManifest(doc)
	if err != nil {
		t.Fatal(err)
	}
	c, err := domain.NewContract(m)
	if err != nil {
		t.Fatal(err)
	}
	return c
}
