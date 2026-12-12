package core_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// auditHub is a Registry, an Access and an Audit on one SQLite store, with
// a fake clock and a bootstrapped operator.
type auditHub struct {
	path     string
	store    *sqlite.Store
	feed     *core.Feed
	clock    *clock
	registry *core.Registry
	access   *core.Access
	audit    *core.Audit
	operator domain.Principal
}

func newAuditHub(t *testing.T) *auditHub {
	t.Helper()
	path := filepath.Join(t.TempDir(), "hub.db")
	store, err := sqlite.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	h := &auditHub{path: path, store: store, feed: core.NewFeed(), clock: &clock{now: t0}}
	t.Cleanup(h.feed.Close)
	h.registry = core.NewRegistry(store, h.feed, h.clock.Now, streamRandom(1), core.Hooks{})
	h.access = core.NewAccess(store, h.feed, h.clock.Now, &counterRandom{}, core.Hooks{}, testSealingKey)
	h.audit = core.NewAudit(store, h.feed, h.clock.Now, streamRandom(2))
	secret, _, err := h.access.EnsureOperator(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if h.operator, err = h.access.Authenticate(t.Context(), secret); err != nil {
		t.Fatal(err)
	}
	return h
}

// entries reads the whole log, oldest first.
func (h *auditHub) entries(t *testing.T) []domain.AuditEntry {
	t.Helper()
	var out []domain.AuditEntry
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		out, err = tx.AuditEntriesAfter(t.Context(), 0, 10_000)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// actions names each entry after the first n as "<action> <actor> <apps>".
func actions(entries []domain.AuditEntry, n int) []string {
	var out []string
	for _, e := range entries[n:] {
		out = append(out, fmt.Sprintf("%s %s %v", e.Action, e.Actor, e.Apps))
	}
	return out
}

// TestEachWriterAppendsItsEntry: each change that commits appends exactly
// one entry in its own Update (a pairing two), and a refusal, a no-op or a
// repeat writes none (ADR-0019 §2, §4).
func TestEachWriterAppendsItsEntry(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	steps := []struct {
		name string
		do   func() error
		want []string
	}{
		{"the operator's first start", func() error { return nil }, []string{"token.operator_created hub []"}},
		{"a publish by the operator", func() error {
			_, err := h.registry.Publish(ctx, h.operator, manifest("1.2.0", "create_invoice"))
			return err
		}, []string{"contract.published operator [invoicer]"}},
		{"an identical republish", func() error {
			_, err := h.registry.Publish(ctx, h.operator, manifest("1.2.0", "create_invoice"))
			return err
		}, nil},
		{"a refused publish", func() error {
			_, err := h.registry.Publish(ctx, h.operator, manifest("1.2.0", "void_invoice"))
			if err == nil {
				return errors.New("publish of a changed version succeeded")
			}
			return nil
		}, nil},
		{"a pairing code", func() error {
			_, err := h.access.CreatePairingCode(ctx, h.operator, nil)
			return err
		}, []string{"token.code_created operator []"}},
		{"a refused code", func() error {
			_, err := h.access.CreatePairingCode(ctx, h.operator, []string{"actions:call:nobody"})
			if err == nil {
				return errors.New("a code for an unknown app succeeded")
			}
			return nil
		}, nil},
		{"a new version", func() error {
			_, err := h.registry.Publish(ctx, h.operator, manifest("1.3.0", "create_invoice"))
			return err
		}, []string{"contract.published operator [invoicer]"}},
		{"an EnsureOperator that finds one", func() error {
			_, created, err := h.access.EnsureOperator(ctx)
			if created {
				return errors.New("a second operator token")
			}
			return err
		}, nil},
	}
	n := 0
	for _, step := range steps {
		h.clock.Advance(time.Second)
		if err := step.do(); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		all := h.entries(t)
		if diff := cmp.Diff(step.want, actions(all, n)); diff != "" {
			t.Errorf("after %s, new entries (-want +got):\n%s", step.name, diff)
		}
		n = len(all)
	}

	// A pairing writes its contract.published, then app.paired, as the app.
	code, err := h.access.CreatePairingCode(ctx, h.operator, nil)
	if err != nil {
		t.Fatal(err)
	}
	n = len(h.entries(t))
	paired, err := h.access.Pair(ctx, code.Code, auditShopManifest("2.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	all := h.entries(t)
	want := []string{"contract.published app [shop]", "app.paired app [shop]"}
	if diff := cmp.Diff(want, actions(all, n)); diff != "" {
		t.Errorf("a pairing's entries (-want +got):\n%s", diff)
	}
	for _, e := range all[n:] {
		if e.Token != paired.Token.ID || e.App != "shop" {
			t.Errorf("%s by %s %s, want the new token %s", e.Action, e.App, e.Token, paired.Token.ID)
		}
	}
	if _, err := h.access.Pair(ctx, code.Code, auditShopManifest("2.0.0")); !errors.Is(err, domain.ErrPairingCodeUsed) {
		t.Fatalf("a second pairing = %v", err)
	}

	// A revoke, once.
	n = len(all)
	for range 2 {
		if err := h.access.RevokeToken(ctx, h.operator, paired.Token.ID); err != nil {
			t.Fatal(err)
		}
	}
	all = h.entries(t)
	if diff := cmp.Diff([]string{"token.revoked operator [shop]"}, actions(all, n)); diff != "" {
		t.Errorf("two revokes' entries (-want +got):\n%s", diff)
	}

	// A reset counts the sessions it signs out.
	if _, _, err := h.access.SignIn(ctx, h.operator); err != nil {
		t.Fatal(err)
	}
	if _, _, err := h.access.SignIn(ctx, h.operator); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.ResetOperator(ctx); err != nil {
		t.Fatal(err)
	}
	all = h.entries(t)
	last := all[len(all)-1]
	var reset struct {
		Reason          string
		SessionsRevoked int
	}
	if err := json.Unmarshal(last.Detail, &reset); err != nil {
		t.Fatal(err)
	}
	if last.Action != domain.AuditTokenOperatorCreated || last.Actor != domain.AuditByHub ||
		reset.Reason != "reset" || reset.SessionsRevoked != 2 {
		t.Errorf("reset entry = %s by %s, %s; want the hub's, with 2 sessions", last.Action, last.Actor, last.Detail)
	}

	got, err := h.audit.Verify(ctx, h.operator)
	if err != nil || !got.Intact || got.Entries != int64(len(all)) {
		t.Errorf("Verify = %+v, %v; want %d intact entries", got, err, len(all))
	}
}

// auditShopManifest is a manifest of an app named shop with one event.
func auditShopManifest(version string) []byte {
	return []byte(`{"koopla":"0.1","app":"shop","version":"` + version +
		`","transport":{"kind":"http","url":"https://shop.example/koopla"},"events":{"order.paid":{"payload":{"type":"object"}}}}`)
}

// TestAuditEntryRollsBackWithItsChange: an Update that fails after its
// entry was appended leaves neither.
func TestAuditEntryRollsBackWithItsChange(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	before := len(h.entries(t))
	failing := failAfterAudit{Store: h.store}
	access := core.NewAccess(failing, h.feed, h.clock.Now, streamRandom(5), core.Hooks{}, testSealingKey)
	if _, err := access.CreatePairingCode(t.Context(), h.operator, nil); !errors.Is(err, errAfterAudit) {
		t.Fatalf("CreatePairingCode = %v, want the injected failure", err)
	}
	if got := len(h.entries(t)); got != before {
		t.Errorf("%d entries after a failed Update, want %d", got, before)
	}
}

// tamper runs one statement on the SQLite file behind the store, as
// someone with write access to the database could.
func tamper(t *testing.T, path, query string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.ExecContext(t.Context(), query); err != nil {
		t.Fatal(err)
	}
}

var errAfterAudit = errors.New("injected after the audit entry")

// failAfterAudit fails each Update after its fn appended an entry.
type failAfterAudit struct{ core.Store }

func (s failAfterAudit) Update(ctx context.Context, fn func(core.Tx) error) error {
	return s.Store.Update(ctx, func(tx core.Tx) error {
		if err := fn(tx); err != nil {
			return err
		}
		return errAfterAudit
	})
}

// TestAuditSeqHasNoGapsUnderConcurrentWriters: writers racing on one store
// never read the same head, so the chain has no gap or fork.
func TestAuditSeqHasNoGapsUnderConcurrentWriters(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Go(func() {
			if i%2 == 0 {
				_, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
				if err != nil {
					t.Error(err)
				}
				return
			}
			_, err := h.registry.Publish(t.Context(), h.operator, manifest(fmt.Sprintf("1.%d.0", i), "create_invoice"))
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	all := h.entries(t)
	for i, e := range all {
		if e.Seq != int64(i+1) {
			t.Fatalf("entry %d has seq %d", i, e.Seq)
		}
	}
	got, err := h.audit.Verify(t.Context(), h.operator)
	if err != nil || !got.Intact || got.Entries != 21 {
		t.Errorf("Verify = %+v, %v; want 21 intact entries", got, err)
	}
}

// fill appends n pairing codes' entries, one second apart.
func (h *auditHub) fill(t *testing.T, n int) {
	t.Helper()
	for range n {
		h.clock.Advance(time.Second)
		if _, err := h.access.CreatePairingCode(t.Context(), h.operator, nil); err != nil {
			t.Fatal(err)
		}
	}
}

func TestAuditList(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	h.fill(t, 4)
	if _, err := h.registry.Publish(ctx, h.operator, manifest("1.2.0", "create_invoice")); err != nil {
		t.Fatal(err)
	}
	// 1 operator token, 4 codes, 1 contract: seqs 1 to 6.
	seqs := func(p domain.AuditPage) []int64 {
		var out []int64
		for _, e := range p.Entries {
			out = append(out, e.Seq)
		}
		return out
	}
	for _, c := range []struct {
		name string
		q    domain.AuditQuery
		seqs []int64
		next int64
	}{
		{"all", domain.AuditQuery{Limit: 50}, []int64{6, 5, 4, 3, 2, 1}, 0},
		{"a page", domain.AuditQuery{Limit: 2}, []int64{6, 5}, 5},
		{"the next page", domain.AuditQuery{Before: 5, Limit: 2}, []int64{4, 3}, 3},
		{"the last page", domain.AuditQuery{Before: 3, Limit: 2}, []int64{2, 1}, 0},
		{"by kind", domain.AuditQuery{Filter: domain.AuditFilter{Kinds: []string{"contract"}}, Limit: 50}, []int64{6}, 0},
		{"by actor", domain.AuditQuery{Filter: domain.AuditFilter{Actors: []domain.AuditActor{domain.AuditByHub}}, Limit: 50}, []int64{1}, 0},
		{"by app", domain.AuditQuery{Filter: domain.AuditFilter{App: "invoicer"}, Limit: 50}, []int64{6}, 0},
		{"none", domain.AuditQuery{Filter: domain.AuditFilter{App: "nobody"}, Limit: 50}, nil, 0},
	} {
		page, err := h.audit.List(ctx, h.operator, c.q)
		if err != nil {
			t.Fatal(err)
		}
		if diff := cmp.Diff(c.seqs, seqs(page)); diff != "" || page.Next != c.next {
			t.Errorf("%s: next %d (want %d), seqs (-want +got):\n%s", c.name, page.Next, c.next, diff)
		}
	}
	if _, err := h.audit.List(ctx, domain.Principal{}, domain.AuditQuery{Limit: 1}); err == nil {
		t.Error("List without a principal succeeded")
	}
}

// TestAuditListCandidateLimit: a list reads at most AuditCandidates entries,
// so a page can be short and still have a next.
func TestAuditListCandidateLimit(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	// A store whose log is the operator's entry under 5,100 codes' entries.
	entries := h.entries(t)
	head := domain.AuditHead{Seq: entries[0].Seq, Hash: entries[0].Hash}
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for i := range domain.AuditCandidates + 100 {
			var random [domain.AuditRandomBytes]byte
			random[0], random[1] = byte(i), byte(i>>8)
			e, err := domain.SealAuditEntry(head, domain.AuditEntry{
				ID: domain.NewAuditID(t0, random), At: t0, Actor: domain.AuditByOperator, Token: h.operator.Token,
				Apps: []domain.AppID{}, Action: domain.AuditTokenCodeCreated, Detail: []byte(`{}`),
			})
			if err != nil {
				return err
			}
			if err := tx.AddAuditEntry(ctx, e); err != nil {
				return err
			}
			head = domain.AuditHead{Seq: e.Seq, Hash: e.Hash}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	q := domain.AuditQuery{Filter: domain.AuditFilter{Actors: []domain.AuditActor{domain.AuditByHub}}, Limit: 50}
	page, err := h.audit.List(ctx, h.operator, q)
	if err != nil {
		t.Fatal(err)
	}
	wantNext := head.Seq - domain.AuditCandidates + 1
	if len(page.Entries) != 0 || page.Next != wantNext {
		t.Fatalf("first page: %d entries, next %d; want none and %d", len(page.Entries), page.Next, wantNext)
	}
	q.Before = page.Next
	page, err = h.audit.List(ctx, h.operator, q)
	if err != nil || len(page.Entries) != 1 || page.Entries[0].Seq != 1 || page.Next != 0 {
		t.Errorf("second page = %d entries, next %d, %v; want entry 1 and no next", len(page.Entries), page.Next, err)
	}
}

func TestAuditStatsAndExport(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	h.fill(t, 3)
	stats, err := h.audit.Stats(ctx, h.operator, t0.Add(2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if want := map[domain.AuditActor]int{domain.AuditByOperator: 2}; !cmp.Equal(want, stats.ByActor) || stats.Total() != 2 {
		t.Errorf("Stats = %+v", stats)
	}

	var got []int64
	collect := func(e domain.AuditEntry) error {
		got = append(got, e.Seq)
		// Entries appended while exporting are left out.
		h.fill(t, 1)
		return nil
	}
	if err := h.audit.Export(ctx, h.operator, domain.AuditFilter{}, collect); err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]int64{1, 2, 3, 4}, got); diff != "" {
		t.Errorf("Export (-want +got):\n%s", diff)
	}
	got = nil
	filter := domain.AuditFilter{Actors: []domain.AuditActor{domain.AuditByHub}}
	if err := h.audit.Export(ctx, h.operator, filter, func(e domain.AuditEntry) error { got = append(got, e.Seq); return nil }); err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]int64{1}, got); diff != "" {
		t.Errorf("filtered Export (-want +got):\n%s", diff)
	}
	stop := errors.New("stop")
	if err := h.audit.Export(ctx, h.operator, domain.AuditFilter{}, func(domain.AuditEntry) error { return stop }); !errors.Is(err, stop) {
		t.Errorf("Export whose writer fails = %v", err)
	}
}

// TestVerifyNamesAChangedEntry is the done-when case on core: an entry
// changed in the store is named by Verify.
func TestVerifyNamesAChangedEntry(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	h.fill(t, 4)
	tamper(t, h.path, `UPDATE audit_log SET detail = '{"tampered":true}' WHERE seq = 3`)
	got, err := h.audit.Verify(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	all := h.entries(t)
	want := []domain.AuditBreak{{Problem: domain.AuditEntryChanged, Seq: 3, ID: all[2].ID, At: all[2].At, Action: all[2].Action}}
	if diff := cmp.Diff(want, got.Breaks); diff != "" || got.Intact || got.Entries != 5 || got.Head.Seq != 5 {
		t.Errorf("Verify = %+v; breaks (-want +got):\n%s", got, diff)
	}
}

func TestSetWebhook(t *testing.T) {
	t.Parallel()
	h := newAuditHub(t)
	ctx := t.Context()
	sub := h.feed.Subscribe(ctx)
	const url = "https://logs.acme.io/koopla/secret-key"
	set := func(req domain.AuditWebhookRequest) core.WebhookStatus {
		t.Helper()
		h.clock.Advance(time.Second)
		got, err := h.audit.SetWebhook(ctx, h.operator, req)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	on := set(domain.AuditWebhookRequest{URL: url, Enabled: true})
	all := h.entries(t)
	last := all[len(all)-1]
	// It starts at the entry that turned it on.
	if on.Webhook.SentSeq != last.Seq-1 || on.Head.Seq != last.Seq || on.Webhook.Behind(on.Head) != 1 {
		t.Errorf("enabled = %+v, want sentSeq one before entry %d", on, last.Seq)
	}
	var detail struct {
		Setting       string
		Before, After struct {
			Enabled bool
			URL     *string
		}
	}
	if err := json.Unmarshal(last.Detail, &detail); err != nil {
		t.Fatal(err)
	}
	if last.Action != domain.AuditSettingsChanged || detail.Setting != "audit.webhook" || detail.Before.URL != nil ||
		!detail.After.Enabled || *detail.After.URL != "https://logs.acme.io/…" {
		t.Errorf("entry = %s %s", last.Action, last.Detail)
	}
	if got := sub.Take(); !cmp.Equal(got, []core.Topic{core.TopicAudit}) {
		t.Errorf("published %v, want audit", got)
	}

	n := len(all)
	set(domain.AuditWebhookRequest{URL: url, Enabled: true})
	set(domain.AuditWebhookRequest{Enabled: true})
	if got := len(h.entries(t)); got != n {
		t.Errorf("no-op requests wrote %d entries", got-n)
	}
	off := set(domain.AuditWebhookRequest{Enabled: false})
	if off.Webhook.Enabled || off.Webhook.URL != url || off.Webhook.State() != domain.WebhookOff {
		t.Errorf("disabled = %+v, want off with the URL kept", off)
	}
	if _, err := h.audit.SetWebhook(ctx, domain.Principal{Kind: domain.PrincipalApp, App: "shop"}, domain.AuditWebhookRequest{}); err == nil {
		t.Error("SetWebhook by an app succeeded")
	}
}
