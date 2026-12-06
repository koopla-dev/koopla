package sqlite

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"regexp"
	"strconv"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// migration is one schema change. Its number is the user_version the
// database has once it is applied.
type migration struct {
	number int
	name   string
	sql    string
}

var migrationName = regexp.MustCompile(`^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$`)

// loadMigrations reads migrations/NNNN_snake_name.sql from fsys. They must be
// numbered from 0001 with no gaps.
func loadMigrations(fsys fs.FS) ([]migration, error) {
	entries, err := fs.ReadDir(fsys, "migrations")
	if err != nil {
		return nil, fmt.Errorf("read migrations: %w", err)
	}
	out := make([]migration, 0, len(entries)) // ReadDir sorts by name
	for i, e := range entries {
		match := migrationName.FindStringSubmatch(e.Name())
		if e.IsDir() || match == nil {
			return nil, fmt.Errorf("migrations/%s: name it NNNN_snake_name.sql", e.Name())
		}
		number, _ := strconv.Atoi(match[1]) // four digits
		if number != i+1 {
			return nil, fmt.Errorf("migrations/%s: want number %04d, migrations are numbered from 0001 with no gaps", e.Name(), i+1)
		}
		body, err := fs.ReadFile(fsys, "migrations/"+e.Name())
		if err != nil {
			return nil, fmt.Errorf("read migrations/%s: %w", e.Name(), err)
		}
		out = append(out, migration{number: number, name: e.Name(), sql: string(body)})
	}
	return out, nil
}

// SchemaTooNewError reports a database that a newer hub has migrated. An
// older hub never writes to it.
type SchemaTooNewError struct {
	// Version is the database's schema version.
	Version int
	// Latest is the newest schema version this hub knows.
	Latest int
}

func (e *SchemaTooNewError) Error() string {
	return fmt.Sprintf("the database has schema version %d, but this hub knows only up to %d: run a newer koopla-hub", e.Version, e.Latest)
}

// migrate applies every migration the database has not had yet, each in its
// own write transaction together with the new user_version.
func migrate(ctx context.Context, db *sql.DB, migrations []migration) error {
	var current int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&current); err != nil {
		return fmt.Errorf("read the schema version: %w", err)
	}
	latest := len(migrations)
	if current > latest {
		return &SchemaTooNewError{Version: current, Latest: latest}
	}
	for _, m := range migrations[current:] {
		if err := apply(ctx, db, m); err != nil {
			return err
		}
	}
	return nil
}

func apply(ctx context.Context, db *sql.DB, m migration) (err error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("migration %s: %w", m.name, err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback() // the error that caused the rollback matters more
		}
	}()
	if _, err := tx.ExecContext(ctx, m.sql); err != nil {
		return fmt.Errorf("migration %s: %w", m.name, err)
	}
	// PRAGMA takes no parameters; number is an int from the file name.
	if _, err := tx.ExecContext(ctx, "PRAGMA user_version = "+strconv.Itoa(m.number)); err != nil {
		return fmt.Errorf("migration %s: set the schema version: %w", m.name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("migration %s: %w", m.name, err)
	}
	return nil
}
