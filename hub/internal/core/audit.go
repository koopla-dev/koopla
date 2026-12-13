package core

import (
	"context"
	"fmt"
	"io"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TopicAudit means the audit log or its webhook changed: an entry was
// appended, the webhook's settings changed, or its progress moved
// (ADR-0019 §10).
const TopicAudit Topic = "audit"

// The audit log's reads, in pages (ADR-0019 §5 to §7).
const (
	// auditListPage is how many candidates List reads at a time.
	auditListPage = 500
	// auditScanPage is how many entries Verify and Export read at a time.
	auditScanPage = 1000
)

// appendAudit seals e onto the head of the log and appends it. Call it
// inside the Update that makes the change, after the change's own writes
// (ADR-0019 §4).
func appendAudit(ctx context.Context, tx Tx, e domain.AuditEntry) error {
	head, err := tx.AuditHead(ctx)
	if err != nil {
		return err
	}
	sealed, err := domain.SealAuditEntry(head, e)
	if err != nil {
		return err
	}
	return tx.AddAuditEntry(ctx, sealed)
}

// randomSource draws ids from a reader shared by concurrent use cases.
type randomSource struct {
	mu     sync.Mutex
	random io.Reader
}

func (s *randomSource) read(p []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := io.ReadFull(s.random, p); err != nil {
		return fmt.Errorf("read random bytes: %w", err)
	}
	return nil
}

// auditID draws the id of an audit entry made at now. Update may run its
// function again, so callers draw it before the Update.
func (s *randomSource) auditID(now time.Time) (domain.AuditID, error) {
	var b [domain.AuditRandomBytes]byte
	if err := s.read(b[:]); err != nil {
		return "", err
	}
	return domain.NewAuditID(now, b), nil
}

// Audit reads the audit log, verifies its chain, exports it, and keeps the
// webhook's settings (ADR-0019). Only the operator uses it. It is safe for
// concurrent use.
type Audit struct {
	store  Store
	feed   *Feed
	now    func() time.Time
	random randomSource
}

// NewAudit returns Audit on store, which publishes TopicAudit on feed after
// a change to the webhook's settings. now and random are as for NewAccess:
// random draws the ids of settings.changed entries.
func NewAudit(store Store, feed *Feed, now func() time.Time, random io.Reader) *Audit {
	return &Audit{store: store, feed: feed, now: now, random: randomSource{random: random}}
}

// List returns a page of the entries q's filter selects, newest first. It
// reads at most domain.AuditCandidates entries, so a page can be short and
// still have a Next.
func (a *Audit) List(ctx context.Context, who domain.Principal, q domain.AuditQuery) (domain.AuditPage, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.AuditPage{}, err
	}
	var out domain.AuditPage
	err := a.store.View(ctx, func(tx ReadTx) error {
		out = domain.AuditPage{Entries: []domain.AuditEntry{}}
		before, read := q.Before, 0
		for read < domain.AuditCandidates {
			n := min(auditListPage, domain.AuditCandidates-read)
			batch, err := tx.AuditEntriesBefore(ctx, before, n)
			if err != nil {
				return err
			}
			for _, e := range batch {
				read++
				before = e.Seq
				if !q.Filter.Matches(e) {
					continue
				}
				out.Entries = append(out.Entries, e)
				if len(out.Entries) == q.Limit {
					out.Next = olderThan(e.Seq)
					return nil
				}
			}
			if len(batch) < n {
				return nil // the log's first entry was read
			}
		}
		out.Next = olderThan(before)
		return nil
	})
	return out, err
}

// olderThan is the Next of a page whose last entry read was seq: 0 when
// nothing is older.
func olderThan(seq int64) int64 {
	if seq <= 1 {
		return 0
	}
	return seq
}

// Stats counts the entries made since a time, by actor.
func (a *Audit) Stats(ctx context.Context, who domain.Principal, since time.Time) (domain.AuditStats, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.AuditStats{}, err
	}
	out := domain.AuditStats{Since: since}
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		out.ByActor, err = tx.AuditCounts(ctx, since)
		return err
	})
	return out, err
}

// Verify checks the whole chain, oldest first, in one View. Its memory
// doesn't grow with the log (ADR-0019 §5).
func (a *Audit) Verify(ctx context.Context, who domain.Principal) (domain.AuditVerification, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.AuditVerification{}, err
	}
	var v domain.ChainVerifier
	err := a.store.View(ctx, func(tx ReadTx) error {
		v = domain.ChainVerifier{}
		var after int64
		for {
			batch, err := tx.AuditEntriesAfter(ctx, after, auditScanPage)
			if err != nil {
				return err
			}
			for _, e := range batch {
				v.Add(e)
				after = e.Seq
			}
			if len(batch) < auditScanPage {
				return nil
			}
		}
	})
	if err != nil {
		return domain.AuditVerification{}, err
	}
	return v.Result(), nil
}

// Export calls each with every entry filter selects, oldest first, up to
// the head when it was called. Entries never change, so reading pages in
// separate Views gives a consistent prefix without holding a transaction
// open while the client downloads (ADR-0019 §7). It stops at each's first
// error and returns it.
func (a *Audit) Export(ctx context.Context, who domain.Principal, filter domain.AuditFilter, each func(domain.AuditEntry) error) error {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return err
	}
	var head domain.AuditHead
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		head, err = tx.AuditHead(ctx)
		return err
	})
	if err != nil {
		return err
	}
	var after int64
	for after < head.Seq {
		var batch []domain.AuditEntry
		err := a.store.View(ctx, func(tx ReadTx) error {
			var err error
			batch, err = tx.AuditEntriesAfter(ctx, after, auditScanPage)
			return err
		})
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		for _, e := range batch {
			if e.Seq > head.Seq {
				return nil
			}
			after = e.Seq
			if !filter.Matches(e) {
				continue
			}
			if err := each(e); err != nil {
				return err
			}
		}
	}
	return nil
}

// WebhookStatus is the webhook with the log's head when it was read, from
// which its Behind follows.
type WebhookStatus struct {
	Webhook domain.AuditWebhook
	Head    domain.AuditHead
}

// Webhook returns the webhook's settings and progress.
func (a *Audit) Webhook(ctx context.Context, who domain.Principal) (WebhookStatus, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return WebhookStatus{}, err
	}
	var out WebhookStatus
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		if out.Webhook, err = tx.AuditWebhook(ctx); err != nil {
			return err
		}
		out.Head, err = tx.AuditHead(ctx)
		return err
	})
	return out, err
}

// SetWebhook changes the webhook's settings. A request that changes
// something writes a settings.changed entry in the same Update and
// publishes TopicAudit after the commit. Enabling the webhook, or changing
// its URL while enabled, starts it at that entry (ADR-0019 §8). A request
// that changes nothing writes nothing.
func (a *Audit) SetWebhook(ctx context.Context, who domain.Principal, req domain.AuditWebhookRequest) (WebhookStatus, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return WebhookStatus{}, err
	}
	now := a.now()
	id, err := a.random.auditID(now)
	if err != nil {
		return WebhookStatus{}, err
	}
	var (
		out     WebhookStatus
		changed bool
	)
	err = a.store.Update(ctx, func(tx Tx) error {
		before, err := tx.AuditWebhook(ctx)
		if err != nil {
			return err
		}
		head, err := tx.AuditHead(ctx)
		if err != nil {
			return err
		}
		after := before.Configure(req.URL, req.Enabled, head)
		out, changed = WebhookStatus{Webhook: before, Head: head}, !after.SameSettings(before)
		if !changed {
			return nil
		}
		entry, err := domain.NewWebhookChangedAuditEntry(id, now, who, before, after)
		if err != nil {
			return err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return err
		}
		if err := tx.PutAuditWebhook(ctx, after); err != nil {
			return err
		}
		out.Webhook = after
		out.Head, err = tx.AuditHead(ctx)
		return err
	})
	if err != nil {
		return WebhookStatus{}, err
	}
	if changed {
		a.feed.Publish(TopicAudit)
	}
	return out, nil
}
