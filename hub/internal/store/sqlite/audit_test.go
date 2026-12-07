package sqlite_test

import (
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

func TestRuleActivity(t *testing.T) {
	t.Parallel()
	h := newDeliveriesHub(t)
	activity := func() map[domain.RuleID]domain.RuleActivity {
		t.Helper()
		var out map[domain.RuleID]domain.RuleActivity
		err := h.store.View(t.Context(), func(tx core.ReadTx) error {
			var err error
			out, err = tx.RuleActivity(t.Context())
			return err
		})
		if err != nil {
			t.Fatalf("RuleActivity: %v", err)
		}
		return out
	}
	if got := activity(); len(got) != 0 {
		t.Errorf("RuleActivity with no events = %v, want none", got)
	}

	later := t0.Add(2 * time.Hour)
	h.add(t, later, domain.Delivery{App: "up", State: domain.DeliveryPending, DueAt: later})
	// An older event recorded afterwards doesn't move "last ran" back.
	h.add(t, t0.Add(time.Hour), domain.Delivery{App: "up", State: domain.DeliverySending, Attempts: 1})
	h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryDelivered, Attempts: 1})
	h.add(t, t0, domain.Delivery{App: "up", State: domain.DeliveryFailed, Attempts: 5, Reason: domain.FailAttemptsExhausted})

	want := map[domain.RuleID]domain.RuleActivity{"a": {LastRanAt: later, Queued: 2}}
	if diff := gocmp.Diff(want, activity()); diff != "" {
		t.Errorf("RuleActivity (-want +got):\n%s", diff)
	}

	// "Last ran" outlives the events, which retention deletes.
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		return tx.DeleteEvents(t.Context(), later.Add(time.Hour), 100)
	})
	if err != nil {
		t.Fatal(err)
	}
	want = map[domain.RuleID]domain.RuleActivity{"a": {LastRanAt: later, Queued: 2}}
	if diff := gocmp.Diff(want, activity()); diff != "" {
		t.Errorf("RuleActivity after retention (-want +got):\n%s", diff)
	}
}

func TestRuleSetByRevision(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	first := seedRules(t, store)
	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.RuleSet(ctx, 1)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(first, got); diff != "" {
			t.Errorf("RuleSet(1) (-want +got):\n%s", diff)
		}
		empty, err := tx.RuleSet(ctx, 0)
		if err != nil || empty.Revision != 0 || empty.Rules != nil {
			t.Errorf("RuleSet(0) = %+v, %v; want the empty set", empty, err)
		}
		_, err = tx.RuleSet(ctx, 2)
		var missing *domain.RevisionNotFoundError
		if !errors.As(err, &missing) || missing.Revision != 2 {
			t.Errorf("RuleSet(2) = %v, want a *RevisionNotFoundError", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestAuditEntries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	entries := []domain.AuditEntry{
		{
			ID: "aud_01", At: t0, Actor: domain.AuditByOperator, Token: "tok_operator",
			Action: domain.AuditRulesApplied, Detail: []byte(`{"revision":1}`),
		},
		{
			ID: "aud_02", At: t0.Add(time.Minute), Actor: domain.AuditByApp, Token: "tok_shop", App: "shop",
			Action: "contracts.published", Detail: []byte(`{}`),
		},
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, e := range entries {
			if err := tx.AddAuditEntry(ctx, e); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := sqlite.AuditEntriesForTest(ctx, store)
	if err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff(entries, got); diff != "" {
		t.Errorf("audit log (-want +got):\n%s", diff)
	}

	// An app entry names its app, and only the hub acts without a token.
	for _, bad := range []domain.AuditEntry{
		{ID: "aud_03", At: t0, Actor: domain.AuditByApp, Token: "tok_shop", Action: "x", Detail: []byte(`{}`)},
		{ID: "aud_04", At: t0, Actor: domain.AuditByOperator, Action: "x", Detail: []byte(`{}`)},
		{ID: "aud_05", At: t0, Actor: domain.AuditByHub, Token: "tok_x", Action: "x", Detail: []byte(`{}`)},
	} {
		err := store.Update(ctx, func(tx core.Tx) error { return tx.AddAuditEntry(ctx, bad) })
		if err == nil {
			t.Errorf("AddAuditEntry(%+v) succeeded, want a constraint error", bad)
		}
	}
}

// TestAuditLogIsAppendOnly: the store port can add an audit entry and do
// nothing else to the log (ADR-0017 §7).
func TestAuditLogIsAppendOnly(t *testing.T) {
	t.Parallel()
	port := reflect.TypeFor[core.Tx]()
	var audit []string
	for i := range port.NumMethod() {
		if name := port.Method(i).Name; strings.Contains(name, "Audit") {
			audit = append(audit, name)
		}
	}
	if diff := gocmp.Diff([]string{"AddAuditEntry"}, audit); diff != "" {
		t.Errorf("core.Tx's audit methods (-want +got):\n%s", diff)
	}
}
