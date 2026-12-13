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

func TestMemberAndInviteRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	operator := domain.Token{ID: "tok_0000000000000001", Kind: domain.TokenOperator, Hash: "sha256:01", Prefix: "kpl_op_0000", CreatedAt: t0}
	mira := domain.Member{ID: "mem_0000000000000001", Email: "mira@acme.io", Name: "Mira K.", Role: domain.RoleEditor, JoinedAt: t0}
	sam := domain.Member{ID: "mem_0000000000000002", Email: "sam@acme.io", Name: "Sam", Role: domain.RoleOwner, JoinedAt: t0}
	memberToken := domain.Token{
		ID: "tok_0000000000000002", Kind: domain.TokenMember, Hash: "sha256:02", Prefix: "kpl_mem_aaaa", CreatedAt: t0, Member: mira.ID,
	}
	invite := domain.Invite{
		ID: "inv_0000000000000001", Hash: "sha256:i1", Email: "lee@acme.io", Role: domain.RoleViewer,
		CreatedBy: operator.ID, CreatedAt: t0, ExpiresAt: t0.Add(domain.InviteLifetime),
	}
	reset := domain.Invite{
		ID: "inv_0000000000000002", Hash: "sha256:i2", Email: mira.Email, Role: mira.Role, Member: mira.ID,
		CreatedBy: operator.ID, CreatedAt: t0.Add(time.Minute), ExpiresAt: t0.Add(domain.InviteLifetime),
	}
	used := domain.Invite{
		ID: "inv_0000000000000003", Hash: "sha256:i3", Email: "old@acme.io", Role: domain.RoleViewer,
		CreatedBy: operator.ID, CreatedAt: t0, ExpiresAt: t0.Add(time.Hour), UsedAt: t0.Add(time.Minute),
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, put := range []func() error{
			func() error { return tx.PutToken(ctx, operator) },
			func() error { return tx.PutMember(ctx, mira) },
			func() error { return tx.PutMember(ctx, sam) },
			func() error { return tx.PutToken(ctx, memberToken) },
			func() error { return tx.PutInvite(ctx, invite) },
			func() error { return tx.PutInvite(ctx, reset) },
			func() error { return tx.PutInvite(ctx, used) },
		} {
			if err := put(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	removed := mira
	removed.RemovedAt = t0.Add(time.Hour)
	revoked := invite
	revoked.RevokedAt = t0.Add(time.Hour)
	err = store.Update(ctx, func(tx core.Tx) error {
		if err := tx.PutMember(ctx, removed); err != nil {
			return err
		}
		return tx.PutInvite(ctx, revoked)
	})
	if err != nil {
		t.Fatal(err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		if got, err := tx.Member(ctx, mira.ID); err != nil || cmp.Diff(removed, got) != "" {
			t.Errorf("Member = %+v, %v, want the removed member as stored", got, err)
		}
		if got, err := tx.MemberByEmail(ctx, sam.Email); err != nil || cmp.Diff(sam, got) != "" {
			t.Errorf("MemberByEmail = %+v, %v", got, err)
		}
		var notFound *domain.MemberNotFoundError
		if _, err := tx.MemberByEmail(ctx, mira.Email); !errors.As(err, &notFound) {
			t.Errorf("MemberByEmail of a removed member: error = %v, want *MemberNotFoundError", err)
		}
		if _, err := tx.Member(ctx, "mem_nope"); !errors.As(err, &notFound) || notFound.ID != "mem_nope" {
			t.Errorf("Member of an unknown id: error = %v", err)
		}
		members, err := tx.Members(ctx)
		if err != nil || cmp.Diff([]domain.Member{sam}, members) != "" {
			t.Errorf("Members = %+v, %v, want only the current member", members, err)
		}
		open, err := tx.OpenInvites(ctx)
		if err != nil || cmp.Diff([]domain.Invite{reset}, open) != "" {
			t.Errorf("OpenInvites = %+v, %v, want only the reset", open, err)
		}
		if got, err := tx.InviteByHash(ctx, "sha256:i3"); err != nil || cmp.Diff(used, got) != "" {
			t.Errorf("InviteByHash = %+v, %v", got, err)
		}
		var noInvite *domain.InviteNotFoundError
		if _, err := tx.Invite(ctx, "inv_nope"); !errors.As(err, &noInvite) || noInvite.ID != "inv_nope" {
			t.Errorf("Invite of an unknown id: error = %v", err)
		}
		got, err := tx.Token(ctx, memberToken.ID)
		if err != nil || cmp.Diff(memberToken, got) != "" {
			t.Errorf("Token = %+v, %v, want the member token with its member", got, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// A second current member with the same address is refused: the
	// address is unique among members who haven't been removed.
	err = store.Update(ctx, func(tx core.Tx) error {
		return tx.PutMember(ctx, domain.Member{ID: "mem_0000000000000003", Email: sam.Email, Name: "Other", Role: domain.RoleViewer, JoinedAt: t0})
	})
	if err == nil {
		t.Error("two current members have one email")
	}
	// A removed member's address can be invited again.
	err = store.Update(ctx, func(tx core.Tx) error {
		return tx.PutMember(ctx, domain.Member{ID: "mem_0000000000000004", Email: mira.Email, Name: "Mira again", Role: domain.RoleViewer, JoinedAt: t0})
	})
	if err != nil {
		t.Errorf("a removed member's address, invited again: %v", err)
	}
}

func TestHubSettingsRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	read := func() domain.HubSettings {
		var got domain.HubSettings
		err := store.View(ctx, func(tx core.ReadTx) error {
			var err error
			got, err = tx.HubSettings(ctx)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := read(); got != domain.DefaultHubSettings() {
		t.Errorf("settings of a new hub = %+v, want the defaults", got)
	}
	for _, want := range []domain.HubSettings{
		{Name: "acme-hub", EventRetentionDays: 90},
		{EventRetentionDays: 30},
	} {
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.PutHubSettings(ctx, want) }); err != nil {
			t.Fatal(err)
		}
		if got := read(); got != want {
			t.Errorf("settings = %+v, want %+v", got, want)
		}
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		return tx.PutHubSettings(ctx, domain.HubSettings{EventRetentionDays: 14})
	})
	if err == nil {
		t.Error("a retention of 14 days was stored: only 7, 30 and 90 are")
	}
}
