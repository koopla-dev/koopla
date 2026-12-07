package sqlite_test

import (
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec/validate"
)

// seedRules stores the app shop at 4.0.1 and revision 1 of the rule set,
// with the rules a and b.
func seedRules(t *testing.T, store *sqlite.Store) domain.RuleSetRecord {
	t.Helper()
	ctx := t.Context()

	set := domain.RuleSetRecord{
		Revision: 1, AppliedAt: t0, AppliedBy: "tok_operator", Commit: "main@4f2a91c",
		Rules: []domain.RuleRecord{
			{ID: "a", Source: "rules/a.yaml", Digest: "sha256:0a", Document: []byte(`{"rule":"a"}`)},
			{ID: "b", Source: "rules/b.yaml", Digest: "sha256:0b", Document: []byte(`{"rule":"b"}`)},
		},
	}
	shop := record(t, "shop", "4.0.1", t0)
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.AddManifest(ctx, shop); err != nil {
			return err
		}
		if err := tx.PutApp(ctx, domain.App{ID: "shop", Current: shop.Version, LastSeen: t0}); err != nil {
			return err
		}
		return tx.AddRuleSet(ctx, set)
	})
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	return set
}

// shopVersion is the version seedRules stores.
func shopVersion(t *testing.T) domain.Version {
	t.Helper()
	v, err := domain.ParseVersion("4.0.1")
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestRuleSetRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	err := store.View(ctx, func(tx core.ReadTx) error {
		s, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		if s.Revision != 0 || s.Rules != nil {
			t.Errorf("ActiveRuleSet with none applied = %+v, want revision 0 and no rules", s)
		}
		n, err := tx.RuleSetRevision(ctx)
		if n != 0 {
			t.Errorf("RuleSetRevision with none applied = %d, want 0", n)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	first := seedRules(t, store)
	second := domain.RuleSetRecord{Revision: 2, AppliedAt: t0.Add(time.Hour), AppliedBy: "tok_operator"}
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddRuleSet(ctx, second) }); err != nil {
		t.Fatalf("AddRuleSet: %v", err)
	}
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddRuleSet(ctx, first) }); err == nil {
		t.Error("AddRuleSet of a stored revision: stored, want an error")
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		s, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(second, s); diff != "" {
			t.Errorf("ActiveRuleSet (-want +got):\n%s", diff)
		}
		n, err := tx.RuleSetRevision(ctx)
		if n != 2 {
			t.Errorf("RuleSetRevision = %d, want 2", n)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.Rule(ctx, 1, "b")
		if err != nil {
			return err
		}
		if diff := gocmp.Diff(first.Rules[1], got); diff != "" {
			t.Errorf("Rule(1, b) of an older revision (-want +got):\n%s", diff)
		}
		_, err = tx.Rule(ctx, 2, "b")
		var notFound *domain.RuleNotFoundError
		if !errors.As(err, &notFound) || notFound.Revision != 2 || notFound.ID != "b" {
			t.Errorf("Rule(2, b): got %v, want a *RuleNotFoundError", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Revision 1 keeps its rules, sorted by id.
	if err := store.Update(ctx, func(tx core.Tx) error {
		return tx.AddRuleSet(ctx, domain.RuleSetRecord{Revision: 3, AppliedAt: t0, AppliedBy: "tok_operator", Rules: []domain.RuleRecord{first.Rules[1], first.Rules[0]}})
	}); err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		s, err := tx.ActiveRuleSet(ctx)
		if err == nil && (len(s.Rules) != 2 || s.Rules[0].ID != "a") {
			t.Errorf("ActiveRuleSet rules = %v, want a then b", s.Rules)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestEventRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	seedRules(t, store)

	matched := domain.EventRecord{
		ID: "evt_01M95W1M3YKGZ538QGFD6HHSN1", App: "shop", Event: "order.paid", Version: shopVersion(t),
		ReceivedAt: t0, Payload: []byte(`{"total":129.9,"currency":"EUR"}`), RuleSet: 1,
	}
	deliveries := []domain.Delivery{
		{
			Event: matched.ID, Rule: "a", RuleSet: 1, Call: "call_000000000000000a", App: "invoicer",
			Params: []byte(`{"amount":129.9}`), State: domain.DeliveryPending, DueAt: t0,
		},
		{
			Event: matched.ID, Rule: "b", RuleSet: 1, Call: "call_000000000000000b", App: "invoicer",
			State: domain.DeliveryFailed, Reason: domain.FailMappingError,
			Problems: []validate.Problem{{Code: validate.CodeMappingError, At: "/map/amount", Message: "T2002"}},
		},
	}
	// Every column that may be NULL is NULL here: no problems and no rule set.
	broken := domain.EventRecord{
		ID: "evt_01M95W1M3YKGZ538QGFD6HHSN2", App: "shop", Event: "order.paid", Version: shopVersion(t),
		ReceivedAt: t0, Payload: []byte(`{}`),
		Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/payload", Message: "missing property 'total'"}},
	}
	unmatched := broken
	unmatched.ID, unmatched.Problems = "evt_01M95W1M3YKGZ538QGFD6HHSN3", nil

	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.AddEvent(ctx, matched, deliveries); err != nil {
			return err
		}
		if err := tx.AddEvent(ctx, broken, nil); err != nil {
			return err
		}
		return tx.AddEvent(ctx, unmatched, nil)
	})
	if err != nil {
		t.Fatalf("AddEvent: %v", err)
	}

	for _, want := range []struct {
		e  domain.EventRecord
		ds []domain.Delivery
	}{{matched, deliveries}, {broken, nil}, {unmatched, nil}} {
		err := store.View(ctx, func(tx core.ReadTx) error {
			e, ds, err := tx.Event(ctx, want.e.ID)
			if err != nil {
				return err
			}
			if diff := gocmp.Diff(want.e, e, versionText); diff != "" {
				t.Errorf("Event(%s) (-want +got):\n%s", want.e.ID, diff)
			}
			if diff := gocmp.Diff(want.ds, ds); diff != "" {
				t.Errorf("Event(%s) deliveries (-want +got):\n%s", want.e.ID, diff)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		_, _, err := tx.Event(ctx, "evt_00000000000000000000000000")
		var notFound *domain.EventNotFoundError
		if !errors.As(err, &notFound) || notFound.ID != "evt_00000000000000000000000000" {
			t.Errorf("Event of an unknown id: got %v, want an *EventNotFoundError", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDeleteEventsKeepsPending(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	seedRules(t, store)

	// 12 old events, one a millisecond: the odd ones have a pending
	// delivery, and 10 a sending one. And one that arrives at the cut-off.
	cutoff := t0.Add(time.Hour)
	id := func(i int) domain.EventID { return domain.EventID(fmt.Sprintf("evt_%026d", i)) }
	err := store.Update(ctx, func(tx core.Tx) error {
		for i := range 13 {
			received := t0.Add(time.Duration(i) * time.Millisecond)
			if i == 12 {
				received = cutoff
			}
			e := domain.EventRecord{
				ID: id(i), App: "shop", Event: "order.paid", Version: shopVersion(t),
				ReceivedAt: received, Payload: []byte(`{}`), RuleSet: 1,
			}
			d := domain.Delivery{
				Event: e.ID, Rule: "a", RuleSet: 1, Call: domain.CallID(fmt.Sprintf("call_%016d", i)), App: "shop",
				Params: []byte(`{}`), State: domain.DeliveryDelivered, Attempts: 1,
			}
			switch {
			case i%2 == 1:
				d.State, d.Attempts, d.DueAt = domain.DeliveryPending, 0, received
			case i == 10:
				d.State = domain.DeliverySending
			}
			if err := tx.AddEvent(ctx, e, []domain.Delivery{d}); err != nil {
				return err
			}
		}
		return tx.DeleteEvents(ctx, cutoff, 4)
	})
	if err != nil {
		t.Fatal(err)
	}

	kept := func() []int {
		t.Helper()
		var out []int
		err := store.View(ctx, func(tx core.ReadTx) error {
			for i := range 13 {
				_, ds, err := tx.Event(ctx, id(i))
				var notFound *domain.EventNotFoundError
				switch {
				case errors.As(err, &notFound):
					continue
				case err != nil:
					return err
				case len(ds) != 1:
					t.Errorf("event %d has %d deliveries, want 1", i, len(ds))
				}
				out = append(out, i)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	// The 4 oldest events without a pending or sending delivery go first.
	if diff := gocmp.Diff([]int{1, 3, 5, 7, 8, 9, 10, 11, 12}, kept()); diff != "" {
		t.Errorf("after one delete, kept (-want +got):\n%s", diff)
	}

	if err := store.Update(ctx, func(tx core.Tx) error { return tx.DeleteEvents(ctx, cutoff, 10) }); err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff([]int{1, 3, 5, 7, 9, 10, 11, 12}, kept()); diff != "" {
		t.Errorf("after two deletes, kept (-want +got):\n%s", diff)
	}
	// Their deliveries went with them: the call ids are free again.
	err = store.Update(ctx, func(tx core.Tx) error {
		e := domain.EventRecord{ID: "evt_x", App: "shop", Event: "order.paid", Version: shopVersion(t), ReceivedAt: t0, Payload: []byte(`{}`), RuleSet: 1}
		return tx.AddEvent(ctx, e, []domain.Delivery{{
			Event: e.ID, Rule: "a", RuleSet: 1, Call: "call_0000000000000000", App: "shop", Params: []byte(`{}`),
			State: domain.DeliveryPending, DueAt: t0,
		}})
	})
	if err != nil {
		t.Errorf("a deleted delivery's call id: %v, want it free", err)
	}
}

func TestEventConstraints(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	seedRules(t, store)

	ok := domain.EventRecord{
		ID: "evt_1", App: "shop", Event: "order.paid", Version: shopVersion(t),
		ReceivedAt: t0, Payload: []byte(`{}`), RuleSet: 1,
	}
	okDelivery := domain.Delivery{
		Event: "evt_1", Rule: "a", RuleSet: 1, Call: "call_1", App: "shop", Params: []byte(`{}`),
		State: domain.DeliveryPending, DueAt: t0,
	}
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddEvent(ctx, ok, []domain.Delivery{okDelivery}) }); err != nil {
		t.Fatalf("AddEvent: %v", err)
	}

	problem := []validate.Problem{{Code: validate.CodeSchema, At: "/payload", Message: "x"}}
	for _, tt := range []struct {
		name   string
		change func(e *domain.EventRecord, d *domain.Delivery)
	}{
		{"the same id again", func(*domain.EventRecord, *domain.Delivery) {}},
		{"an unknown app", func(e *domain.EventRecord, _ *domain.Delivery) { e.App = "nope" }},
		{"an unknown revision", func(e *domain.EventRecord, _ *domain.Delivery) { e.RuleSet = 9 }},
		{"problems and a revision", func(e *domain.EventRecord, _ *domain.Delivery) { e.Problems = problem }},
		{"a rule not in the revision", func(_ *domain.EventRecord, d *domain.Delivery) { d.Rule = "c" }},
		{"a call id used twice", func(_ *domain.EventRecord, d *domain.Delivery) { d.Call = "call_1" }},
		{"sending, not mapped", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.Params, d.State, d.DueAt, d.Attempts = nil, domain.DeliverySending, time.Time{}, 1
		}},
		{"paused with a due time", func(_ *domain.EventRecord, d *domain.Delivery) { d.State = domain.DeliveryPaused }},
		{"paused with a reason", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.DueAt, d.Reason = domain.DeliveryPaused, time.Time{}, domain.FailExpired
		}},
		{"rule_removed with problems", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.Params, d.Problems, d.State, d.DueAt, d.Reason = nil, problem, domain.DeliveryFailed, time.Time{}, domain.FailRuleRemoved
		}},
		{"params and problems", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.Problems, d.State, d.DueAt, d.Reason = problem, domain.DeliveryFailed, time.Time{}, domain.FailMappingError
		}},
		{"pending with problems", func(_ *domain.EventRecord, d *domain.Delivery) { d.Params, d.Problems = nil, problem }},
		{"problems failing for another reason", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.Params, d.Problems, d.State, d.DueAt, d.Reason = nil, problem, domain.DeliveryFailed, time.Time{}, domain.FailExpired
		}},
		{"an unknown state", func(_ *domain.EventRecord, d *domain.Delivery) { d.State = "done" }},
		{"an unknown reason", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.DueAt, d.Reason = domain.DeliveryFailed, time.Time{}, "lost"
		}},
		{"pending with no due time", func(_ *domain.EventRecord, d *domain.Delivery) { d.DueAt = time.Time{} }},
		{"sending with a due time", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.Attempts = domain.DeliverySending, 1
		}},
		{"failed with no reason", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.DueAt, d.Attempts = domain.DeliveryFailed, time.Time{}, 1
		}},
		{"pending with a reason", func(_ *domain.EventRecord, d *domain.Delivery) { d.Reason = domain.FailExpired }},
		{"delivered with no attempt", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.DueAt = domain.DeliveryDelivered, time.Time{}
		}},
		{"sending with no attempt", func(_ *domain.EventRecord, d *domain.Delivery) {
			d.State, d.DueAt = domain.DeliverySending, time.Time{}
		}},
		{"negative attempts", func(_ *domain.EventRecord, d *domain.Delivery) { d.Attempts = -1 }},
	} {
		e, d := ok, okDelivery
		e.ID, d.Event, d.Call = "evt_2", "evt_2", "call_2"
		if tt.name == "the same id again" {
			e.ID, d.Event = ok.ID, ok.ID
		}
		tt.change(&e, &d)
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddEvent(ctx, e, []domain.Delivery{d}) }); err == nil {
			t.Errorf("%s: stored, want a constraint error", tt.name)
		}
	}

	for _, tt := range []struct{ name, sql string }{
		{"revision 0", `INSERT INTO rule_sets (revision, applied_at, applied_by) VALUES (0, 0, 'tok_operator')`},
		{"a rule in no revision", `INSERT INTO rules VALUES (7, 'a', 'a.yaml', 'sha256:00', '{}')`},
	} {
		if err := sqlite.ExecForTest(ctx, store, tt.sql); err == nil {
			t.Errorf("%s: stored, want a constraint error", tt.name)
		}
	}
}
