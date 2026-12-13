package sqlite_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestLinkTokensAndCodes: a link token and a link code round-trip, a
// linked app's tokens are its link's, and LinkExists knows a link by its
// tokens or its codes (ADR-0035 §11).
func TestLinkTokensAndCodes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "ada-notes", "1.0.0", t0))
	put(t, store, record(t, "notes", "1.0.0", t0))

	link := domain.Token{
		ID: "tok_0000000000000011", Kind: domain.TokenLink, Hash: "sha256:11", Link: "ada",
		Prefix: "kpl_hub_3f9a", CreatedAt: t0,
	}
	older := link
	older.ID, older.Hash, older.RevokedAt = "tok_0000000000000010", "sha256:10", t0
	app := domain.Token{
		ID: "tok_0000000000000012", Kind: domain.TokenApp, Hash: "sha256:12", App: "notes",
		Scopes: domain.DefaultScopes(), Prefix: "kpl_live_0000", CreatedAt: t0,
	}
	putTokens(t, store, link, older, app)
	code := domain.PairingCode{
		ID: "pc_0000000000000001", Hash: "sha256:c1", Link: "bo",
		CreatedAt: t0, ExpiresAt: t0.Add(domain.PairingCodeLifetime),
	}
	putCodes(t, store, code)

	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.Token(ctx, link.ID)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(link, got); diff != "" {
			t.Errorf("Token (-want +got):\n%s", diff)
		}
		tokens, err := tx.LinkTokens(ctx, "ada")
		if err != nil {
			return err
		}
		if diff := cmp.Diff([]domain.Token{older, link}, tokens, sortTokens); diff != "" {
			t.Errorf("LinkTokens(ada) (-want +got):\n%s", diff)
		}
		tokens, err = tx.AppTokens(ctx, "ada-notes")
		if err != nil {
			return err
		}
		if diff := cmp.Diff([]domain.Token{older, link}, tokens, sortTokens); diff != "" {
			t.Errorf("AppTokens(ada-notes) (-want +got):\n%s", diff)
		}
		tokens, err = tx.AppTokens(ctx, "notes")
		if err != nil {
			return err
		}
		if diff := cmp.Diff([]domain.Token{app}, tokens, sortTokens); diff != "" {
			t.Errorf("AppTokens(notes) (-want +got):\n%s", diff)
		}
		for name, want := range map[domain.LinkName]bool{"ada": true, "bo": true, "cy": false} {
			got, err := tx.LinkExists(ctx, name)
			if err != nil {
				return err
			}
			if got != want {
				t.Errorf("LinkExists(%s) = %t, want %t", name, got, want)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	viewCode(t, store, code)
}

// TestLinkConstraints: a link token names its link and no app, and a link
// code grants no scopes.
func TestLinkConstraints(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "shop", "1.0.0", t0))

	for name, tok := range map[string]domain.Token{
		"a link token without its link": {ID: "tok_1", Kind: domain.TokenLink, Hash: "sha256:1", Prefix: "kpl_hub_0000", CreatedAt: t0},
		"a link token with an app":      {ID: "tok_2", Kind: domain.TokenLink, Hash: "sha256:2", Link: "ada", App: "shop", Prefix: "kpl_hub_0000", CreatedAt: t0},
		"an app token with a link":      {ID: "tok_3", Kind: domain.TokenApp, Hash: "sha256:3", Link: "ada", App: "shop", Prefix: "kpl_live_0000", CreatedAt: t0},
	} {
		err := store.Update(ctx, func(tx core.Tx) error { return tx.PutToken(ctx, tok) })
		if err == nil {
			t.Errorf("%s was stored", name)
		}
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		return tx.PutPairingCode(ctx, domain.PairingCode{
			ID: "pc_1", Hash: "sha256:c1", Link: "ada", Scopes: domain.DefaultScopes(), CreatedAt: t0, ExpiresAt: t0,
		})
	})
	if err == nil {
		t.Error("a link code with scopes was stored")
	}
}

// TestIdempotencyKey: an event's key round-trips and finds it; another
// event of the same app with the same key is refused, and one of another
// app isn't (ADR-0035 §6).
func TestIdempotencyKey(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	shop := record(t, "shop", "1.0.0", t0)
	put(t, store, shop)
	put(t, store, record(t, "crm", "1.0.0", t0))

	first := domain.EventRecord{
		ID: "evt_01M95W1M3YKGZ538QGFD6HHSN1", App: "shop", Event: "thing.happened", Version: shop.Version,
		ReceivedAt: t0, Payload: []byte(`{}`), IdempotencyKey: "evt_01M95W1M3YKGZ538QGFD6HHAAA",
	}
	err := store.Update(ctx, func(tx core.Tx) error { return tx.AddEvent(ctx, first, nil) })
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.EventByIdempotencyKey(ctx, "shop", first.IdempotencyKey)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(first, got, versionText); diff != "" {
			t.Errorf("EventByIdempotencyKey (-want +got):\n%s", diff)
		}
		_, err = tx.EventByIdempotencyKey(ctx, "crm", first.IdempotencyKey)
		var notFound *domain.EventNotFoundError
		if !errors.As(err, &notFound) {
			t.Errorf("EventByIdempotencyKey(crm) = %v, want an *EventNotFoundError", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	again := first
	again.ID = "evt_01M95W1M3YKGZ538QGFD6HHSN2"
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddEvent(ctx, again, nil) }); err == nil {
		t.Error("a second event of shop with the same key was stored")
	}
	other := again
	other.App, other.ReceivedAt = "crm", t0.Add(time.Second)
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddEvent(ctx, other, nil) }); err != nil {
		t.Errorf("crm's event with shop's key: %v", err)
	}
}
