package oauth

import "time"

// NewWithTimeout returns Servers whose operations get timeout instead of
// Timeout, so a test of the limit runs fast.
func NewWithTimeout(opts Options, timeout time.Duration) *Servers {
	return newServers(opts, timeout)
}
