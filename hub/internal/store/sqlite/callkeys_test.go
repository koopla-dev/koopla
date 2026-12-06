package sqlite_test

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestCallKeyRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	older := domain.NewCallKey([domain.CallKeySeedBytes]byte{1}, t0)
	newer := domain.NewCallKey([domain.CallKeySeedBytes]byte{2}, t0.Add(time.Hour))
	for _, k := range []domain.CallKey{older, newer} {
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddCallKey(ctx, k) }); err != nil {
			t.Fatalf("AddCallKey: %v", err)
		}
	}

	var got []domain.CallKey
	err := store.View(ctx, func(tx core.ReadTx) error {
		var err error
		got, err = tx.CallKeys(ctx)
		return err
	})
	if err != nil {
		t.Fatalf("CallKeys: %v", err)
	}
	if diff := cmp.Diff(texts(newer, older), texts(got...)); diff != "" {
		t.Errorf("CallKeys mismatch, want newest first (-want +got):\n%s", diff)
	}

	// The same key can't be stored twice.
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddCallKey(ctx, older) }); err == nil {
		t.Error("AddCallKey of a stored key succeeded")
	}
}

func TestCallKeysEmpty(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	err := store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.CallKeys(ctx)
		if len(got) != 0 {
			t.Errorf("CallKeys = %d keys on a new store, want none", len(got))
		}
		return err
	})
	if err != nil {
		t.Fatalf("CallKeys: %v", err)
	}
}

// texts writes call keys as comparable text: the key and its time.
func texts(keys ...domain.CallKey) []string {
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, k.Secret.String()+" "+k.CreatedAt.Format(time.RFC3339Nano))
	}
	return out
}
