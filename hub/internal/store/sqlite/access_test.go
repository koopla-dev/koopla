package sqlite_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

func TestTokenRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "shop", "1.0.0", t0))

	app := domain.Token{
		ID: "tok_0000000000000001", Kind: domain.TokenApp, Hash: "sha256:01",
		App: "shop", Scopes: []domain.Scope{domain.ScopeActionsServe, domain.ActionsCall("crm")},
		Prefix: "kpl_live_3f9a", CreatedAt: t0, LastUsedAt: t0.Add(time.Minute),
	}
	operator := domain.Token{
		ID: "tok_0000000000000002", Kind: domain.TokenOperator, Hash: "sha256:02",
		Prefix: "kpl_op_9c1e", CreatedAt: t0, RevokedAt: t0.Add(time.Hour),
	}
	session := domain.Token{
		ID: "tok_0000000000000003", Kind: domain.TokenSession, Hash: "sha256:03",
		Prefix: "kpl_sess_aa00", CreatedAt: t0, ExpiresAt: t0.Add(domain.SessionLifetime), Parent: operator.ID,
	}
	ci := domain.Token{
		ID: "tok_0000000000000004", Kind: domain.TokenCI, Hash: "sha256:04",
		App: "shop", Scopes: domain.CIScopes(), Prefix: "kpl_ci_55f1", CreatedAt: t0,
	}
	putTokens(t, store, app, operator, session, ci)

	// Put replaces.
	revoked := app
	revoked.RevokedAt = t0.Add(2 * time.Minute)
	putTokens(t, store, revoked)

	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.Token(ctx, app.ID)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(revoked, got); diff != "" {
			t.Errorf("Token mismatch (-want +got):\n%s", diff)
		}
		got, err = tx.TokenByHash(ctx, "sha256:03")
		if err != nil {
			return err
		}
		if diff := cmp.Diff(session, got); diff != "" {
			t.Errorf("TokenByHash mismatch (-want +got):\n%s", diff)
		}
		all, err := tx.Tokens(ctx)
		if err != nil {
			return err
		}
		if diff := cmp.Diff([]domain.Token{revoked, operator, session, ci}, all, sortTokens); diff != "" {
			t.Errorf("Tokens mismatch (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPairingCodeRoundTrip(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "shop", "1.0.0", t0))

	code := domain.PairingCode{
		ID: "pc_0000000000000001", Hash: "sha256:c1", Scopes: domain.DefaultScopes(),
		CreatedAt: t0, ExpiresAt: t0.Add(domain.PairingCodeLifetime),
	}
	putCodes(t, store, code)
	viewCode(t, store, code)

	token := domain.Token{
		ID: "tok_0000000000000001", Kind: domain.TokenApp, Hash: "sha256:01",
		App: "shop", Scopes: code.Scopes, Prefix: "kpl_live_3f9a", CreatedAt: t0.Add(time.Minute),
	}
	putTokens(t, store, token)
	used := code
	used.UsedAt, used.Token = t0.Add(time.Minute), token.ID
	putCodes(t, store, used)

	used.App = "shop" // derived from the token
	viewCode(t, store, used)
}

func TestAccessNotFound(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	err := store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.Token(ctx, "tok_nope")
		wantErr(t, "Token", err, &domain.TokenNotFoundError{ID: "tok_nope"})
		_, err = tx.TokenByHash(ctx, "sha256:nope")
		wantErr(t, "TokenByHash", err, &domain.TokenNotFoundError{})
		_, err = tx.PairingCode(ctx, "pc_nope")
		wantErr(t, "PairingCode", err, &domain.PairingCodeNotFoundError{ID: "pc_nope"})
		_, err = tx.PairingCodeByHash(ctx, "sha256:nope")
		wantErr(t, "PairingCodeByHash", err, &domain.PairingCodeNotFoundError{})

		all, err := tx.Tokens(ctx)
		if err != nil || len(all) != 0 {
			t.Errorf("Tokens of an empty store = %v, %v; want none and no error", all, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestAccessConstraints(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "shop", "1.0.0", t0))
	putTokens(t, store, domain.Token{ID: "tok_1", Kind: domain.TokenOperator, Hash: "sha256:1", Prefix: "kpl_op_0000", CreatedAt: t0})

	code := domain.PairingCode{ID: "pc_1", Hash: "sha256:c", CreatedAt: t0, ExpiresAt: t0.Add(time.Minute)}
	tests := []struct {
		name string
		fn   func(tx core.Tx) error
	}{
		{"an app token for an app the hub does not have", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenApp, Hash: "sha256:2", App: "nope", CreatedAt: t0})
		}},
		{"an app token without an app", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenApp, Hash: "sha256:2", CreatedAt: t0})
		}},
		{"a CI token without an app", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenCI, Hash: "sha256:2", CreatedAt: t0})
		}},
		{"a CI token for an app the hub does not have", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenCI, Hash: "sha256:2", App: "nope", CreatedAt: t0})
		}},
		{"an operator token with an app", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenOperator, Hash: "sha256:2", App: "shop", CreatedAt: t0})
		}},
		{"an unknown kind", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: "admin", Hash: "sha256:2", CreatedAt: t0})
		}},
		{"two tokens with one hash", func(tx core.Tx) error {
			return tx.PutToken(ctx, domain.Token{ID: "tok_2", Kind: domain.TokenOperator, Hash: "sha256:1", CreatedAt: t0})
		}},
		{"a used code without a token", func(tx core.Tx) error {
			c := code
			c.UsedAt = t0
			return tx.PutPairingCode(ctx, c)
		}},
		{"a code whose token does not exist", func(tx core.Tx) error {
			c := code
			c.UsedAt, c.Token = t0, "tok_nope"
			return tx.PutPairingCode(ctx, c)
		}},
	}
	for _, tt := range tests {
		if err := store.Update(ctx, tt.fn); err == nil {
			t.Errorf("%s: stored, want a constraint error", tt.name)
		}
	}
}

func TestDeleteExpired(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	old := domain.PairingCode{ID: "pc_old", Hash: "sha256:old", CreatedAt: t0, ExpiresAt: t0.Add(time.Minute)}
	fresh := domain.PairingCode{ID: "pc_fresh", Hash: "sha256:fresh", CreatedAt: t0, ExpiresAt: t0.Add(time.Hour)}
	putCodes(t, store, old, fresh)
	expired := domain.Token{ID: "tok_old", Kind: domain.TokenSession, Hash: "sha256:s1", CreatedAt: t0, ExpiresAt: t0.Add(time.Minute), Parent: "tok_op"}
	live := domain.Token{ID: "tok_new", Kind: domain.TokenSession, Hash: "sha256:s2", CreatedAt: t0, ExpiresAt: t0.Add(time.Hour), Parent: "tok_op"}
	operator := domain.Token{ID: "tok_op", Kind: domain.TokenOperator, Hash: "sha256:op", CreatedAt: t0}
	putTokens(t, store, operator, expired, live)

	cutoff := t0.Add(30 * time.Minute)
	err := store.Update(ctx, func(tx core.Tx) error {
		if err := tx.DeletePairingCodes(ctx, cutoff); err != nil {
			return err
		}
		return tx.DeleteSessions(ctx, cutoff)
	})
	if err != nil {
		t.Fatal(err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		_, err := tx.PairingCode(ctx, old.ID)
		wantErr(t, "the expired code", err, &domain.PairingCodeNotFoundError{ID: old.ID})
		if _, err := tx.PairingCode(ctx, fresh.ID); err != nil {
			t.Errorf("the fresh code: %v", err)
		}
		_, err = tx.Token(ctx, expired.ID)
		wantErr(t, "the expired session", err, &domain.TokenNotFoundError{ID: expired.ID})
		for _, id := range []domain.TokenID{live.ID, operator.ID} {
			if _, err := tx.Token(ctx, id); err != nil {
				t.Errorf("token %s: %v", id, err)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

var sortTokens = cmpopts.SortSlices(func(a, b domain.Token) bool { return a.ID < b.ID })

func putTokens(t *testing.T, store *sqlite.Store, tokens ...domain.Token) {
	t.Helper()
	ctx := t.Context()
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, tok := range tokens {
			if err := tx.PutToken(ctx, tok); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("PutToken: %v", err)
	}
}

func putCodes(t *testing.T, store *sqlite.Store, codes ...domain.PairingCode) {
	t.Helper()
	ctx := t.Context()
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, c := range codes {
			if err := tx.PutPairingCode(ctx, c); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("PutPairingCode: %v", err)
	}
}

func viewCode(t *testing.T, store *sqlite.Store, want domain.PairingCode) {
	t.Helper()
	ctx := t.Context()
	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.PairingCode(ctx, want.ID)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("PairingCode mismatch (-want +got):\n%s", diff)
		}
		got, err = tx.PairingCodeByHash(ctx, want.Hash)
		if err != nil {
			return err
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("PairingCodeByHash mismatch (-want +got):\n%s", diff)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// wantErr checks that err is a pointer error of want's type with want's
// value.
func wantErr[E comparable, P interface {
	*E
	error
}](t *testing.T, call string, err error, want P) {
	t.Helper()
	var got P
	if !errors.As(err, &got) {
		t.Errorf("%s error = %v, want %T", call, err, want)
		return
	}
	if *got != *want {
		t.Errorf("%s error = %+v, want %+v", call, *got, *want)
	}
}
