package websocket

import "time"

// Clock is what times a session: when it opened and last heard a frame, the
// silence timer and the credential recheck. Tests give the Adapter a fake one
// so they need no real waits. The zero Options use the system clock.
type Clock interface {
	// Now must carry a monotonic reading, as time.Now does, so that Sub of
	// two readings is not moved by a wall clock step.
	Now() time.Time
	NewTimer(d time.Duration) Timer
	NewTicker(d time.Duration) Ticker
}

// Timer is a *time.Timer's methods the adapter uses.
type Timer interface {
	C() <-chan time.Time
	Reset(d time.Duration) bool
	Stop() bool
}

// Ticker is a *time.Ticker's methods the adapter uses.
type Ticker interface {
	C() <-chan time.Time
	Stop()
}

// systemClock is the Clock of real time.
type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

func (systemClock) NewTimer(d time.Duration) Timer { return systemTimer{time.NewTimer(d)} }

func (systemClock) NewTicker(d time.Duration) Ticker { return systemTicker{time.NewTicker(d)} }

type systemTimer struct{ *time.Timer }

func (t systemTimer) C() <-chan time.Time { return t.Timer.C }

type systemTicker struct{ *time.Ticker }

func (t systemTicker) C() <-chan time.Time { return t.Ticker.C }
