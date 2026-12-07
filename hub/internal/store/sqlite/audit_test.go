package sqlite_test

import (
	"errors"
	"path/filepath"
	"reflect"
	"slices"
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

// sealedEntries seals n entries by actor in turn, one per minute from t0.
func sealedEntries(t *testing.T, n int) []domain.AuditEntry {
	t.Helper()
	head := domain.EmptyAuditHead
	var out []domain.AuditEntry
	for i := range n {
		at := t0.Add(time.Duration(i) * time.Minute)
		var random [domain.AuditRandomBytes]byte
		random[0] = byte(i)
		//nolint:gosec // G101: made-up ids and URLs, not credentials
		e := domain.AuditEntry{
			ID: domain.NewAuditID(at, random), At: at, Actor: domain.AuditByOperator, Token: "tok_9c1e4be27a10c9d3",
			Apps: []domain.AppID{}, Action: domain.AuditTokenCodeCreated, Detail: []byte(`{"n":1}`),
		}
		switch i % 3 {
		case 1:
			e.Actor, e.Token, e.App, e.Apps = domain.AuditByApp, "tok_5be27a10c9d3e865", "shop", []domain.AppID{"crm", "shop"}
			e.Action = domain.AuditContractPublished
		case 2:
			e.Actor, e.Token, e.Action = domain.AuditByHub, "", domain.AuditTokenOperatorCreated
		}
		sealed, err := domain.SealAuditEntry(head, e)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, sealed)
		head = domain.AuditHead{Seq: sealed.Seq, Hash: sealed.Hash}
	}
	return out
}

func addEntries(t *testing.T, store *sqlite.Store, entries []domain.AuditEntry) {
	t.Helper()
	err := store.Update(t.Context(), func(tx core.Tx) error {
		for _, e := range entries {
			if err := tx.AddAuditEntry(t.Context(), e); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestAuditEntries: every column round-trips, and both reads keep their
// order and bounds.
func TestAuditEntries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	entries := sealedEntries(t, 7)

	err := store.View(ctx, func(tx core.ReadTx) error {
		head, err := tx.AuditHead(ctx)
		if err != nil || head != domain.EmptyAuditHead {
			t.Errorf("AuditHead of an empty log = %+v, %v", head, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	addEntries(t, store, entries)

	reversed := slices.Clone(entries)
	slices.Reverse(reversed)
	err = store.View(ctx, func(tx core.ReadTx) error {
		head, err := tx.AuditHead(ctx)
		if err != nil || head != (domain.AuditHead{Seq: 7, Hash: entries[6].Hash}) {
			t.Errorf("AuditHead = %+v, %v", head, err)
		}
		for _, c := range []struct {
			name string
			read func() ([]domain.AuditEntry, error)
			want []domain.AuditEntry
		}{
			{"before 0", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesBefore(ctx, 0, 100) }, reversed},
			{"before 5, 2", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesBefore(ctx, 5, 2) }, reversed[3:5]},
			{"before 1", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesBefore(ctx, 1, 2) }, nil},
			{"after 0", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesAfter(ctx, 0, 100) }, entries},
			{"after 5", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesAfter(ctx, 5, 100) }, entries[5:]},
			{"after 2, 1", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesAfter(ctx, 2, 1) }, entries[2:3]},
			{"after 7", func() ([]domain.AuditEntry, error) { return tx.AuditEntriesAfter(ctx, 7, 1) }, nil},
		} {
			got, err := c.read()
			if err != nil {
				return err
			}
			if diff := gocmp.Diff(c.want, got); diff != "" {
				t.Errorf("%s (-want +got):\n%s", c.name, diff)
			}
		}
		counts, err := tx.AuditCounts(ctx, t0.Add(2*time.Minute))
		if err != nil {
			return err
		}
		want := map[domain.AuditActor]int{domain.AuditByOperator: 2, domain.AuditByApp: 1, domain.AuditByHub: 2}
		if diff := gocmp.Diff(want, counts); diff != "" {
			t.Errorf("AuditCounts (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// The schema keeps the chain's order and the actors' rules.
	next := entries[6]
	next.ID = "aud_01KBXC3M8N9P0Q1R2S3T4V5W6Z"
	dupSeq := next
	dupID := entries[0]
	dupID.Seq = 8
	for name, bad := range map[string]domain.AuditEntry{
		"a repeated seq":         dupSeq,
		"a repeated id":          dupID,
		"an app without its app": {Seq: 9, ID: "aud_03", At: t0, Actor: domain.AuditByApp, Token: "tok_shop", Action: "x", Detail: []byte(`{}`)},
		"an operator, no token":  {Seq: 9, ID: "aud_04", At: t0, Actor: domain.AuditByOperator, Action: "x", Detail: []byte(`{}`)},
		"the hub with a token":   {Seq: 9, ID: "aud_05", At: t0, Actor: domain.AuditByHub, Token: "tok_x", Action: "x", Detail: []byte(`{}`)},
	} {
		err := store.Update(ctx, func(tx core.Tx) error { return tx.AddAuditEntry(ctx, bad) })
		if err == nil {
			t.Errorf("AddAuditEntry(%s) succeeded, want a constraint error", name)
		}
	}
}

func TestAuditWebhookRow(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	read := func() domain.AuditWebhook {
		t.Helper()
		var w domain.AuditWebhook
		err := store.View(ctx, func(tx core.ReadTx) error {
			var err error
			w, err = tx.AuditWebhook(ctx)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return w
	}
	update := func(fn func(tx core.Tx) error) {
		t.Helper()
		if err := store.Update(ctx, fn); err != nil {
			t.Fatal(err)
		}
	}
	if got := read(); !reflect.ValueOf(got).IsZero() {
		t.Errorf("AuditWebhook never set = %+v, want the zero value", got)
	}

	const url = "https://logs.acme.io/koopla"
	hook := domain.AuditWebhook{URL: url, Enabled: true, SentSeq: 4}
	update(func(tx core.Tx) error { return tx.PutAuditWebhook(ctx, hook) })
	if diff := gocmp.Diff(hook, read()); diff != "" {
		t.Errorf("after Put (-want +got):\n%s", diff)
	}

	mark := func(fn func(tx core.Tx) (bool, error)) bool {
		t.Helper()
		var moved bool
		update(func(tx core.Tx) error {
			var err error
			moved, err = fn(tx)
			return err
		})
		return moved
	}
	failure := domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: 503}
	if !mark(func(tx core.Tx) (bool, error) { return tx.MarkAuditFailed(ctx, url, 4, t0, failure) }) {
		t.Fatal("MarkAuditFailed from the stored progress = false")
	}
	// A second failure keeps the first FailingSince.
	timeout := domain.WebhookError{Code: domain.WebhookTimeout}
	mark(func(tx core.Tx) (bool, error) { return tx.MarkAuditFailed(ctx, url, 4, t0.Add(time.Minute), timeout) })
	want := hook
	want.FailingSince, want.LastError = t0, &timeout
	if diff := gocmp.Diff(want, read()); diff != "" {
		t.Errorf("after two failures (-want +got):\n%s", diff)
	}

	// Only from the URL and progress the sender read.
	for name, fn := range map[string]func(tx core.Tx) (bool, error){
		"sent, other URL":      func(tx core.Tx) (bool, error) { return tx.MarkAuditSent(ctx, "https://x.io/", 4, 5, t0) },
		"sent, other progress": func(tx core.Tx) (bool, error) { return tx.MarkAuditSent(ctx, url, 3, 5, t0) },
		"failed, other URL":    func(tx core.Tx) (bool, error) { return tx.MarkAuditFailed(ctx, "https://x.io/", 4, t0, failure) },
	} {
		if mark(fn) {
			t.Errorf("%s moved the webhook", name)
		}
	}
	if !mark(func(tx core.Tx) (bool, error) { return tx.MarkAuditSent(ctx, url, 4, 5, t0.Add(2*time.Minute)) }) {
		t.Fatal("MarkAuditSent from the stored progress = false")
	}
	want = domain.AuditWebhook{URL: url, Enabled: true, SentSeq: 5, LastSentAt: t0.Add(2 * time.Minute)}
	if diff := gocmp.Diff(want, read()); diff != "" {
		t.Errorf("after a send (-want +got):\n%s", diff)
	}

	// A disabled webhook doesn't move.
	off := want
	off.Enabled = false
	update(func(tx core.Tx) error { return tx.PutAuditWebhook(ctx, off) })
	if mark(func(tx core.Tx) (bool, error) { return tx.MarkAuditSent(ctx, url, 5, 6, t0) }) {
		t.Error("MarkAuditSent moved a disabled webhook")
	}
	// Enabled needs a URL.
	err := store.Update(ctx, func(tx core.Tx) error { return tx.PutAuditWebhook(ctx, domain.AuditWebhook{Enabled: true}) })
	if err == nil {
		t.Error("PutAuditWebhook(enabled with no URL) succeeded")
	}
}

// TestAuditLogIsAppendOnly: the store port can add an audit entry and do
// nothing else to the log (ADR-0017 §7, ADR-0019 §4). Its other writes
// touch only the webhook's row.
func TestAuditLogIsAppendOnly(t *testing.T) {
	t.Parallel()
	port, reads := reflect.TypeFor[core.Tx](), reflect.TypeFor[core.ReadTx]()
	var audit []string
	for i := range port.NumMethod() {
		name := port.Method(i).Name
		if _, isRead := reads.MethodByName(name); strings.Contains(name, "Audit") && !isRead {
			audit = append(audit, name)
		}
	}
	want := []string{"AddAuditEntry", "MarkAuditFailed", "MarkAuditSent", "PutAuditWebhook"}
	if diff := gocmp.Diff(want, audit); diff != "" {
		t.Errorf("core.Tx's audit writes (-want +got):\n%s", diff)
	}
}

// TestMigrationDropsUnsealedEntries: migration 0011 runs on a database
// with 0010's entries, which have no hash, and drops them (ADR-0019 §4).
func TestMigrationDropsUnsealedEntries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")
	if err := sqlite.MigrateForTest(ctx, path, 10); err != nil {
		t.Fatal(err)
	}
	err := sqlite.ExecSQLForTest(ctx, path, `INSERT INTO audit_log (id, at, actor, token, app, action, detail)
		VALUES ('aud_01', 0, 'operator', 'tok_operator', NULL, 'rules.applied', '{}')`)
	if err != nil {
		t.Fatal(err)
	}
	store := open(t, path)
	err = store.View(ctx, func(tx core.ReadTx) error {
		head, err := tx.AuditHead(ctx)
		if err != nil || head != domain.EmptyAuditHead {
			t.Errorf("AuditHead after 0011 = %+v, %v; want the empty log", head, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	addEntries(t, store, sealedEntries(t, 2))
}
