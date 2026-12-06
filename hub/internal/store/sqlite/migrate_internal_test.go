package sqlite

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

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
