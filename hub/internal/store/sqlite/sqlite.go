// Package sqlite implements core.Store on SQLite through modernc.org/sqlite,
// which needs no cgo (ADR-0005 §5).
//
// One file holds the database, in WAL mode. Writes go through a single
// connection whose transactions start with BEGIN IMMEDIATE, so they are
// serialised and never fail part-way with SQLITE_BUSY. Reads use a pool of
// query_only connections, each transaction seeing one snapshot.
package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"runtime"
	"strings"

	_ "modernc.org/sqlite" // registers the "sqlite" database/sql driver

	"github.com/koopla-dev/koopla/hub/internal/core"
)

const driverName = "sqlite"

// Store is a core.Store on one SQLite file. It is safe for concurrent use.
type Store struct {
	writer *sql.DB
	reader *sql.DB
}

var _ core.Store = (*Store)(nil)

// Open opens the database at path, creating it when it is missing, and
// applies the migrations it has not had yet. It fails with a
// *SchemaTooNewError when a newer hub has migrated the database.
func Open(ctx context.Context, path string) (*Store, error) {
	if path == "" || strings.ContainsRune(path, '?') {
		return nil, fmt.Errorf("sqlite: database path %q: it must be non-empty and contain no '?'", path)
	}
	migrations, err := loadMigrations(migrationFiles)
	if err != nil {
		return nil, fmt.Errorf("sqlite: %w", err) // a bug in this package, caught by its tests
	}

	writer, err := openPool(ctx, path, url.Values{"_txlock": {"immediate"}})
	if err != nil {
		return nil, err
	}
	writer.SetMaxOpenConns(1)
	if err := migrate(ctx, writer, migrations); err != nil {
		return nil, errors.Join(fmt.Errorf("sqlite: open %s: %w", path, err), writer.Close())
	}

	reader, err := openPool(ctx, path, url.Values{"_query_only": {"1"}})
	if err != nil {
		return nil, errors.Join(err, writer.Close())
	}
	reader.SetMaxOpenConns(max(4, runtime.NumCPU()))
	return &Store{writer: writer, reader: reader}, nil
}

func openPool(ctx context.Context, path string, params url.Values) (*sql.DB, error) {
	params.Set("_journal_mode", "WAL")
	params.Set("_foreign_keys", "1")
	params.Set("_busy_timeout", "5000")
	db, err := sql.Open(driverName, path+"?"+params.Encode())
	if err != nil {
		return nil, fmt.Errorf("sqlite: open %s: %w", path, err)
	}
	if err := db.PingContext(ctx); err != nil {
		return nil, errors.Join(fmt.Errorf("sqlite: open %s: %w", path, err), db.Close())
	}
	return db, nil
}

// View runs fn in a read-only transaction.
func (s *Store) View(ctx context.Context, fn func(core.ReadTx) error) error {
	tx, err := s.reader.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("sqlite: begin read: %w", err)
	}
	// A read transaction has nothing to commit; rolling back ends it.
	defer func() { _ = tx.Rollback() }()
	return fn(readTx{tx})
}

// Update runs fn in a write transaction, committing if fn returns nil.
// Writes are serialised by the single writer connection and BEGIN IMMEDIATE,
// so fn is never retried.
func (s *Store) Update(ctx context.Context, fn func(core.Tx) error) (err error) {
	tx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("sqlite: begin write: %w", err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback() // the error that caused the rollback matters more
		}
	}()
	if err := fn(writeTx{readTx{tx}}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("sqlite: commit: %w", err)
	}
	return nil
}

// Close closes both connection pools.
func (s *Store) Close() error {
	return errors.Join(s.reader.Close(), s.writer.Close())
}
