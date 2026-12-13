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

// grantRow is an oauth credential of token, refreshed next at refreshAt,
// zero for never.
func grantRow(token domain.TokenID, refreshAt time.Time) domain.SealedCredential {
	c := sealed(token, "https://mailer.example", t0)
	c.Kind = domain.CredentialOAuth
	c.Grant = &domain.GrantInfo{Issuer: "https://auth.example", ExpiresAt: t0.Add(time.Hour), RefreshAt: refreshAt}
	return c
}

func TestOAuthCredentialRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	grant := grantRow("tok_0000000000000001", t0.Add(55*time.Minute))
	failing := grant
	failing.Token = "tok_0000000000000002"
	failing.Grant = &domain.GrantInfo{
		Issuer:  "https://auth.example",
		Failure: &domain.RefreshFailure{At: t0.Add(time.Minute), Failure: domain.RefreshRefused, Error: "invalid_grant"},
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, c := range []domain.SealedCredential{grant, failing} {
			if err := tx.PutServerCredential(ctx, c); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	cleared := failing
	cleared.Grant = &domain.GrantInfo{Issuer: "https://auth.example", RefreshAt: t0.Add(time.Hour)}
	err = store.Update(ctx, func(tx core.Tx) error { return tx.PutServerCredential(ctx, cleared) })
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		for _, want := range []domain.SealedCredential{grant, cleared} {
			got, err := tx.ServerCredential(ctx, want.Token)
			if err != nil {
				return err
			}
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("ServerCredential(%s) (-want +got):\n%s", want.Token, diff)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.Update(ctx, func(tx core.Tx) error { return tx.PutServerCredential(ctx, failing) })
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.ServerCredential(ctx, failing.Token)
		if diff := cmp.Diff(failing, got); err == nil && diff != "" {
			t.Errorf("a refused refresh's row (-want +got):\n%s", diff)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestOAuthCredentialChecks: 0018's CHECKs, which the store's writes never
// break, refuse rows that do.
func TestOAuthCredentialChecks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	//nolint:gosec // G101: made-up rows, not credentials
	for name, stmt := range map[string]string{
		"oauth without an issuer": `INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at)
			VALUES ('tok_0000000000000001', 'oauth', 'https://mailer.example', 'k', x'00', 0)`,
		"bearer with an issuer": `INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at, issuer)
			VALUES ('tok_0000000000000001', 'bearer', 'https://mailer.example', 'k', x'00', 0, 'https://auth.example')`,
		"a failure without failed_at": `INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at, issuer, failure)
			VALUES ('tok_0000000000000001', 'oauth', 'https://mailer.example', 'k', x'00', 0, 'https://auth.example', 'refused')`,
		"failed_at without a failure": `INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at, issuer, failed_at)
			VALUES ('tok_0000000000000001', 'oauth', 'https://mailer.example', 'k', x'00', 0, 'https://auth.example', 5)`,
		"an unknown failure": `INSERT INTO server_credentials (token, kind, origin, key_id, sealed, set_at, issuer, failed_at, failure)
			VALUES ('tok_0000000000000001', 'oauth', 'https://mailer.example', 'k', x'00', 0, 'https://auth.example', 5, 'gone')`,
	} {
		if err := sqlite.ExecForTest(ctx, store, stmt); err == nil {
			t.Errorf("%s: stored", name)
		}
	}
}

func TestDueGrantsAndTheNextRefresh(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := credentialStore(t)
	for _, id := range []domain.TokenID{"tok_0000000000000003", "tok_0000000000000004"} {
		putTokens(t, store, domain.Token{
			ID: id, Kind: domain.TokenApp, Hash: "sha256:" + string(id), App: "mailer",
			Scopes: []domain.Scope{domain.ScopeActionsServe}, Prefix: "kpl_live_0000", CreatedAt: t0,
		})
	}
	var (
		bearer = sealed("tok_0000000000000001", "https://mailer.example", t0)
		early  = grantRow("tok_0000000000000002", t0.Add(time.Minute))
		late   = grantRow("tok_0000000000000003", t0.Add(time.Hour))
		never  = grantRow("tok_0000000000000004", time.Time{})
	)
	err := store.View(ctx, func(tx core.ReadTx) error {
		next, err := tx.NextGrantRefresh(ctx)
		if err != nil || !next.IsZero() {
			t.Errorf("NextGrantRefresh with no grant = %s, %v; want zero", next, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		for _, c := range []domain.SealedCredential{bearer, early, late, never} {
			if err := tx.PutServerCredential(ctx, c); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	tokens := func(cs []domain.SealedCredential) []domain.TokenID {
		out := []domain.TokenID{}
		for _, c := range cs {
			out = append(out, c.Token)
		}
		slices.Sort(out)
		return out
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		for by, want := range map[time.Time][]domain.TokenID{
			t0:                       {},
			t0.Add(time.Minute):      {early.Token},
			t0.Add(59 * time.Minute): {early.Token},
			t0.Add(time.Hour):        {early.Token, late.Token},
			t0.Add(1000 * time.Hour): {early.Token, late.Token},
		} {
			due, err := tx.DueGrants(ctx, by)
			if err != nil {
				return err
			}
			if diff := cmp.Diff(want, tokens(due)); diff != "" {
				t.Errorf("DueGrants(%s) (-want +got):\n%s", by, diff)
			}
		}
		next, err := tx.NextGrantRefresh(ctx)
		if err != nil {
			return err
		}
		if !next.Equal(early.Grant.RefreshAt) {
			t.Errorf("NextGrantRefresh = %s, want %s", next, early.Grant.RefreshAt)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
