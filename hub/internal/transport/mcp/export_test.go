package mcp

import (
	"context"
	"time"
)

// SetTiming replaces the adapter's clock, its restart sleeps, how long a
// stopping server gets at each step, and the list_changed debounce, so
// tests don't wait real seconds. A nil now or sleep keeps the real one.
// Call it before Run.
func SetTiming(a *Adapter, now func() time.Time, sleep func(context.Context, time.Duration) error, stopGrace, debounce time.Duration) {
	if now != nil {
		a.timing.now = now
	}
	if sleep != nil {
		a.timing.sleep = sleep
	}
	a.timing.stopGrace, a.timing.debounce = stopGrace, debounce
}

// Environment is environment, for its own tests.
var Environment = environment
