package domain_test

import (
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestRuleChangeBetween runs a rule through a run of revisions, each one's
// source and digest or none, and checks which revisions change it.
func TestRuleChangeBetween(t *testing.T) {
	t.Parallel()

	a := domain.RuleAt{Source: "rules/a.yaml", Digest: "sha256:1"}
	run := []*domain.RuleAt{
		nil, // 1: not there yet
		&a,  // 2: added
		&a,  // 3: unchanged
		{Source: "rules/a.yaml", Digest: "sha256:2"}, // 4: changed by digest
		{Source: "rules/b.yaml", Digest: "sha256:2"}, // 5: changed by source
		nil, // 6: removed
		nil, // 7: still gone
		&a,  // 8: added again
	}
	var got []string
	var prev *domain.RuleAt
	for i, cur := range run {
		if change, ok := domain.RuleChangeBetween(prev, cur); ok {
			got = append(got, string(change)+"@"+string(rune('1'+i)))
		}
		prev = cur
	}
	want := []string{"added@2", "changed@4", "changed@5", "removed@6", "added@8"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("changes (-want +got):\n%s", diff)
	}
}
