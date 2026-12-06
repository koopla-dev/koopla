package core

import (
	"sync/atomic"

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
