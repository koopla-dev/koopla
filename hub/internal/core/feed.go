package core

import (
	"context"
	"slices"
	"sync"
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
	// TopicTraffic means the traffic may have changed: the Monitor publishes
	// it every check while there were calls in the last hour (ADR-0012 §2).
	TopicTraffic Topic = "traffic"
	// TopicTokens means the app token list changed: a pairing added a token,
	// one was revoked, or a token's lastUsedAt moved.
	TopicTokens Topic = "tokens"
	// TopicPairingCodes means a pairing code was created or used.
	TopicPairingCodes Topic = "pairing-codes"
)

// Feed fans changes out to subscribers, in memory. Use cases publish after
// their transaction commits, never inside it.
//
// Publish never blocks: each subscription keeps a set of pending topics and a
// one-slot signal, so a slow subscriber delays only itself, and repeated
// changes to one topic reach it once.
type Feed struct {
	mu     sync.Mutex
	subs   map[*Subscription]struct{}
	closed bool
}

// NewFeed returns an open feed with no subscribers.
func NewFeed() *Feed {
	return &Feed{subs: map[*Subscription]struct{}{}}
}

// Subscription receives a feed's changes until its context ends or the feed
// closes.
type Subscription struct {
	ready chan struct{}
	done  chan struct{}

	mu      sync.Mutex
	pending map[Topic]struct{}
}

// Subscribe starts a subscription that ends when ctx ends or the feed
// closes. A subscription to a closed feed is already done.
func (f *Feed) Subscribe(ctx context.Context) *Subscription {
	s := &Subscription{
		ready:   make(chan struct{}, 1),
		done:    make(chan struct{}),
		pending: map[Topic]struct{}{},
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
	select {
	case s.ready <- struct{}{}:
	default: // already signalled
	}
}

// Ready receives a value when topics are pending. Take them after it fires.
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
