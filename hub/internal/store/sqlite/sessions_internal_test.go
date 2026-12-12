package sqlite

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestMigrateFillsAppKinds: 0016 sets each app's kind from its current
// manifest, and leaves every app without a session (ADR-0031 §4).
func TestMigrateFillsAppKinds(t *testing.T) {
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
	if err := migrate(ctx, db, all[:15]); err != nil {
		t.Fatal(err)
	}
	manifest := func(app, version, transport string) string {
		return `INSERT INTO manifests (app, version, digest, document, published_at) VALUES ('` + app + `', '` + version +
			`', 'sha256:` + app + version + `', '{"transport":` + transport + `}', 0)`
	}
	for _, stmt := range []string{
		manifest("shop", "1.0.0", `{"kind":"http","url":"https://shop.example/koopla"}`),
		manifest("notifier", "1.0.0", `{"kind":"http","url":"https://notifier.example/koopla"}`),
		manifest("notifier", "2.0.0", `{"kind":"websocket"}`),
		manifest("mailer", "1.0.0", `{"kind":"mcp","url":"https://mailer.example/mcp"}`),
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('shop', '1.0.0', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('notifier', '2.0.0', 0)`,
		`INSERT INTO apps (app, current_version, last_seen_at) VALUES ('mailer', '1.0.0', 0)`,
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
	got := map[domain.AppID]domain.TransportKind{}
	err = store.View(ctx, func(tx core.ReadTx) error {
		apps, err := tx.Apps(ctx)
		for _, a := range apps {
			got[a.ID] = a.Kind
			if !a.ConnectedAt.IsZero() {
				t.Errorf("%s: ConnectedAt after 0016 = %s, want zero", a.ID, a.ConnectedAt)
			}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	want := map[domain.AppID]domain.TransportKind{
		"shop": domain.TransportHTTP, "notifier": domain.TransportWebSocket, "mailer": domain.TransportMCP,
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("kinds after 0016 (-want +got):\n%s", diff)
	}
}
