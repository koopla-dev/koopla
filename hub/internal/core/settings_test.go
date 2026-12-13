package core_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func newSettings(t *testing.T, h *auditHub) *core.Settings {
	t.Helper()
	s, err := core.NewSettings(t.Context(), h.store, h.feed, h.clock.Now, streamRandom(9), core.SettingsDefaults{
		Name: "from-the-flag", PublicURL: "https://hub.example.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func ptr[T any](v T) *T { return &v }

// TestSettingsUpdate: an owner changes the name and the retention, each
// change is one audit entry, a request that changes nothing writes none, and
// the next start finds what was stored (ADR-0038 §5).
func TestSettingsUpdate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newAuditHub(t)
	s := newSettings(t, h)

	if got := s.Name(); got != "from-the-flag" {
		t.Errorf("the name before any change = %q, want the flag's", got)
	}
	if got := s.Retention(); got != 7*24*time.Hour {
		t.Errorf("the retention before any change = %v, want 7 days", got)
	}

	view, err := s.Update(ctx, h.operator, domain.SettingsRequest{Name: ptr("acme-hub"), EventRetentionDays: ptr(30)})
	if err != nil {
		t.Fatal(err)
	}
	if view.Name != "acme-hub" || view.EventRetentionDays != 30 || view.PublicURL != "https://hub.example.com" {
		t.Errorf("view = %+v", view)
	}
	if s.Name() != "acme-hub" || s.Retention() != 30*24*time.Hour {
		t.Errorf("after the change: name %q, retention %v", s.Name(), s.Retention())
	}
	// The same values again, and the flag's name, change nothing.
	before := len(h.entries(t))
	if _, err := s.Update(ctx, h.operator, domain.SettingsRequest{Name: ptr("acme-hub"), EventRetentionDays: ptr(30)}); err != nil {
		t.Fatal(err)
	}
	if got := len(h.entries(t)); got != before {
		t.Errorf("an update that changes nothing wrote %d entries", got-before)
	}
	want := []string{"settings.changed operator []", "settings.changed operator []"}
	if diff := cmp.Diff(want, actions(h.entries(t), 1)); diff != "" {
		t.Errorf("entries (-want +got):\n%s", diff)
	}
	entries := h.entries(t)
	if got, want := string(entries[1].Detail), `{"setting":"hub.name","before":"from-the-flag","after":"acme-hub"}`; got != want {
		t.Errorf("name entry detail = %s, want %s", got, want)
	}
	if got, want := string(entries[2].Detail), `{"setting":"events.retention","before":7,"after":30}`; got != want {
		t.Errorf("retention entry detail = %s, want %s", got, want)
	}

	// A restart reads them back, and a stored name wins over the flag.
	again := newSettings(t, h)
	if again.Name() != "acme-hub" || again.Retention() != 30*24*time.Hour {
		t.Errorf("after a restart: name %q, retention %v", again.Name(), again.Retention())
	}
}

func TestSettingsNeedTheirRoles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	h := newAuditHub(t)
	s := newSettings(t, h)
	member := func(role domain.Role) domain.Principal {
		return domain.Principal{Kind: domain.PrincipalMember, Member: "mem_0000000000000001", Role: role, Token: "tok_0000000000000009"}
	}
	for _, role := range domain.Roles() {
		if _, err := s.Read(ctx, member(role)); err != nil {
			t.Errorf("Read as a %s: %v", role, err)
		}
		_, err := s.Update(ctx, member(role), domain.SettingsRequest{EventRetentionDays: ptr(90)})
		if (err == nil) != (role == domain.RoleOwner) {
			t.Errorf("Update as a %s: error = %v, want it to pass for an owner only", role, err)
		}
	}
}

// TestRetentionFollowsTheSetting: Calls keeps records for as long as the
// setting says, asked on every write.
func TestRetentionFollowsTheSetting(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})
	ctx := t.Context()
	keep := 7 * 24 * time.Hour
	h.calls.SetRetention(func() time.Duration { return keep })

	// A record that started 10 days ago.
	old := domain.CallID(fmt.Sprintf("call_%016d", 1))
	err := h.store.Update(ctx, func(tx core.Tx) error {
		return tx.AddCallRecord(ctx, domain.CallRecord{
			ID: old, Attempt: 1, App: "invoicer", Action: "create_invoice", StartedAt: h.clock.Now().Add(-10 * 24 * time.Hour),
			Outcome: domain.CallRefused, Reason: domain.RefusedNotServing, Params: []byte(`{}`),
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	keep = 30 * 24 * time.Hour
	h.call(t, createInvoice(domain.CallMeta{}))
	if got := len(h.records(t, old)); got != 1 {
		t.Errorf("with 30 days, a record of 10 days ago is kept: %d records, want 1", got)
	}
	keep = 7 * 24 * time.Hour
	h.call(t, createInvoice(domain.CallMeta{}))
	if got := len(h.records(t, old)); got != 0 {
		t.Errorf("with 7 days again, a record of 10 days ago is deleted: %d records, want 0", got)
	}
}
