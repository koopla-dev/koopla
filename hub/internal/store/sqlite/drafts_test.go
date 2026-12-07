package sqlite_test

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestRuleDraftsRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	edit := domain.RuleDraft{
		Rule: "invoice-on-order", Source: "rules/invoice-on-order.yaml", Base: "sha256:0a", Digest: "sha256:1a",
		Document: []byte(`{"rule":"invoice-on-order","on":"shop.order.paid"}`), SavedAt: t0, SavedBy: "tok_operator",
	}
	added := domain.RuleDraft{
		Rule: "audit-orders", Source: "rules/audit-orders.yaml", Digest: "sha256:1b",
		Document: []byte(`{"rule":"audit-orders"}`), SavedAt: t0.Add(time.Minute), SavedBy: "tok_operator",
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.PutRuleDraft(ctx, edit); err != nil {
			return err
		}
		return tx.PutRuleDraft(ctx, added)
	})
	if err != nil {
		t.Fatal(err)
	}
	drafts := func() []domain.RuleDraft {
		t.Helper()
		var out []domain.RuleDraft
		err := store.View(ctx, func(tx core.ReadTx) error {
			var err error
			out, err = tx.RuleDrafts(ctx)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if diff := gocmp.Diff([]domain.RuleDraft{added, edit}, drafts()); diff != "" {
		t.Errorf("RuleDrafts, by rule id (-want +got):\n%s", diff)
	}

	// Saving again replaces the draft.
	edit.Digest, edit.Base, edit.SavedAt = "sha256:2a", "sha256:0b", t0.Add(time.Hour)
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.PutRuleDraft(ctx, edit) }); err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff([]domain.RuleDraft{added, edit}, drafts()); diff != "" {
		t.Errorf("RuleDrafts after saving again (-want +got):\n%s", diff)
	}

	var deleted, missing bool
	err = store.Update(ctx, func(tx core.Tx) error {
		var err error
		if deleted, err = tx.DeleteRuleDraft(ctx, "audit-orders"); err != nil {
			return err
		}
		missing, err = tx.DeleteRuleDraft(ctx, "audit-orders")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !deleted || missing {
		t.Errorf("DeleteRuleDraft = %t then %t, want true then false", deleted, missing)
	}
}

func TestDeleteLandedDrafts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	draft := func(rule domain.RuleID, digest string) domain.RuleDraft {
		return domain.RuleDraft{Rule: rule, Source: "rules/" + string(rule) + ".yaml", Digest: digest, Document: []byte(`{}`), SavedAt: t0, SavedBy: "tok_operator"}
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, d := range []domain.RuleDraft{draft("a", "sha256:1"), draft("b", "sha256:2"), draft("c", "sha256:3")} {
			if err := tx.PutRuleDraft(ctx, d); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var n int
	err = store.Update(ctx, func(tx core.Tx) error {
		var err error
		// a lands; b's rule arrived with another digest; d has no draft.
		n, err = tx.DeleteLandedDrafts(ctx, map[domain.RuleID]string{"a": "sha256:1", "b": "sha256:9", "d": "sha256:4"})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("DeleteLandedDrafts = %d, want 1", n)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.RuleDrafts(ctx)
		if err != nil {
			return err
		}
		var ids []domain.RuleID
		for _, d := range got {
			ids = append(ids, d.Rule)
		}
		if diff := gocmp.Diff([]domain.RuleID{"b", "c"}, ids); diff != "" {
			t.Errorf("drafts left (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestRuleRevisions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	rec := func(id domain.RuleID, source, digest string) domain.RuleRecord {
		return domain.RuleRecord{ID: id, Source: source, Digest: digest, Document: []byte(`{}`)}
	}
	other := rec("other", "rules/other.yaml", "sha256:o")
	sets := [][]domain.RuleRecord{
		{other}, // 1: not there yet
		{rec("a", "rules/a.yaml", "sha256:1"), other}, // 2: added
		{rec("a", "rules/a.yaml", "sha256:1")},        // 3: unchanged, other removed
		{rec("a", "rules/a.yaml", "sha256:2")},        // 4: changed by digest
		{rec("a", "rules/b.yaml", "sha256:2")},        // 5: changed by source
		{other},                                       // 6: removed
		{other},                                       // 7: still gone
		{rec("a", "rules/a.yaml", "sha256:1")},        // 8: added again
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for i, rules := range sets {
			err := tx.AddRuleSet(ctx, domain.RuleSetRecord{
				Revision: i + 1, AppliedAt: t0.Add(time.Duration(i) * time.Hour), AppliedBy: "tok_operator",
				Commit: fmt.Sprintf("main@%d", i+1), Rules: rules,
			})
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	rev := func(n int, change domain.RuleChange, source, digest string) domain.RuleRevision {
		return domain.RuleRevision{
			Revision: n, AppliedAt: t0.Add(time.Duration(n-1) * time.Hour), Commit: fmt.Sprintf("main@%d", n),
			Change: change, RuleAt: domain.RuleAt{Source: source, Digest: digest},
		}
	}
	want := []domain.RuleRevision{
		rev(8, domain.RuleAdded, "rules/a.yaml", "sha256:1"),
		rev(6, domain.RuleRemoved, "", ""),
		rev(5, domain.RuleChanged, "rules/b.yaml", "sha256:2"),
		rev(4, domain.RuleChanged, "rules/a.yaml", "sha256:2"),
		rev(2, domain.RuleAdded, "rules/a.yaml", "sha256:1"),
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.RuleRevisions(ctx, "a", 20)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(want, got); diff != "" {
			t.Errorf("RuleRevisions (-want +got):\n%s", diff)
		}
		got, err = tx.RuleRevisions(ctx, "a", 2)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(want[:2], got); diff != "" {
			t.Errorf("RuleRevisions with a limit (-want +got):\n%s", diff)
		}
		none, err := tx.RuleRevisions(ctx, "never", 20)
		if err != nil {
			return err
		}
		if len(none) != 0 {
			t.Errorf("RuleRevisions of a rule never applied = %v, want none", none)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestRuleSentRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	sent := domain.RuleRecord{
		ID: "a", Source: "rules/a.yaml", Digest: "sha256:0a",
		Document: []byte(`{"call":"x.y","on":"s.e.f","rule":"a"}`), Sent: []byte(`{"rule":"a","on":"s.e.f","call":"x.y"}`),
	}
	unsent := domain.RuleRecord{ID: "b", Source: "rules/b.yaml", Digest: "sha256:0b", Document: []byte(`{"rule":"b"}`)}
	set := domain.RuleSetRecord{Revision: 1, AppliedAt: t0, AppliedBy: "tok_operator", Rules: []domain.RuleRecord{sent, unsent}}
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddRuleSet(ctx, set) }); err != nil {
		t.Fatal(err)
	}
	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(set, got); diff != "" {
			t.Errorf("ActiveRuleSet (-want +got):\n%s", diff)
		}
		one, err := tx.Rule(ctx, 1, "a")
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(sent, one); diff != "" {
			t.Errorf("Rule (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
