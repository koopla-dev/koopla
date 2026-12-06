package core_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
)

// waitReady fails the test unless the subscription signals within a second.
func waitReady(t *testing.T, sub *core.Subscription) {
	t.Helper()
	select {
	case <-sub.Ready():
	case <-time.After(time.Second):
		t.Fatal("the subscription was never signalled")
	}
}

func notReady(t *testing.T, sub *core.Subscription) {
	t.Helper()
	select {
	case <-sub.Ready():
		t.Fatal("the subscription was signalled with nothing published")
	default:
	}
}

func TestFeedCoalescesTopics(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	sub := feed.Subscribe(t.Context())

	feed.Publish(core.TopicApps)
	feed.Publish(core.TopicHub)
	feed.Publish(core.TopicApps)

	waitReady(t, sub)
	if diff := cmp.Diff([]core.Topic{core.TopicApps, core.TopicHub}, sub.Take()); diff != "" {
		t.Errorf("Take (-want +got):\n%s", diff)
	}
	notReady(t, sub)
	if got := sub.Take(); len(got) != 0 {
		t.Errorf("Take after taking = %v, want nothing", got)
	}
}

func TestFeedReachesEverySubscriber(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	a, b := feed.Subscribe(t.Context()), feed.Subscribe(t.Context())

	feed.Publish(core.TopicApps)

	for _, sub := range []*core.Subscription{a, b} {
		waitReady(t, sub)
		if diff := cmp.Diff([]core.Topic{core.TopicApps}, sub.Take()); diff != "" {
			t.Errorf("Take (-want +got):\n%s", diff)
		}
	}
}

func TestFeedPublishNeverBlocks(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	stuck := feed.Subscribe(t.Context()) // never reads
	live := feed.Subscribe(t.Context())

	done := make(chan struct{})
	go func() {
		for range 10_000 {
			feed.Publish(core.TopicApps)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Publish blocked on a subscriber that never reads")
	}
	waitReady(t, live)
	if diff := cmp.Diff([]core.Topic{core.TopicApps}, stuck.Take()); diff != "" {
		t.Errorf("the stuck subscriber's Take (-want +got):\n%s", diff)
	}
}

func TestFeedCloseEndsEverySubscription(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	subs := []*core.Subscription{feed.Subscribe(t.Context()), feed.Subscribe(t.Context())}

	feed.Close()
	feed.Close() // closing twice is fine

	for _, sub := range subs {
		select {
		case <-sub.Done():
		case <-time.After(time.Second):
			t.Fatal("Close did not end a subscription")
		}
	}
	late := feed.Subscribe(t.Context())
	select {
	case <-late.Done():
	default:
		t.Error("a subscription to a closed feed is not done")
	}
	feed.Publish(core.TopicApps) // publishing to a closed feed is fine
}

func TestFeedSubscriptionEndsWithItsContext(t *testing.T) {
	t.Parallel()
	feed := core.NewFeed()
	ctx, cancel := context.WithCancel(t.Context())
	sub := feed.Subscribe(ctx)
	other := feed.Subscribe(t.Context())

	cancel()
	select {
	case <-sub.Done():
	case <-time.After(time.Second):
		t.Fatal("cancelling the context did not end the subscription")
	}
	select {
	case <-other.Done():
		t.Error("cancelling one subscription ended another")
	default:
	}
}
