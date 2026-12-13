package websocket_test

import (
	"sync"
	"testing"
	"time"

	ws "github.com/koopla-dev/koopla/hub/internal/transport/websocket"
)

// fakeClock is a ws.Clock that moves only when a test advances it. Each
// timer or ticker started, and each timer reset, sends on armed, so a test
// can wait for the adapter to have set its timers instead of sleeping.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
	armed  chan struct{}
}

var _ ws.Clock = (*fakeClock)(nil)

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC), armed: make(chan struct{}, 16)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) NewTimer(d time.Duration) ws.Timer { return c.start(d, 0) }

func (c *fakeClock) NewTicker(d time.Duration) ws.Ticker { return fakeTicker{c.start(d, d)} }

func (c *fakeClock) start(d, period time.Duration) *fakeTimer {
	c.mu.Lock()
	t := &fakeTimer{clock: c, c: make(chan time.Time, 1), deadline: c.now.Add(d), period: period, active: true}
	c.timers = append(c.timers, t)
	c.mu.Unlock()
	c.armed <- struct{}{}
	return t
}

// Advance moves the clock on and fires every timer and ticker that is due.
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	for _, t := range c.timers {
		if !t.active || t.deadline.After(c.now) {
			continue
		}
		select {
		case t.c <- c.now:
		default:
		}
		if t.period > 0 {
			t.deadline = c.now.Add(t.period)
		} else {
			t.active = false
		}
	}
}

// waitArmed waits until the adapter has started or reset n timers.
func (c *fakeClock) waitArmed(t *testing.T, n int) {
	t.Helper()
	for range n {
		select {
		case <-c.armed:
		case <-time.After(5 * time.Second):
			t.Fatal("the adapter didn't set its timers")
		}
	}
}

type fakeTimer struct {
	clock    *fakeClock
	c        chan time.Time
	deadline time.Time
	period   time.Duration // 0 for a timer
	active   bool
}

func (t *fakeTimer) C() <-chan time.Time { return t.c }

func (t *fakeTimer) Reset(d time.Duration) bool {
	t.clock.mu.Lock()
	was := t.active
	t.deadline, t.active = t.clock.now.Add(d), true
	t.clock.mu.Unlock()
	t.clock.armed <- struct{}{}
	return was
}

func (t *fakeTimer) Stop() bool {
	t.clock.mu.Lock()
	defer t.clock.mu.Unlock()
	was := t.active
	t.active = false
	return was
}

type fakeTicker struct{ *fakeTimer }

func (t fakeTicker) Stop() { t.fakeTimer.Stop() }
