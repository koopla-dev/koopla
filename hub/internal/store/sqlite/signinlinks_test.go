package sqlite_test

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

func TestSignInLinkRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	link := domain.SignInLink{Hash: "sha256:link", CreatedAt: t0, ExpiresAt: t0.Add(domain.SignInLinkLifetime)}
	read := func(want domain.SignInLink) {
		t.Helper()
		err := store.View(ctx, func(tx core.ReadTx) error {
			got, err := tx.SignInLinkByHash(ctx, want.Hash)
			if err != nil {
				return err
			}
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("SignInLinkByHash mismatch (-want +got):\n%s", diff)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	putLinks(t, store, link)
	read(link)

	// Using it replaces the row with the same hash.
	link.UsedAt = t0.Add(time.Second)
	putLinks(t, store, link)
	read(link)

	err := store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.SignInLinkByHash(ctx, "sha256:nope")
		wantErr(t, "SignInLinkByHash", err, &domain.SignInLinkNotFoundError{})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDeleteSignInLinks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	expired := domain.SignInLink{Hash: "sha256:old", CreatedAt: t0, ExpiresAt: t0.Add(time.Minute)}
	usedExpired := domain.SignInLink{Hash: "sha256:used", CreatedAt: t0, ExpiresAt: t0.Add(time.Minute), UsedAt: t0}
	atCutoff := domain.SignInLink{Hash: "sha256:edge", CreatedAt: t0, ExpiresAt: t0.Add(30 * time.Minute)}
	live := domain.SignInLink{Hash: "sha256:live", CreatedAt: t0, ExpiresAt: t0.Add(time.Hour)}
	putLinks(t, store, expired, usedExpired, atCutoff, live)

	cutoff := t0.Add(30 * time.Minute)
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.DeleteSignInLinks(ctx, cutoff) }); err != nil {
		t.Fatal(err)
	}

	err := store.View(ctx, func(tx core.ReadTx) error {
		for _, gone := range []domain.SignInLink{expired, usedExpired} {
			_, err := tx.SignInLinkByHash(ctx, gone.Hash)
			wantErr(t, "a link that expired before the cutoff", err, &domain.SignInLinkNotFoundError{})
		}
		for _, kept := range []domain.SignInLink{atCutoff, live} {
			if _, err := tx.SignInLinkByHash(ctx, kept.Hash); err != nil {
				t.Errorf("link %s: %v", kept.Hash, err)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func putLinks(t *testing.T, store *sqlite.Store, links ...domain.SignInLink) {
	t.Helper()
	ctx := t.Context()
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, l := range links {
			if err := tx.PutSignInLink(ctx, l); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("PutSignInLink: %v", err)
	}
}
