package sqlite_test

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

func TestRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	v1 := record(t, "invoicer", "1.0.0", t0)
	v2 := record(t, "invoicer", "1.1.0+build.7", t0.Add(time.Minute))
	other := record(t, "crm", "0.1.0", t0)
	app := domain.App{
		ID: "invoicer", Current: v2.Version, LastSeen: t0.Add(2 * time.Minute), UnreachedAt: t0.Add(3 * time.Minute),
		Kind: domain.TransportWebSocket, ConnectedAt: t0.Add(time.Minute),
	}
	// FirstSeen is read, never written: the earliest publish.
	wantApp := app
	wantApp.FirstSeen = t0

	err := store.Update(ctx, func(tx core.Tx) error {
		for _, m := range []domain.ManifestRecord{v1, v2, other} {
			if err := tx.AddManifest(ctx, m); err != nil {
				return err
			}
		}
		if err := tx.PutApp(ctx, domain.App{ID: "crm", Current: other.Version, LastSeen: t0}); err != nil {
			return err
		}
		if err := tx.PutApp(ctx, domain.App{ID: "invoicer", Current: v1.Version, LastSeen: t0}); err != nil {
			return err
		}
		return tx.PutApp(ctx, app) // replaces
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		gotApp, err := tx.App(ctx, "invoicer")
		if err != nil {
			return err
		}
		if diff := cmp.Diff(wantApp, gotApp, versionText); diff != "" {
			t.Errorf("App mismatch (-want +got):\n%s", diff)
		}

		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		var ids []domain.AppID
		for _, a := range apps {
			ids = append(ids, a.ID)
		}
		if diff := cmp.Diff([]domain.AppID{"crm", "invoicer"}, ids); diff != "" {
			t.Errorf("Apps ids mismatch (-want +got):\n%s", diff)
		}

		got, err := tx.Manifest(ctx, "invoicer", "1.1.0+build.7")
		if err != nil {
			return err
		}
		if diff := cmp.Diff(v2, got, versionText); diff != "" {
			t.Errorf("Manifest mismatch (-want +got):\n%s", diff)
		}

		all, err := tx.Manifests(ctx, "invoicer")
		if err != nil {
			return err
		}
		if len(all) != 2 {
			t.Errorf("Manifests returned %d records, want 2", len(all))
		}
		return nil
	})
	if err != nil {
		t.Fatalf("View: %v", err)
	}
}

// TestFirstSeenIsTheEarliestPublish checks that an app's FirstSeen is the
// smallest published_at of its manifests, whichever was stored first or is
// current (ADR-0012 §3).
func TestFirstSeenIsTheEarliestPublish(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	earliest := t0.Add(-24 * time.Hour)
	put(t, store, record(t, "invoicer", "2.0.0", t0))
	put(t, store, record(t, "invoicer", "1.0.0", earliest))
	put(t, store, record(t, "invoicer", "3.0.0", t0.Add(time.Hour)))
	put(t, store, record(t, "crm", "0.1.0", t0.Add(time.Minute)))

	err := store.View(ctx, func(tx core.ReadTx) error {
		app, err := tx.App(ctx, "invoicer")
		if err != nil {
			return err
		}
		if !app.FirstSeen.Equal(earliest) {
			t.Errorf("App(invoicer).FirstSeen = %s, want %s", app.FirstSeen, earliest)
		}
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		got := map[domain.AppID]time.Time{}
		for _, a := range apps {
			got[a.ID] = a.FirstSeen
		}
		want := map[domain.AppID]time.Time{"crm": t0.Add(time.Minute), "invoicer": earliest}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("Apps' FirstSeen (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestNotFound(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "invoicer", "1.0.0", t0))

	err := store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.App(ctx, "nope")
		wantNotFound(t, err, domain.NotFoundError{App: "nope"})

		_, err = tx.Manifest(ctx, "invoicer", "9.9.9")
		wantNotFound(t, err, domain.NotFoundError{App: "invoicer", Version: "9.9.9"})

		all, err := tx.Manifests(ctx, "nope")
		if err != nil || len(all) != 0 {
			t.Errorf("Manifests(unknown app) = %v, %v; want none and no error", all, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestUpdateRollsBack(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	errStop := errors.New("stop")
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.AddManifest(ctx, record(t, "invoicer", "1.0.0", t0)); err != nil {
			return err
		}
		return errStop
	})
	if !errors.Is(err, errStop) {
		t.Fatalf("Update error = %v, want the error fn returned", err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.Manifest(ctx, "invoicer", "1.0.0")
		wantNotFound(t, err, domain.NotFoundError{App: "invoicer", Version: "1.0.0"})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestAddManifestTwice(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "invoicer", "1.0.0", t0))

	err := store.Update(ctx, func(tx core.Tx) error {
		return tx.AddManifest(ctx, record(t, "invoicer", "1.0.0", t0))
	})
	if err == nil {
		t.Error("AddManifest of a stored (app, version) succeeded, want an error")
	}
}

func TestReopen(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")

	first, err := sqlite.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	put(t, first, record(t, "invoicer", "1.0.0", t0))
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}

	second := open(t, path)
	err = second.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.App(ctx, "invoicer")
		return err
	})
	if err != nil {
		t.Errorf("after reopening: %v", err)
	}
}

func TestSchemaTooNew(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")

	store, err := sqlite.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	// A newer binary wrote this database.
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "PRAGMA user_version = 999"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	_, err = sqlite.Open(ctx, path)
	var tooNew *sqlite.SchemaTooNewError
	if !errors.As(err, &tooNew) {
		t.Fatalf("Open error = %v, want *sqlite.SchemaTooNewError", err)
	}
	if tooNew.Version != 999 || tooNew.Latest < 1 || tooNew.Latest >= 999 {
		t.Errorf("SchemaTooNewError = %+v, want Version 999 and this binary's latest migration", tooNew)
	}
}

func TestOpenRefusesNonDatabase(t *testing.T) {
	t.Parallel()

	_, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "missing-dir", "hub.db"))
	if err == nil {
		t.Error("Open in a directory that does not exist succeeded, want an error")
	}
}

// versionText compares versions by their exact text.
var versionText = cmp.Comparer(func(a, b domain.Version) bool { return a.String() == b.String() })

func open(t *testing.T, path string) *sqlite.Store {
	t.Helper()
	store, err := sqlite.Open(t.Context(), path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("Close: %v", err)
		}
	})
	return store
}

// put stores a manifest and makes it its app's current version.
func put(t *testing.T, store *sqlite.Store, m domain.ManifestRecord) {
	t.Helper()
	ctx := t.Context()
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.AddManifest(ctx, m); err != nil {
			return err
		}
		return tx.PutApp(ctx, domain.App{ID: m.App, Current: m.Version, LastSeen: m.PublishedAt})
	})
	if err != nil {
		t.Fatalf("put: %v", err)
	}
}

func record(t *testing.T, app, version string, at time.Time) domain.ManifestRecord {
	t.Helper()
	m, err := domain.ParseManifest([]byte(`{"koopla":"0.1","app":"` + app + `","version":"` + version +
		`","transport":{"kind":"http","url":"https://` + app + `.example/koopla"},` +
		`"events":{"thing.happened":{"payload":{"type":"object"}}}}`))
	if err != nil {
		t.Fatalf("ParseManifest: %v", err)
	}
	return domain.ManifestRecord{Manifest: m, PublishedAt: at}
}

func wantNotFound(t *testing.T, err error, want domain.NotFoundError) {
	t.Helper()
	var notFound *domain.NotFoundError
	if !errors.As(err, &notFound) {
		t.Errorf("error = %v, want *domain.NotFoundError", err)
		return
	}
	if *notFound != want {
		t.Errorf("NotFoundError = %+v, want %+v", *notFound, want)
	}
}
