package core

import (
	"sync"
	"time"
)

// The budget of failed pairing exchanges (ADR-0006 §4): 10 at most, and one
// more every 6 seconds, for the whole hub.
const (
	attemptBudget   = 10
	attemptInterval = 6 * time.Second
)

// attempts is a token bucket on the hub's clock. An exchange takes one
// attempt before it looks at the code and gives it back unless the code was
// unknown, used or expired. Taking first means concurrent exchanges can't
// overdraw the budget.
type attempts struct {
	mu        sync.Mutex
	available int
	// refilled is when available was last brought up to date.
	refilled time.Time
}

func newAttempts() *attempts {
	return &attempts{available: attemptBudget}
}

// take spends one attempt. When none is left it returns false and how long
// until the next one.
func (a *attempts) take(now time.Time) (retryAfter time.Duration, ok bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.refill(now)
	if a.available == 0 {
		return a.refilled.Add(attemptInterval).Sub(now), false
	}
	a.available--
	return 0, true
}

// giveBack returns an attempt that take spent.
func (a *attempts) giveBack() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.available = min(attemptBudget, a.available+1)
}

func (a *attempts) refill(now time.Time) {
	if a.available >= attemptBudget {
		a.refilled = now
		return
	}
	n := int(now.Sub(a.refilled) / attemptInterval)
	if n <= 0 {
		return
	}
	a.available = min(attemptBudget, a.available+n)
	if a.available == attemptBudget {
		a.refilled = now
	} else {
		a.refilled = a.refilled.Add(time.Duration(n) * attemptInterval)
	}
}
