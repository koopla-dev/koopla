package sqlite

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestDueQueryPlan: DueDeliveries reaches deliveries through apps and the
// two partial indexes, so it never scans an app's held deliveries
// (ADR-0013 §9).
func TestDueQueryPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()

	rows, err := store.reader.QueryContext(ctx, "EXPLAIN QUERY PLAN "+dueQuery, sql.Named("now", 0), sql.Named("limit", 8))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}

	text := strings.Join(plan, "\n")
	for _, want := range []string{
		"SEARCH d USING INDEX deliveries_due (app=? AND due_at<?)",
		"SEARCH f USING INDEX deliveries_first (app=? AND due_at<?)",
		"SEARCH s USING COVERING INDEX deliveries_sending (app=?)",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the plan has no %q:\n%s", want, text)
		}
	}
	for _, line := range plan {
		if strings.HasPrefix(line, "SCAN") && line != "SCAN a" {
			t.Errorf("the plan scans %q, want only apps scanned:\n%s", line, text)
		}
	}
}

// TestMigrateDeliveries opens a database that 0005 created, with a delivery
// in each state BORG-396 left, and checks what 0006 makes of each
// (ADR-0013 §9).
func TestMigrateDeliveries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")

	all, err := loadMigrations(migrationFiles)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open(driverName, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db, all[:5]); err != nil {
		t.Fatal(err)
	}
	const rule = `{"call":"invoicer.create_invoice","on":"shop.order.paid","rule":"invoice-on-order"}`
	stmts := []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_operator', '')`,
		`INSERT INTO rules VALUES (1, 'invoice-on-order', 'rules/a.yaml', 'sha256:01', '` + rule + `')`,
	}
	// One event per delivery, received at its number in milliseconds.
	deliveries := []struct{ call, params, problems, state string }{
		{"call_0000000000000001", `'{}'`, `NULL`, "pending"}, // not sent yet
		{"call_0000000000000002", `'{}'`, `NULL`, "pending"}, // sent, but the state wasn't set
		{"call_0000000000000003", `'{}'`, `NULL`, "done"},    // ok
		{"call_0000000000000004", `'{}'`, `NULL`, "done"},    // app_error
		{"call_0000000000000005", `NULL`, `'[{"code":"mapping_error","at":"/map/amount","message":"x"}]'`, "done"},
	}
	for i, d := range deliveries {
		event := "evt_" + strings.Repeat("0", 25) + string(rune('1'+i))
		stmts = append(stmts,
			`INSERT INTO events VALUES ('`+event+`', 'shop', 'order.paid', '1.0.0', `+string(rune('1'+i))+`, '{}', NULL, 1)`,
			`INSERT INTO deliveries VALUES ('`+event+`', 'invoice-on-order', 1, '`+d.call+`', `+d.params+`, `+d.problems+`, '`+d.state+`')`)
	}
	call := func(id, outcome, errorCode string) string {
		return `INSERT INTO calls (id, attempt, app, action, version, started_at, duration_ms, outcome, error_code, params)
		        VALUES ('` + id + `', 1, 'invoicer', 'create_invoice', '1.0.0', 0, 5, '` + outcome + `', ` + errorCode + `, '{}')`
	}
	stmts = append(stmts,
		call("call_0000000000000002", "ok", "NULL"),
		call("call_0000000000000003", "ok", "NULL"),
		call("call_0000000000000004", "app_error", "-32603"),
	)
	for _, stmt := range stmts {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(ctx, path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()

	type row struct {
		Call     domain.CallID
		App      domain.AppID
		State    domain.DeliveryState
		Attempts int
		DueAtMs  int64
		Reason   domain.FailReason
	}
	want := []row{
		{"call_0000000000000001", "invoicer", domain.DeliveryPending, 0, 1, ""},
		{"call_0000000000000002", "invoicer", domain.DeliverySending, 1, 0, ""},
		{"call_0000000000000003", "invoicer", domain.DeliveryDelivered, 1, 0, ""},
		{"call_0000000000000004", "invoicer", domain.DeliveryFailed, 1, 0, domain.FailAttemptsExhausted},
		{"call_0000000000000005", "invoicer", domain.DeliveryFailed, 0, 0, domain.FailMappingError},
	}
	var got []row
	err = store.View(ctx, func(tx core.ReadTx) error {
		for i := range deliveries {
			_, ds, err := tx.Event(ctx, domain.EventID("evt_"+strings.Repeat("0", 25)+string(rune('1'+i))))
			if err != nil {
				return err
			}
			for _, d := range ds {
				r := row{Call: d.Call, App: d.App, State: d.State, Attempts: d.Attempts, Reason: d.Reason}
				if !d.DueAt.IsZero() {
					r.DueAtMs = d.DueAt.UnixMilli()
				}
				got = append(got, r)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("deliveries after 0006 (-want +got):\n%s", diff)
	}

	// The app gained unreached_at, NULL until an attempt misses it.
	err = store.View(ctx, func(tx core.ReadTx) error {
		app, err := tx.App(ctx, "shop")
		if err == nil && !app.UnreachedAt.IsZero() {
			t.Errorf("UnreachedAt after 0006 = %s, want zero", app.UnreachedAt)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
