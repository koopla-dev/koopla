package core

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// AuditSender posts one entry to the audit webhook. transport/webhook
// implements it. It fails with a *domain.WebhookError, or with an error
// wrapping domain.ErrURLNotAllowed; core sets the deadline, so an error
// once ctx has ended is a timeout (ADR-0019 §8).
type AuditSender interface {
	Send(ctx context.Context, url string, e domain.AuditEntry) error
}

const (
	// AuditSendTimeout is how long the receiver has to answer one entry.
	AuditSendTimeout = 10 * time.Second
	// auditStreamInterval is how often Run looks for entries when nothing
	// wakes it: entries written by another process, such as
	// --reset-operator-token's, and retries that fall due.
	auditStreamInterval = 30 * time.Second
	// auditPublishInterval is the least time between two TopicAudit the
	// stream publishes for its own progress.
	auditPublishInterval = time.Second
)

// AuditStream sends every new entry to the audit webhook, in order, one at
// a time, at least once (ADR-0019 §8). It moves the webhook's progress only
// from the settings it read, so a change of settings while it sends makes
// it read them again and drop what it was doing.
type AuditStream struct {
	store  Store
	feed   *Feed
	sender AuditSender
	now    func() time.Time
	random randomSource
	log    *slog.Logger
	wake   <-chan struct{}

	// The retry of the entry that failed, held in memory: a restart
	// retries at once. Only Step reads and writes them.
	failing  streamPosition
	failures int
	retryAt  time.Time

	published   time.Time
	unpublished bool
}

// streamPosition names the entry being sent: the webhook's URL and the
// SentSeq it was read at.
type streamPosition struct {
	url  string
	from int64
}

// NewAuditStream returns a stream that reads the webhook and the log from
// store and sends entries with sender. It wakes when feed publishes
// TopicAudit. now is the hub's clock, and random draws the backoff's
// jitter. log gets one line per failed send, never with an entry.
func NewAuditStream(store Store, feed *Feed, sender AuditSender, now func() time.Time, random io.Reader, log *slog.Logger) *AuditStream {
	return &AuditStream{
		store: store, feed: feed, sender: sender, now: now, random: randomSource{random: random}, log: log,
		wake: feed.Notify(TopicAudit),
	}
}

// Run sends entries until ctx ends. A send in flight is cancelled, and its
// entry is sent again on the next start.
func (s *AuditStream) Run(ctx context.Context) {
	for ctx.Err() == nil {
		wait, err := s.Step(ctx)
		if err != nil && ctx.Err() == nil {
			s.log.Error("audit webhook: read or write the store", "error", err)
			wait = auditStreamInterval
		}
		if wait == 0 {
			continue
		}
		timer := time.NewTimer(min(wait, auditStreamInterval))
		select {
		case <-ctx.Done():
		case <-s.wake:
		case <-timer.C:
		}
		timer.Stop()
	}
}

// Step publishes TopicAudit if its progress is due to be shown, then sends
// the next entry if one is due. It returns how long to wait before the next
// step: 0 when another entry may be due at once.
func (s *AuditStream) Step(ctx context.Context) (time.Duration, error) {
	s.flush(false)
	var (
		hook  domain.AuditWebhook
		batch []domain.AuditEntry
	)
	err := s.store.View(ctx, func(tx ReadTx) error {
		var err error
		if hook, err = tx.AuditWebhook(ctx); err != nil || !hook.Enabled {
			return err
		}
		batch, err = tx.AuditEntriesAfter(ctx, hook.SentSeq, 1)
		return err
	})
	if err != nil {
		return 0, err
	}
	if !hook.Enabled || len(batch) == 0 {
		s.failures = 0
		return s.idle(), nil
	}
	at := streamPosition{url: hook.URL, from: hook.SentSeq}
	if at != s.failing {
		s.failing, s.failures = at, 0
	}
	now := s.now()
	if s.failures > 0 && now.Before(s.retryAt) {
		return s.retryAt.Sub(now), nil
	}

	e := batch[0]
	failure := s.send(ctx, hook.URL, e)
	if ctx.Err() != nil {
		return 0, ctx.Err()
	}
	now = s.now()
	var moved bool
	err = s.store.Update(ctx, func(tx Tx) error {
		var err error
		if failure == nil {
			moved, err = tx.MarkAuditSent(ctx, hook.URL, hook.SentSeq, e.Seq, now)
		} else {
			moved, err = tx.MarkAuditFailed(ctx, hook.URL, hook.SentSeq, now, *failure)
		}
		return err
	})
	if err != nil {
		return 0, err
	}
	if !moved {
		// The settings or the progress moved while sending: read again.
		s.failures = 0
		return 0, nil
	}
	s.flush(true)
	if failure == nil {
		s.failures = 0
		return 0, nil
	}
	s.failures++
	delay := domain.Backoff(s.failures, s.jitter())
	s.retryAt = now.Add(delay)
	s.log.Warn("audit webhook: send failed", "seq", e.Seq, "id", e.ID, "error", failure.Error(), "retry_in", delay)
	return delay, nil
}

// send posts e and returns why it failed, or nil.
func (s *AuditStream) send(ctx context.Context, url string, e domain.AuditEntry) *domain.WebhookError {
	sendCtx, cancel := context.WithTimeout(ctx, AuditSendTimeout)
	defer cancel()
	err := s.sender.Send(sendCtx, url, e)
	var failure *domain.WebhookError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &failure):
		return failure
	case errors.Is(err, domain.ErrURLNotAllowed):
		return &domain.WebhookError{Code: domain.WebhookURLNotAllowed}
	case sendCtx.Err() != nil:
		return &domain.WebhookError{Code: domain.WebhookTimeout}
	default:
		return &domain.WebhookError{Code: domain.WebhookUnreachable}
	}
}

// flush publishes TopicAudit for the stream's progress at most once every
// auditPublishInterval. moved records new progress to show.
func (s *AuditStream) flush(moved bool) {
	s.unpublished = s.unpublished || moved
	now := s.now()
	if !s.unpublished || now.Sub(s.published) < auditPublishInterval {
		return
	}
	s.feed.Publish(TopicAudit)
	s.published, s.unpublished = now, false
}

// idle is how long to wait with nothing to send: until progress is due to
// be shown, or the interval.
func (s *AuditStream) idle() time.Duration {
	if s.unpublished {
		return max(auditPublishInterval-s.now().Sub(s.published), time.Millisecond)
	}
	return auditStreamInterval
}

// jitter draws a number in [0, 1) for domain.Backoff. A failed read means
// no jitter.
func (s *AuditStream) jitter() float64 {
	var b [8]byte
	if err := s.random.read(b[:]); err != nil {
		return 0
	}
	return float64(binary.BigEndian.Uint64(b[:])>>11) / float64(uint64(1)<<53)
}
