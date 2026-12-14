package core

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// CountCompiles counts the contracts c compiles from now on. Call it before
// c is used.
func CountCompiles(c *Calls) *atomic.Int64 {
	var n atomic.Int64
	compile := c.contracts.compile
	c.contracts.compile = func(m domain.Manifest) (*domain.Contract, error) {
		n.Add(1)
		return compile(m)
	}
	return &n
}

// MCPListTimeout returns how long m waits for a tool list.
func MCPListTimeout(m *MCP) time.Duration { return m.listTimeout }

// SetMCPListTimeout shortens how long m waits for a tool list. Call it
// before m is used.
func SetMCPListTimeout(m *MCP, d time.Duration) { m.listTimeout = d }

// RunMCPWatch runs w with each round after the first on a receive from
// tick, in place of its ticker.
func RunMCPWatch(ctx context.Context, w *MCPWatch, tick <-chan time.Time) { w.run(ctx, tick) }

// RefresherRound runs one round of r now, and returns how long r would
// wait before the next.
func RefresherRound(ctx context.Context, r *Refresher) time.Duration { return r.round(ctx) }

// DrainNotifications sends what is due on every channel now, as each of
// Run's loops does before it waits, and returns when that is done.
func DrainNotifications(ctx context.Context, n *Notifications) {
	for _, channel := range domain.Channels() {
		n.drain(ctx, channel)
	}
}
