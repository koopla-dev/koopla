package sqlite_test

import (
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// credentialStore is a store with mailer's two serving tokens.
func credentialStore(t *testing.T) *sqlite.Store {
	t.Helper()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "mailer", "1.0.0", t0))
	for _, id := range []domain.TokenID{"tok_0000000000000001", "tok_0000000000000002"} {
		putTokens(t, store, domain.Token{
			ID: id, Kind: domain.TokenApp, Hash: "sha256:" + string(id), App: "mailer",
			Scopes: []domain.Scope{domain.ScopeActionsServe}, Prefix: "kpl_live_0000", CreatedAt: t0,
		})
	}
	return store
}

func sealed(token domain.TokenID, origin string, at time.Time) domain.SealedCredential {
	return domain.SealedCredential{
		CredentialLabel: domain.CredentialLabel{Token: token, Kind: domain.CredentialBearer, Origin: origin},
		KeyID:           "0123456789abcdef",
		Sealed:          []byte{0, 1, 2, 0xff, 0},
		SetAt:           at.UTC().Truncate(time.Millisecond),
	}
}

func TestServerCredentialRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	first := sealed("tok_0000000000000001", "https://mailer.example", t0)
	second := sealed("tok_0000000000000002", "http://127.0.0.1:7410", t0.Add(time.Minute))
	replaced := first
	replaced.Origin, replaced.KeyID, replaced.Sealed, replaced.SetAt = "https://mailer.acme.internal", "fedcba9876543210", []byte{9}, t0.Add(time.Hour)

	err := store.Update(ctx, func(tx core.Tx) error {
		for _, c := range []domain.SealedCredential{first, second, replaced} {
			if err := tx.PutServerCredential(ctx, c); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.ServerCredential(ctx, first.Token)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(replaced, got); diff != "" {
			t.Errorf("ServerCredential after a replace (-want +got):\n%s", diff)
		}
		all, err := tx.ServerCredentials(ctx)
		if err != nil {
			return err
		}
		slices.SortFunc(all, func(x, y domain.SealedCredential) int { return strings.Compare(string(x.Token), string(y.Token)) })
		if diff := cmp.Diff([]domain.SealedCredential{replaced, second}, all); diff != "" {
			t.Errorf("ServerCredentials (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDeleteServerCredential(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	c := sealed("tok_0000000000000001", "https://mailer.example", t0)
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.DeleteServerCredential(ctx, c.Token); err != nil {
			t.Errorf("deleting a credential that isn't there: %v", err)
		}
		if err := tx.PutServerCredential(ctx, c); err != nil {
			return err
		}
		return tx.DeleteServerCredential(ctx, c.Token)
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.ServerCredential(ctx, c.Token)
		var notFound *domain.CredentialNotFoundError
		if !errors.As(err, &notFound) || notFound.Token != c.Token {
			t.Errorf("ServerCredential after the delete = %v, want a *CredentialNotFoundError", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestServerCredentialChecks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	header := sealed("tok_0000000000000001", "https://mailer.example", t0)
	header.Kind = "header"
	for name, c := range map[string]domain.SealedCredential{
		"a kind the table doesn't take": header,
		"a token the hub doesn't have":  sealed("tok_ffffffffffffffff", "https://mailer.example", t0),
	} {
		err := store.Update(ctx, func(tx core.Tx) error { return tx.PutServerCredential(ctx, c) })
		if err == nil {
			t.Errorf("%s: stored", name)
		}
	}
}
