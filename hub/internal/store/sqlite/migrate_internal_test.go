package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestEmbeddedMigrations(t *testing.T) {
	t.Parallel()

	if _, err := loadMigrations(migrationFiles); err != nil {
		t.Fatal(err)
	}
}

func TestLoadMigrationsNumbering(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		files []string
		want  string // in the error; empty for success
	}{
		{"numbered from 0001", []string{"0001_a.sql", "0002_b_c.sql"}, ""},
		{"gap", []string{"0001_a.sql", "0003_c.sql"}, "want number 0002"},
		{"starts at 0002", []string{"0002_b.sql"}, "want number 0001"},
		{"duplicate number", []string{"0001_a.sql", "0001_b.sql"}, "want number 0002"},
		{"bad name", []string{"0001-a.sql"}, "NNNN_snake_name.sql"},
		{"capitals", []string{"0001_Registry.sql"}, "NNNN_snake_name.sql"},
		{"not sql", []string{"0001_a.txt"}, "NNNN_snake_name.sql"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			fsys := fstest.MapFS{}
			for _, f := range tt.files {
				fsys["migrations/"+f] = &fstest.MapFile{Data: []byte("SELECT 1;")}
			}
			_, err := loadMigrations(fsys)
			switch {
			case tt.want == "" && err != nil:
				t.Errorf("loadMigrations: %v", err)
			case tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)):
				t.Errorf("loadMigrations error = %v, want one containing %q", err, tt.want)
			}
		})
	}
}

// TestMigrateFromEveryVersion builds a database at each earlier schema
// version and opens it with this binary, which must bring it to the latest.
func TestMigrateFromEveryVersion(t *testing.T) {
	t.Parallel()

	all, err := loadMigrations(migrationFiles)
	if err != nil {
		t.Fatal(err)
	}
	for from := range len(all) {
		t.Run(all[from].name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			path := filepath.Join(t.TempDir(), "hub.db")

			db, err := sql.Open(driverName, path)
			if err != nil {
				t.Fatal(err)
			}
			if err := migrate(ctx, db, all[:from]); err != nil {
				t.Fatalf("migrate to version %d: %v", from, err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}

			store, err := Open(ctx, path)
			if err != nil {
				t.Fatalf("Open from version %d: %v", from, err)
			}
			defer func() {
				if err := store.Close(); err != nil {
					t.Error(err)
				}
			}()
			var version int
			if err := store.reader.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
				t.Fatal(err)
			}
			if version != len(all) {
				t.Errorf("user_version = %d after Open, want %d", version, len(all))
			}
		})
	}
}

func TestFailedMigrationLeavesDatabaseAsItWas(t *testing.T) {
	t.Parallel()
	ctx := t.Context()

	db, err := sql.Open(driverName, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()

	broken := []migration{
		{number: 1, name: "0001_ok.sql", sql: "CREATE TABLE a (x INTEGER) STRICT;"},
		{number: 2, name: "0002_broken.sql", sql: "CREATE TABLE b (x INTEGER) STRICT; NOT SQL;"},
	}
	if err := migrate(ctx, db, broken); err == nil {
		t.Fatal("migrate with a broken migration succeeded")
	}

	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != 1 {
		t.Errorf("user_version = %d, want 1: the broken migration must not count", version)
	}
	var tables int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema WHERE name = 'b'").Scan(&tables); err != nil {
		t.Fatal(err)
	}
	if tables != 0 {
		t.Error("table b exists: the broken migration was partly applied")
	}
}

// TestMigrateKeepsRegistry opens a database that 0001 created and holds an
// app, and pairs a token with that app after the upgrade (ADR-0007 §11).
func TestMigrateKeepsRegistry(t *testing.T) {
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
	if err := migrate(ctx, db, all[:1]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps VALUES ('shop', '1.0.0', 0)`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	_, err = store.writer.ExecContext(ctx,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at) VALUES ('tok_1', 'sha256:01', 'app', 'shop', '', 'kpl_live_0000', 0)`)
	if err != nil {
		t.Errorf("a token for the app 0001 stored: %v", err)
	}
}

// TestMigrateKeepsAccess opens a database that 0002 created and holds an app
// with a token, and logs a call to that app after the upgrade (ADR-0009 §6).
func TestMigrateKeepsAccess(t *testing.T) {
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
	if err := migrate(ctx, db, all[:2]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at) VALUES ('tok_1', 'sha256:01', 'app', 'shop', 'actions:serve', 'kpl_live_0000', 0)`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	err = store.Update(ctx, func(tx core.Tx) error {
		tokens, err := tx.AppTokens(ctx, "shop")
		if err != nil {
			return err
		}
		if len(tokens) != 1 || tokens[0].ID != "tok_1" {
			t.Errorf("AppTokens(shop) after the upgrade = %+v, want tok_1", tokens)
		}
		return tx.AddCallRecord(ctx, domain.CallRecord{
			ID: "call_1", Attempt: 1, App: "shop", Action: "a", Outcome: domain.CallRefused,
			Reason: domain.RefusedActionNotFound, Params: []byte(`{}`),
		})
	})
	if err != nil {
		t.Errorf("a call to the app 0002 stored: %v", err)
	}
}

// TestMigrateKeepsCalls opens a database that 0004 created and holds an app
// with calls, and reads its traffic after the upgrade through calls_by_app
// (ADR-0012 §1).
func TestMigrateKeepsCalls(t *testing.T) {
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
	if err := migrate(ctx, db, all[:4]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO calls (id, attempt, app, action, version, started_at, duration_ms, outcome, params)
		 VALUES ('call_1', 1, 'shop', 'a', '1.0.0', 1000, 5, 'ok', '{}'),
		        ('call_2', 1, 'shop', 'a', '1.0.0', 2000, 5, 'timeout', '{}')`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	var indexes int
	if err := store.reader.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_schema WHERE type = 'index' AND name = 'calls_by_app'`).Scan(&indexes); err != nil {
		t.Fatal(err)
	}
	if indexes != 1 {
		t.Error("calls_by_app is missing after the upgrade")
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		last, err := tx.LastCallTimes(ctx)
		if err != nil {
			return err
		}
		if want := fromMillis(2000); !last["shop"].Equal(want) {
			t.Errorf("LastCallTimes after the upgrade = %v, want shop at %s", last, want)
		}
		failing, err := tx.FailingCalls(ctx, fromMillis(0))
		if err != nil {
			return err
		}
		if len(failing) != 1 || failing[0].ID != "call_2" {
			t.Errorf("FailingCalls after the upgrade = %+v, want call_2", failing)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestMigrateKeepsDeliveries opens a database that 0008 created and holds
// an event with a delivery that has made an attempt, and reads it as a row
// of the Events feed after the upgrade: its changes start at 0, and the
// next move adds 1 (ADR-0015 §8).
func TestMigrateKeepsDeliveries(t *testing.T) {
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
	if err := migrate(ctx, db, all[:8]); err != nil {
		t.Fatal(err)
	}
	const id = "evt_01M95W1M3YKGZ538QGFD6HHSN1"
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_operator', '')`,
		`INSERT INTO rules VALUES (1, 'r', 'rules/r.yaml', 'sha256:00', '{"rule":"r","on":"shop.order.paid","call":"shop.refund","retry":{"attempts":3}}')`,
		`INSERT INTO events VALUES ('` + id + `', 'shop', 'order.paid', '1.0.0', 1000, '{}', NULL, 1)`,
		`INSERT INTO deliveries (event, rule, rule_set, call, app, params, state, attempts, due_at)
		 VALUES ('` + id + `', 'r', 1, 'call_0000000000000001', 'shop', '{}', 'pending', 1, 2000)`,
		`INSERT INTO calls (id, attempt, app, action, version, rule, event, started_at, duration_ms, outcome, params)
		 VALUES ('call_0000000000000001', 1, 'shop', 'refund', '1.0.0', 'r', '` + id + `', 1500, 10000, 'timeout', '{}')`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	read := func() domain.EventSummary {
		var rows []domain.EventSummary
		if err := store.View(ctx, func(tx core.ReadTx) error {
			var err error
			rows, err = tx.EventsByID(ctx, []domain.EventID{id})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if len(rows) != 1 || len(rows[0].Deliveries) != 1 {
			t.Fatalf("EventsByID after the upgrade = %+v, want the event with its delivery", rows)
		}
		return rows[0]
	}
	row := read()
	d := row.Deliveries[0]
	if row.Status() != domain.EventRetrying || d.Changes != 0 || d.Action != "refund" || d.MaxAttempts != 3 ||
		d.Last == nil || d.Last.Outcome != domain.CallTimeout || d.Last.Duration != 10*time.Second {
		t.Errorf("the row after the upgrade = %+v %+v, want retrying with 0 changes, refund, 3 attempts and the timeout", row, d)
	}
	if err := store.Update(ctx, func(tx core.Tx) error {
		_, err := tx.ClaimDelivery(ctx, d.Call, 2, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := read().Changes(); got != 1 {
		t.Errorf("changes after a claim = %d, want 1", got)
	}
}

// TestMigrateKeepsEveryDeliveryState: 0012 rebuilds deliveries with a
// delivery in each state of 0011 and keeps every row as it was (ADR-0022
// §11).
func TestMigrateKeepsEveryDeliveryState(t *testing.T) {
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
	if err := migrate(ctx, db, all[:11]); err != nil {
		t.Fatal(err)
	}
	stmts := []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_operator', '')`,
		`INSERT INTO rules VALUES (1, 'r', 'rules/r.yaml', 'sha256:00', '{}')`,
	}
	states := []string{
		`'{}', NULL, 'pending', 0, 2000, NULL`,
		`'{}', NULL, 'sending', 1, NULL, NULL`,
		`'{}', NULL, 'delivered', 1, NULL, NULL`,
		`'{}', NULL, 'failed', 3, NULL, 'attempts_exhausted'`,
		`NULL, '[{"code":"type","at":"/map/a","message":"m"}]', 'failed', 0, NULL, 'mapping_error'`,
	}
	for i, st := range states {
		id := fmt.Sprintf("evt_%026d", i)
		stmts = append(stmts,
			`INSERT INTO events VALUES ('`+id+`', 'shop', 'order.paid', '1.0.0', 1000, '{}', NULL, 1)`,
			fmt.Sprintf(`INSERT INTO deliveries (event, rule, rule_set, call, app, params, problems, state, attempts, due_at, reason, changes)
			 VALUES ('%s', 'r', 1, 'call_%016d', 'shop', %s, %d)`, id, i, st, i))
	}
	for _, stmt := range stmts {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	dump := func(db *sql.DB) []string {
		rows, err := db.QueryContext(ctx, `SELECT quote(event) || quote(call) || quote(params) || quote(problems) || quote(state) ||
		  quote(attempts) || quote(due_at) || quote(reason) || quote(changes) FROM deliveries ORDER BY event`)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		var out []string
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			out = append(out, s)
		}
		return out
	}
	before := dump(db)
	if err := migrate(ctx, db, all); err != nil {
		t.Fatalf("migrate to 0012: %v", err)
	}
	if diff := cmp.Diff(before, dump(db)); diff != "" {
		t.Errorf("deliveries after 0012 (-before +after):\n%s", diff)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}

// TestMigrateBackfillsRuleRuns: 0010 fills rule_runs from the events still
// kept, so "last ran" holds across the upgrade.
func TestMigrateBackfillsRuleRuns(t *testing.T) {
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
	if err := migrate(ctx, db, all[:9]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_operator', '')`,
		`INSERT INTO rules VALUES (1, 'a', 'rules/a.yaml', 'sha256:0a', '{"rule":"a","call":"shop.x"}')`,
		`INSERT INTO events (id, app, event, version, received_at, payload, rule_set)
		 VALUES ('evt_1', 'shop', 'e', '1.0.0', 1000, '{}', 1), ('evt_2', 'shop', 'e', '1.0.0', 3000, '{}', 1)`,
		`INSERT INTO deliveries (event, rule, rule_set, call, app, params, state, attempts, due_at)
		 VALUES ('evt_1', 'a', 1, 'call_1', 'shop', '{}', 'pending', 0, 1000),
		        ('evt_2', 'a', 1, 'call_2', 'shop', '{}', 'delivered', 1, NULL)`,
	} {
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
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.RuleActivity(ctx)
		if err != nil {
			return err
		}
		if a := got["a"]; len(got) != 1 || !a.LastRanAt.Equal(fromMillis(3000)) || a.Queued != 1 {
			t.Errorf("RuleActivity after the upgrade = %+v, want a last ran at 3000 with 1 queued", got)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestMigrateKeepsTokensAndCodes: 0012 rebuilds tokens with the same ids,
// so a used pairing code still names its token, and the new table takes CI
// tokens (ADR-0021 §3).
func TestMigrateKeepsTokensAndCodes(t *testing.T) {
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
	if err := migrate(ctx, db, all[:11]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at) VALUES ('tok_1', 'sha256:01', 'app', 'shop', 'actions:serve', 'kpl_live_0000', 0)`,
		`INSERT INTO tokens (id, hash, kind, scopes, prefix, created_at) VALUES ('tok_2', 'sha256:02', 'operator', '', 'kpl_op_0000', 0)`,
		`INSERT INTO pairing_codes (id, hash, scopes, created_at, expires_at, used_at, token) VALUES ('pc_1', 'sha256:c1', 'actions:serve', 0, 1, 0, 'tok_1')`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	ci := domain.Token{
		ID: "tok_3", Kind: domain.TokenCI, Hash: "sha256:03", App: "shop", Scopes: domain.CIScopes(),
		Prefix: "kpl_ci_0000", CreatedAt: time.UnixMilli(0).UTC(),
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		if len(tokens) != 2 {
			t.Errorf("Tokens after the upgrade = %+v, want tok_1 and tok_2", tokens)
		}
		code, err := tx.PairingCode(ctx, "pc_1")
		if err != nil {
			return err
		}
		if code.Token != "tok_1" || code.App != "shop" {
			t.Errorf("pc_1 after the upgrade = %+v, want tok_1 of shop", code)
		}
		return tx.PutToken(ctx, ci)
	})
	if err != nil {
		t.Fatalf("a CI token after the upgrade: %v", err)
	}
	rows, err := store.reader.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	if rows.Next() {
		t.Error("foreign_key_check reports a violation after the upgrade")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	var codes string
	if err := store.reader.QueryRowContext(ctx, `SELECT sql FROM sqlite_schema WHERE name = 'pairing_codes'`).Scan(&codes); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(codes, `REFERENCES "tokens"`) && !strings.Contains(codes, "REFERENCES tokens") {
		t.Errorf("pairing_codes after the upgrade = %s, want its token to reference tokens", codes)
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		return tx.PutPairingCode(ctx, domain.PairingCode{
			ID: "pc_2", Hash: "sha256:c2", CreatedAt: time.UnixMilli(0), ExpiresAt: time.UnixMilli(1), UsedAt: time.UnixMilli(0), Token: "tok_nope",
		})
	})
	if err == nil {
		t.Error("a code whose token does not exist was stored after the upgrade")
	}
}

// TestMigrateLeavesSentNull: rules applied before 0015 have no sent, so
// they read as their canonical document.
func TestMigrateLeavesSentNull(t *testing.T) {
	t.Parallel()
	ctx := t.Context()

	all, err := loadMigrations(migrationFiles)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open(driverName, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := migrate(ctx, db, all[:14]); err != nil {
		t.Fatal(err)
	}
	_, err = db.ExecContext(ctx, `
INSERT INTO rule_sets (revision, applied_at, applied_by, commit_ref) VALUES (1, 0, 'tok_operator', '');
INSERT INTO rules (revision, id, source, digest, document) VALUES (1, 'a', 'rules/a.yaml', 'sha256:0a', '{"on":"x","rule":"a"}');`)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, db, all); err != nil {
		t.Fatalf("migrate to 0015: %v", err)
	}
	var sent sql.NullString
	if err := db.QueryRowContext(ctx, `SELECT sent FROM rules WHERE id = 'a'`).Scan(&sent); err != nil {
		t.Fatal(err)
	}
	if sent.Valid {
		t.Errorf("sent after 0015 = %q, want NULL", sent.String)
	}
}

// TestMigrateAddsServerCredentials: a database created by 0016 keeps its
// tokens, and its tokens take server credentials after 0017 (ADR-0030 §4).
func TestMigrateAddsServerCredentials(t *testing.T) {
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
	if err := migrate(ctx, db, all[:16]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('mailer', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('mailer', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at) VALUES ('tok_1', 'sha256:01', 'app', 'mailer', 'actions:serve', 'kpl_live_0000', 0)`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	c := domain.SealedCredential{
		CredentialLabel: domain.CredentialLabel{Token: "tok_1", Kind: domain.CredentialBearer, Origin: "https://mailer.example"},
		KeyID:           "0123456789abcdef", Sealed: []byte{1, 2, 3}, SetAt: time.UnixMilli(5).UTC(),
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		if sealed, err := tx.ServerCredentials(ctx); err != nil || len(sealed) != 0 {
			t.Errorf("ServerCredentials after the upgrade = %v, %v, want none", sealed, err)
		}
		return tx.PutServerCredential(ctx, c)
	})
	if err != nil {
		t.Fatalf("a credential after the upgrade: %v", err)
	}
}

// TestMigrateKeepsBearerCredentials: 0018 rebuilds server_credentials on a
// database 0017 made, keeps every bearer row byte for byte, and then takes
// oauth rows (ADR-0034 §8).
func TestMigrateKeepsBearerCredentials(t *testing.T) {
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
	if err := migrate(ctx, db, all[:17]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('mailer', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('mailer', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at) VALUES
		   ('tok_1', 'sha256:01', 'app', 'mailer', 'actions:serve', 'kpl_live_0000', 0),
		   ('tok_2', 'sha256:02', 'app', 'mailer', 'actions:serve', 'kpl_live_0001', 0),
		   ('tok_3', 'sha256:03', 'app', 'mailer', 'actions:serve', 'kpl_live_0002', 0)`,
		`INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at) VALUES
		   ('tok_1', 'bearer', 'https://mailer.example', '0123456789abcdef', x'00ff01', 5),
		   ('tok_2', 'bearer', 'http://127.0.0.1:7410', 'fedcba9876543210', x'', 7)`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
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
	want := []domain.SealedCredential{
		{
			CredentialLabel: domain.CredentialLabel{Token: "tok_1", Kind: domain.CredentialBearer, Origin: "https://mailer.example"},
			KeyID:           "0123456789abcdef", Sealed: []byte{0, 0xff, 1}, SetAt: fromMillis(5),
		},
		{
			CredentialLabel: domain.CredentialLabel{Token: "tok_2", Kind: domain.CredentialBearer, Origin: "http://127.0.0.1:7410"},
			KeyID:           "fedcba9876543210", Sealed: []byte{}, SetAt: fromMillis(7),
		},
	}
	grant := domain.SealedCredential{
		CredentialLabel: domain.CredentialLabel{Token: "tok_3", Kind: domain.CredentialOAuth, Origin: "https://mailer.example"},
		KeyID:           "0123456789abcdef", Sealed: []byte{9}, SetAt: fromMillis(9),
		Grant: &domain.GrantInfo{Issuer: "https://auth.example", ExpiresAt: fromMillis(3_600_009), RefreshAt: fromMillis(3_300_009)},
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		got, err := tx.ServerCredentials(ctx)
		if err != nil {
			return err
		}
		slices.SortFunc(got, func(x, y domain.SealedCredential) int { return strings.Compare(string(x.Token), string(y.Token)) })
		if diff := cmp.Diff(want, got, cmpopts.EquateEmpty()); diff != "" {
			t.Errorf("the bearer rows after 0018 (-want +got):\n%s", diff)
		}
		return tx.PutServerCredential(ctx, grant)
	})
	if err != nil {
		t.Fatalf("an oauth credential after the upgrade: %v", err)
	}
	var indexes int
	if err := store.reader.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_schema WHERE type = 'index' AND name = 'server_credentials_by_refresh'`).Scan(&indexes); err != nil {
		t.Fatal(err)
	}
	if indexes != 1 {
		t.Error("server_credentials_by_refresh is missing after the upgrade")
	}
}

// TestMigrateToLinks: a database created by 0018 keeps every token, code,
// server credential and audit row through 0020, byte for byte, and then
// takes link tokens, link codes, the link actor and Idempotency-Keys
// (ADR-0035 §11).
func TestMigrateToLinks(t *testing.T) {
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
	if err := migrate(ctx, db, all[:18]); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('mailer', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('mailer', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at, last_used_at) VALUES ('tok_1', 'sha256:01', 'app', 'mailer', 'actions:serve', 'kpl_live_0000', 0, 5)`,
		`INSERT INTO tokens (id, hash, kind, scopes, prefix, created_at, revoked_at) VALUES ('tok_2', 'sha256:02', 'operator', '', 'kpl_op_0000', 0, 9)`,
		`INSERT INTO pairing_codes (id, hash, scopes, created_at, expires_at, used_at, token) VALUES ('pc_1', 'sha256:c1', 'actions:serve', 0, 1, 0, 'tok_1')`,
		`INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at) VALUES ('tok_1', 'bearer', 'https://mailer.example', '0123456789abcdef', x'010203', 7)`,
		`INSERT INTO audit_log (seq, id, at, actor, token, app, apps, action, detail, prev, hash) VALUES
		   (1, 'aud_1', 0, 'operator', 'tok_2', NULL, '', 'token.code_created', '{"code":"pc_1"}', 'p1', 'h1'),
		   (2, 'aud_2', 1, 'app', 'tok_1', 'mailer', 'mailer', 'app.paired', '{}', 'h1', 'h2'),
		   (3, 'aud_3', 2, 'hub', NULL, NULL, '', 'token.operator_created', '{}', 'h2', 'h3')`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	dump := func(db interface {
		QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	},
	) []string {
		t.Helper()
		var out []string
		for _, q := range []string{
			`SELECT id || '|' || hash || '|' || kind || '|' || coalesce(app, '') || '|' || scopes || '|' || prefix || '|' ||
			   created_at || '|' || coalesce(last_used_at, '') || '|' || coalesce(revoked_at, '') FROM tokens ORDER BY id`,
			`SELECT id || '|' || scopes || '|' || used_at || '|' || token FROM pairing_codes ORDER BY id`,
			`SELECT token || '|' || origin || '|' || hex(sealed) FROM server_credentials ORDER BY token`,
			`SELECT seq || '|' || id || '|' || at || '|' || actor || '|' || coalesce(token, '') || '|' || coalesce(app, '') || '|' ||
			   apps || '|' || action || '|' || detail || '|' || prev || '|' || hash FROM audit_log ORDER BY seq`,
		} {
			rows, err := db.QueryContext(ctx, q)
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				var s string
				if err := rows.Scan(&s); err != nil {
					t.Fatal(err)
				}
				out = append(out, s)
			}
			if err := rows.Close(); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	before := dump(db)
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
	if diff := cmp.Diff(before, dump(store.reader)); diff != "" {
		t.Errorf("rows after 0020 (-before +after):\n%s", diff)
	}
	rows, err := store.reader.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	if rows.Next() {
		t.Error("foreign_key_check reports a violation after 0020")
	}
	if err := rows.Close(); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"pairing_codes", "server_credentials"} {
		var schema string
		if err := store.reader.QueryRowContext(ctx, `SELECT sql FROM sqlite_schema WHERE name = ?`, table).Scan(&schema); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(schema, `REFERENCES "tokens"`) && !strings.Contains(schema, "REFERENCES tokens") {
			t.Errorf("%s after 0020 = %s, want its token to reference tokens", table, schema)
		}
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		if err := tx.PutToken(ctx, domain.Token{
			ID: "tok_3", Kind: domain.TokenLink, Hash: "sha256:03", Link: "ada", Prefix: "kpl_hub_0000", CreatedAt: time.UnixMilli(3),
		}); err != nil {
			return err
		}
		if err := tx.PutPairingCode(ctx, domain.PairingCode{
			ID: "pc_2", Hash: "sha256:c2", Link: "ada", CreatedAt: time.UnixMilli(3), ExpiresAt: time.UnixMilli(4),
			UsedAt: time.UnixMilli(3), Token: "tok_3",
		}); err != nil {
			return err
		}
		return tx.AddAuditEntry(ctx, domain.AuditEntry{
			Seq: 4, ID: "aud_4", At: time.UnixMilli(3), Actor: domain.AuditByLink, Token: "tok_3", Apps: []domain.AppID{},
			Action: domain.AuditLinkCreated, Detail: []byte(`{}`), Prev: "h3", Hash: "h4",
		})
	})
	if err != nil {
		t.Fatalf("a link after 0020: %v", err)
	}
}

// TestMigrateMembers: 0021 rebuilds tokens, audit_log and replays. Every
// token but the sessions is kept, the audit chain still verifies, and the
// rows that name a rebuilt table (pairing codes, server credentials and
// deliveries) still do.
func TestMigrateMembers(t *testing.T) {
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
	if err := migrate(ctx, db, all[:20]); err != nil {
		t.Fatal(err)
	}

	// An audit chain of two entries, sealed as the hub does.
	operator := domain.Token{ID: "tok_1", Kind: domain.TokenOperator, Prefix: "kpl_op_0000", CreatedAt: fromMillis(5)}
	first, err := domain.NewOperatorCreatedAuditEntry("aud_01M95Z1ZZK6PZ34B899YEHAJMA", operator, domain.OperatorTokenFirstStart, 0)
	if err != nil {
		t.Fatal(err)
	}
	first, err = domain.SealAuditEntry(domain.EmptyAuditHead, first)
	if err != nil {
		t.Fatal(err)
	}
	second, err := domain.NewOperatorCreatedAuditEntry("aud_01M95Z1ZZK6PZ34B899YEHAJMB", operator, domain.OperatorTokenReset, 1)
	if err != nil {
		t.Fatal(err)
	}
	second, err = domain.SealAuditEntry(domain.AuditHead{Seq: first.Seq, Hash: first.Hash}, second)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('shop', '1.0.0', 'sha256:00', '{}', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO tokens (id, hash, kind, app, scopes, prefix, created_at, expires_at) VALUES
		   ('tok_1', 'sha256:01', 'operator', NULL, '', 'kpl_op_0000', 5, NULL),
		   ('tok_2', 'sha256:02', 'session', NULL, '', 'kpl_sess_0000', 6, 99),
		   ('tok_3', 'sha256:03', 'app', 'shop', 'actions:serve', 'kpl_live_0000', 7, NULL)`,
		`INSERT INTO pairing_codes (id, hash, scopes, created_at, expires_at, used_at, token) VALUES ('pc_1', 'sha256:c1', 'actions:serve', 0, 1, 0, 'tok_3')`,
		`INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at) VALUES ('tok_3', 'bearer', 'https://mailer.example', '0123456789abcdef', x'00', 5)`,
		`INSERT INTO rule_sets VALUES (1, 0, 'tok_1', '')`,
		`INSERT INTO rules (revision, id, source, digest, document) VALUES (1, 'a', 'rules/a.yaml', 'sha256:0a', '{"rule":"a","call":"shop.x"}')`,
		`INSERT INTO events (id, app, event, version, received_at, payload, rule_set) VALUES ('evt_1', 'shop', 'e', '1.0.0', 1000, '{}', 1)`,
		`INSERT INTO replays (id, at, actor, token, against, selection, count) VALUES ('rpl_1', 8, 'operator', 'tok_1', 'original', '{}', 1)`,
		`INSERT INTO deliveries (event, rule, rule_set, call, app, params, state, attempts, due_at, replay, base)
		 VALUES ('evt_1', 'a', 1, 'call_1', 'shop', '{}', 'pending', 1, 1000, 'rpl_1', 1)`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	for _, e := range []domain.AuditEntry{first, second} {
		if _, err := db.ExecContext(ctx,
			`INSERT INTO audit_log (seq, id, at, actor, token, app, apps, action, detail, prev, hash) VALUES (?, ?, ?, ?, ?, NULL, '', ?, ?, ?, ?)`,
			e.Seq, string(e.ID), e.At.UnixMilli(), string(e.Actor), nullString(string(e.Token)), string(e.Action), string(e.Detail), e.Prev, e.Hash); err != nil {
			t.Fatal(err)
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

	err = store.Update(ctx, func(tx core.Tx) error {
		tokens, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		var ids []string
		for _, tok := range tokens {
			ids = append(ids, string(tok.ID))
		}
		slices.Sort(ids)
		if want := []string{"tok_1", "tok_3"}; !slices.Equal(ids, want) {
			t.Errorf("tokens after the upgrade = %v, want %v: the session goes, the rest stays", ids, want)
		}

		entries, err := tx.AuditEntriesAfter(ctx, 0, 10)
		if err != nil {
			return err
		}
		var verifier domain.ChainVerifier
		for _, e := range entries {
			verifier.Add(e)
		}
		if result := verifier.Result(); !result.Intact || result.Entries != 2 {
			t.Errorf("the audit chain after the upgrade = %+v, want 2 entries that verify", result)
		}

		// The new kinds are accepted.
		now := fromMillis(100)
		if err := tx.PutMember(ctx, domain.Member{ID: "mem_1", Email: "mira@acme.io", Name: "Mira", Role: domain.RoleEditor, JoinedAt: now}); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, domain.Token{
			ID: "tok_0000000000000004", Kind: domain.TokenMember, Hash: "sha256:04", Prefix: "kpl_mem_0000", CreatedAt: now, Member: "mem_1",
		}); err != nil {
			return err
		}
		if err := tx.PutToken(ctx, domain.Token{
			ID: "tok_5", Kind: domain.TokenSession, Hash: "sha256:05", Prefix: "kpl_sess_0000", CreatedAt: now, ExpiresAt: now.Add(time.Hour), Parent: "tok_0000000000000004",
		}); err != nil {
			return err
		}
		member, err := domain.NewMemberJoinedAuditEntry("aud_01M95Z1ZZK6PZ34B899YEHAJMC", now, domain.Token{ID: "tok_0000000000000004"}, domain.Member{ID: "mem_1", Email: "mira@acme.io", Name: "Mira", Role: domain.RoleEditor}, "inv_1")
		if err != nil {
			return err
		}
		member, err = domain.SealAuditEntry(domain.AuditHead{Seq: second.Seq, Hash: second.Hash}, member)
		if err != nil {
			return err
		}
		return tx.AddAuditEntry(ctx, member)
	})
	if err != nil {
		t.Fatalf("members after the upgrade: %v", err)
	}

	var replayActors, violations int
	if err := store.reader.QueryRowContext(ctx, `SELECT count(*) FROM deliveries WHERE replay = 'rpl_1'`).Scan(&replayActors); err != nil {
		t.Fatal(err)
	}
	if replayActors != 1 {
		t.Errorf("deliveries naming the rebuilt replays table = %d, want 1", replayActors)
	}
	rows, err := store.reader.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		violations++
	}
	if violations != 0 {
		t.Errorf("foreign_key_check reports %d violations after the upgrade", violations)
	}
}
