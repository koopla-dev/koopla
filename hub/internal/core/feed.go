package core

import (
	"context"
	"slices"
	"sync"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Topic names what changed. Subscribers refetch what it names (ADR-0008 §3).
type Topic string

const (
	// TopicApps means the app list changed, by a publish or a presence flip.
	TopicApps Topic = "apps"
	// TopicHub means the hub's own health changed.
	TopicHub Topic = "hub"
	// TopicRules means the active rule set changed (ADR-0010 §6).
	TopicRules Topic = "rules"
	// TopicRuleDrafts means a draft was saved or discarded, or an apply
	// landed one (ADR-0026 §2).
	TopicRuleDrafts Topic = "rule-drafts"
	// TopicTraffic means the traffic may have changed: the Monitor publishes
	// it every check while there were calls in the last hour (ADR-0012 §2).
	TopicTraffic Topic = "traffic"
	// TopicTokens means the app token list changed: a pairing added a token,
	// one was revoked, or a token's lastUsedAt moved.
	TopicTokens Topic = "tokens"
	// TopicPairingCodes means a pairing code was created or used.
	TopicPairingCodes Topic = "pairing-codes"
	// TopicEventStats means the Events page's stats may have changed: the
	// Monitor publishes it with TopicTraffic, while there were calls or
	// events in the last hour (ADR-0015 §6).
	TopicEventStats Topic = "event-stats"
	// TopicMembers means a member or an invite was added, changed or
	// removed (ADR-0038 §8).
	TopicMembers Topic = "members"
	// TopicSettings means the hub's settings changed (ADR-0038 §8).
	TopicSettings Topic = "settings"
	// TopicNotifications means a notification channel changed, or its
	// deliveries' state did (ADR-0038 §8).
	TopicNotifications Topic = "notifications"
)

// maxPendingRows is how many activity rows a subscription holds before it
// drops them and has a gap instead (ADR-0015 §7).
const maxPendingRows = 1000

// Feed fans changes out to subscribers, in memory. Use cases publish after
// their transaction commits, never inside it.
//
// Publish never blocks: each subscription keeps a set of pending topics and a
// one-slot signal, so a slow subscriber delays only itself, and repeated
// changes to one topic reach it once.
//
// The feed also carries the Events feed's rows (ADR-0015 §7). Each
// subscription keeps its pending rows by event id, a newer copy replacing an
// older one, up to maxPendingRows. Past that it drops them and has a gap,
// so a stuck subscriber never holds more, and PublishActivity never blocks
// either.
type Feed struct {
	mu     sync.Mutex
	subs   map[*Subscription]struct{}
	closed bool
	// notify holds each in-process worker's one-slot signal, by topic.
	notify map[Topic][]chan struct{}
}

// NewFeed returns an open feed with no subscribers.
func NewFeed() *Feed {
	return &Feed{subs: map[*Subscription]struct{}{}, notify: map[Topic][]chan struct{}{}}
}

// Notify returns a one-slot signal for an in-process worker that fires
// whenever topic is published (ADR-0019 §8). It isn't a subscription: it
// doesn't count in Watched, so Activity doesn't start reading for it.
func (f *Feed) Notify(topic Topic) <-chan struct{} {
	ch := make(chan struct{}, 1)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notify[topic] = append(f.notify[topic], ch)
	return ch
}

// Subscription receives a feed's changes until its context ends or the feed
// closes.
type Subscription struct {
	ready chan struct{}
	done  chan struct{}

	mu      sync.Mutex
	pending map[Topic]struct{}
	// rows are the pending activity rows by event id, in order, the first
	// one published first.
	rows  map[domain.EventID]int
	order []domain.EventSummary
	gap   bool
}

// Subscribe starts a subscription that ends when ctx ends or the feed
// closes. A subscription to a closed feed is already done.
func (f *Feed) Subscribe(ctx context.Context) *Subscription {
	s := &Subscription{
		ready:   make(chan struct{}, 1),
		done:    make(chan struct{}),
		pending: map[Topic]struct{}{},
		rows:    map[domain.EventID]int{},
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		close(s.done)
		return s
	}
	f.subs[s] = struct{}{}
	context.AfterFunc(ctx, func() { f.unsubscribe(s) })
	return s
}

func (f *Feed) unsubscribe(s *Subscription) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.subs[s]; ok {
		delete(f.subs, s)
		close(s.done)
	}
}

// Publish tells every subscriber that topic changed.
func (f *Feed) Publish(topic Topic) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for s := range f.subs {
		s.add(topic)
	}
	for _, ch := range f.notify[topic] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// PublishActivity hands the rows of changed events to every subscriber.
func (f *Feed) PublishActivity(rows []domain.EventSummary) {
	if len(rows) == 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for s := range f.subs {
		s.addRows(rows)
	}
}

// PublishGap tells every subscriber that rows were dropped, so it refetches.
func (f *Feed) PublishGap() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for s := range f.subs {
		s.addGap()
	}
}

// Watched reports whether the feed has a subscriber.
func (f *Feed) Watched() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.subs) > 0
}

// Close ends every subscription. Later subscriptions are done at once, and
// later publishes reach nobody. Closing twice is fine.
func (f *Feed) Close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return
	}
	f.closed = true
	for s := range f.subs {
		close(s.done)
	}
	clear(f.subs)
}

func (s *Subscription) add(topic Topic) {
	s.mu.Lock()
	s.pending[topic] = struct{}{}
	s.mu.Unlock()
	s.signal()
}

func (s *Subscription) addRows(rows []domain.EventSummary) {
	s.mu.Lock()
	for _, r := range rows {
		i, ok := s.rows[r.ID]
		switch {
		case !ok:
			s.rows[r.ID] = len(s.order)
			s.order = append(s.order, r)
		case r.Changes() >= s.order[i].Changes():
			s.order[i] = r
		}
	}
	if len(s.order) > maxPendingRows {
		clear(s.rows)
		s.order, s.gap = nil, true
	}
	s.mu.Unlock()
	s.signal()
}

func (s *Subscription) addGap() {
	s.mu.Lock()
	clear(s.rows)
	s.order, s.gap = nil, true
	s.mu.Unlock()
	s.signal()
}

func (s *Subscription) signal() {
	select {
	case s.ready <- struct{}{}:
	default: // already signalled
	}
}

// Ready receives a value when topics or rows are pending. Take them, with
// Take and TakeActivity, after it fires.
func (s *Subscription) Ready() <-chan struct{} { return s.ready }

// Done is closed when the subscription ends.
func (s *Subscription) Done() <-chan struct{} { return s.done }

// Take returns the pending topics, sorted, and clears them.
func (s *Subscription) Take() []Topic {
	s.mu.Lock()
	defer s.mu.Unlock()
	topics := make([]Topic, 0, len(s.pending))
	for t := range s.pending {
		topics = append(topics, t)
	}
	clear(s.pending)
	slices.Sort(topics)
	return topics
}

// TakeActivity returns the pending rows, the first published first, and
// whether rows were dropped since the last take, and clears them. After a
// gap, the rows are those published since it.
func (s *Subscription) TakeActivity() (rows []domain.EventSummary, gap bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, gap = s.order, s.gap
	clear(s.rows)
	s.order, s.gap = nil, false
	return rows, gap
}
