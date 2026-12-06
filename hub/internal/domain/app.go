package domain

import "time"

// PresenceTimeout is how long an app stays online after it was last seen.
// SDKs send a heartbeat every 30 seconds, so an app is offline after three
// missed ones (ADR-0005 §2).
const PresenceTimeout = 90 * time.Second

// App is an app the hub has seen publish a manifest.
type App struct {
	ID AppID
	// Current is the version the app published last, which is not always
	// the highest: an app that rolls back serves the older version.
	Current Version
	// LastSeen is the last publish or heartbeat, in UTC.
	LastSeen time.Time
}

// Online reports whether the app was seen less than PresenceTimeout before
// now. Presence is worked out when it is read, never stored.
func (a App) Online(now time.Time) bool {
	return now.Sub(a.LastSeen) < PresenceTimeout
}
