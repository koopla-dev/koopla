package domain_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The two entries of ADR-0019 §3's worked example.
func goldenEntries() (domain.AuditEntry, domain.AuditEntry) {
	first := domain.AuditEntry{
		Seq:    1,
		ID:     "aud_01KBX8G7Q0R5T2V4W6Y8Z0A1B2",
		At:     time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC),
		Actor:  domain.AuditByHub,
		Apps:   []domain.AppID{},
		Action: domain.AuditTokenOperatorCreated,
		Detail: []byte(`{"token":"tok_5be27a10c9d3e865","reason":"first_start","sessionsRevoked":0}`),
		Prev:   domain.ZeroHash,
		Hash:   "b5a553db83fedec5d921606fef7ac106de64b8e113fb761a8c4cf90b4f7bfa7f",
	}
	//nolint:gosec // G101: made-up ids and URLs, not credentials
	second := domain.AuditEntry{
		Seq:    2,
		ID:     "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
		At:     time.Date(2026, 12, 7, 10, 12, 3, 114e6, time.UTC),
		Actor:  domain.AuditByOperator,
		Token:  "tok_9c1e4be27a10c9d3",
		Apps:   []domain.AppID{"crm", "invoicer", "notes", "shop"},
		Action: domain.AuditRuleApplied,
		Detail: []byte(`{"revision":8,"basedOn":7,"commit":"main@4f2a91c","added":["notify-on-refund"],"changed":["invoice-on-order","notes-to-crm"],"removed":["old-weekly-digest"],"unchanged":10}`),
		Prev:   first.Hash,
		Hash:   "2be9d3edca8a20877b38b1abdf5c586903f42ff24528f5cf68728ccc8bdfe23a",
	}
	return first, second
}

// TestAuditHashGolden pins ADR-0019 §3's two hashes.
func TestAuditHashGolden(t *testing.T) {
	t.Parallel()
	first, second := goldenEntries()
	for _, e := range []domain.AuditEntry{first, second} {
		if got := domain.AuditHash(e); got != e.Hash {
			t.Errorf("AuditHash(entry %d) = %s, want %s", e.Seq, got, e.Hash)
		}
	}
}

func TestSealAuditEntry(t *testing.T) {
	t.Parallel()
	first, second := goldenEntries()

	unsealed := first
	unsealed.Seq, unsealed.Prev, unsealed.Hash = 0, "", ""
	got, err := domain.SealAuditEntry(domain.EmptyAuditHead, unsealed)
	if err != nil {
		t.Fatalf("SealAuditEntry(empty head) = %v", err)
	}
	if diff := cmp.Diff(first, got); diff != "" {
		t.Errorf("entry 1 sealed on the empty head (-want +got):\n%s", diff)
	}

	unsealed = second
	unsealed.Seq, unsealed.Prev, unsealed.Hash = 0, "", ""
	unsealed.At = unsealed.At.Add(400 * time.Microsecond) // dropped: entries keep milliseconds
	got, err = domain.SealAuditEntry(domain.AuditHead{Seq: 1, Hash: first.Hash}, unsealed)
	if err != nil {
		t.Fatalf("SealAuditEntry(head 1) = %v", err)
	}
	if diff := cmp.Diff(second, got); diff != "" {
		t.Errorf("entry 2 sealed on entry 1 (-want +got):\n%s", diff)
	}
}

// TestSealAuditEntryRefuses: no field before detail may hold a line feed,
// and the actor, token and app agree, so no two entries hash one input.
func TestSealAuditEntryRefuses(t *testing.T) {
	t.Parallel()
	_, ok := goldenEntries()
	cases := map[string]func(e *domain.AuditEntry){
		"id with a line feed":     func(e *domain.AuditEntry) { e.ID += "\n" },
		"action with a line feed": func(e *domain.AuditEntry) { e.Action = "rule.applied\nx" },
		"action without a verb":   func(e *domain.AuditEntry) { e.Action = "rule" },
		"token with a line feed":  func(e *domain.AuditEntry) { e.Token = "tok_9c1e4be27a10c9d3\n" },
		"app with a line feed":    func(e *domain.AuditEntry) { e.Actor, e.App = domain.AuditByApp, "shop\n" },
		"apps with a space":       func(e *domain.AuditEntry) { e.Apps = []domain.AppID{"crm invoicer"} },
		"apps unsorted":           func(e *domain.AuditEntry) { e.Apps = []domain.AppID{"shop", "crm"} },
		"apps repeated":           func(e *domain.AuditEntry) { e.Apps = []domain.AppID{"crm", "crm"} },
		"unknown actor":           func(e *domain.AuditEntry) { e.Actor = "member" },
		"hub with a token":        func(e *domain.AuditEntry) { e.Actor = domain.AuditByHub },
		"operator without token":  func(e *domain.AuditEntry) { e.Token = "" },
		"operator with an app":    func(e *domain.AuditEntry) { e.App = "shop" },
		"app actor without app":   func(e *domain.AuditEntry) { e.Actor = domain.AuditByApp },
		"no time":                 func(e *domain.AuditEntry) { e.At = time.Time{} },
	}
	for name, change := range cases {
		e := ok
		change(&e)
		_, err := domain.SealAuditEntry(domain.EmptyAuditHead, e)
		var invalid *domain.InvalidAuditEntryError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: SealAuditEntry = %v, want an *InvalidAuditEntryError", name, err)
		}
	}
}

// chain seals n entries, one per minute.
func chain(t *testing.T, n int) []domain.AuditEntry {
	t.Helper()
	head := domain.EmptyAuditHead
	out := make([]domain.AuditEntry, 0, n)
	t0 := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	for i := range n {
		var random [domain.AuditRandomBytes]byte
		random[0] = byte(i)
		//nolint:gosec // G101: a made-up token id, not a credential
		e, err := domain.SealAuditEntry(head, domain.AuditEntry{
			ID:     domain.NewAuditID(t0.Add(time.Duration(i)*time.Minute), random),
			At:     t0.Add(time.Duration(i) * time.Minute),
			Actor:  domain.AuditByOperator,
			Token:  "tok_9c1e4be27a10c9d3",
			Apps:   []domain.AppID{"shop"},
			Action: domain.AuditTokenRevoked,
			Detail: fmt.Appendf(nil, `{"n":%d}`, i),
		})
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, e)
		head = domain.AuditHead{Seq: e.Seq, Hash: e.Hash}
	}
	return out
}

func verify(entries []domain.AuditEntry) domain.AuditVerification {
	var v domain.ChainVerifier
	for _, e := range entries {
		v.Add(e)
	}
	return v.Result()
}

func breaksOf(v domain.AuditVerification) []string {
	var out []string
	for _, b := range v.Breaks {
		s := fmt.Sprintf("%s@%d", b.Problem, b.Seq)
		if b.Problem == domain.AuditEntriesMissing {
			s += fmt.Sprintf("(%d-%d)", b.MissingFrom, b.MissingTo)
		}
		out = append(out, s)
	}
	return out
}

func TestChainVerifierIntact(t *testing.T) {
	t.Parallel()
	entries := chain(t, 5)
	got := verify(entries)
	if !got.Intact || got.Entries != 5 || got.Head == nil || got.Head.Seq != 5 || got.More != 0 || len(got.Breaks) != 0 {
		t.Errorf("verify(5 intact entries) = %+v", got)
	}
	empty := verify(nil)
	if !empty.Intact || empty.Entries != 0 || empty.Head != nil {
		t.Errorf("verify(no entries) = %+v, want intact with no head", empty)
	}
}

// TestChainVerifierEachColumn is the done-when case: changing any one
// stored field of entry 3 reports entry_changed at entry 3 and nothing
// else.
func TestChainVerifierEachColumn(t *testing.T) {
	t.Parallel()
	changes := map[string]func(e *domain.AuditEntry){
		"id":     func(e *domain.AuditEntry) { e.ID = "aud_01KBXC3M8N9P0Q1R2S3T4V5W6Y" },
		"at":     func(e *domain.AuditEntry) { e.At = e.At.Add(time.Millisecond) },
		"actor":  func(e *domain.AuditEntry) { e.Actor = domain.AuditByApp },
		"token":  func(e *domain.AuditEntry) { e.Token = "tok_0000000000000000" },
		"app":    func(e *domain.AuditEntry) { e.App = "shop" },
		"apps":   func(e *domain.AuditEntry) { e.Apps = []domain.AppID{"crm"} },
		"action": func(e *domain.AuditEntry) { e.Action = domain.AuditAppPaired },
		"detail": func(e *domain.AuditEntry) { e.Detail = []byte(`{"n":20}`) },
		"prev":   func(e *domain.AuditEntry) { e.Prev = domain.ZeroHash },
		"hash":   func(e *domain.AuditEntry) { e.Hash = strings.Repeat("a", 64) },
	}
	for column, change := range changes {
		entries := chain(t, 5)
		change(&entries[2])
		got := verify(entries)
		if diff := cmp.Diff([]string{"entry_changed@3"}, breaksOf(got)); diff != "" || got.Intact {
			t.Errorf("%s changed: breaks (-want +got):\n%s", column, diff)
		}
	}
}

func TestChainVerifierRewrittenWithHash(t *testing.T) {
	t.Parallel()
	entries := chain(t, 5)
	entries[2].Detail = []byte(`{"n":20}`)
	entries[2].Hash = domain.AuditHash(entries[2])
	if diff := cmp.Diff([]string{"link_broken@4"}, breaksOf(verify(entries))); diff != "" {
		t.Errorf("breaks (-want +got):\n%s", diff)
	}
}

func TestChainVerifierGaps(t *testing.T) {
	t.Parallel()
	entries := chain(t, 8)
	middle := append(append([]domain.AuditEntry{}, entries[:2]...), entries[4:]...)
	if diff := cmp.Diff([]string{"entries_missing@5(3-4)"}, breaksOf(verify(middle))); diff != "" {
		t.Errorf("a gap in the middle: breaks (-want +got):\n%s", diff)
	}
	start := entries[3:]
	if diff := cmp.Diff([]string{"entries_missing@4(1-3)"}, breaksOf(verify(start))); diff != "" {
		t.Errorf("a gap at the start: breaks (-want +got):\n%s", diff)
	}
	// One change, one break each: a gap and a later edit.
	both := append([]domain.AuditEntry{}, middle...)
	both[4].Detail = []byte(`{}`)
	if diff := cmp.Diff([]string{"entries_missing@5(3-4)", "entry_changed@7"}, breaksOf(verify(both))); diff != "" {
		t.Errorf("a gap and an edit: breaks (-want +got):\n%s", diff)
	}
}

func TestChainVerifierMore(t *testing.T) {
	t.Parallel()
	entries := chain(t, 130)
	for i := range entries {
		entries[i].Detail = []byte(`{"changed":true}`)
	}
	got := verify(entries)
	if len(got.Breaks) != domain.MaxAuditBreaks || got.More != 30 || got.Intact {
		t.Errorf("130 changed entries: %d breaks, more %d, intact %v; want 100, 30, false", len(got.Breaks), got.More, got.Intact)
	}
}
