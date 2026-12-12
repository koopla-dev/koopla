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
	// LastSeen is the last contact, in UTC: a publish, a heartbeat, an
	// event or an answered call.
	LastSeen time.Time
	// FirstSeen is when the app's first manifest was published: the
	// earliest PublishedAt among its versions (ADR-0012 §3). Stores derive
	// it from the manifests; it is never written.
	FirstSeen time.Time
	// UnreachedAt is when the last attempt that didn't reach the app
	// started: one that was unreachable or timed out. It is zero when no
	// attempt ever missed it (ADR-0013 §5).
	UnreachedAt time.Time
	// Kind is the current manifest's transport kind. The store keeps it with
	// the app so the session hold can read it (ADR-0031 §4).
	Kind TransportKind
	// ConnectedAt is when the app's open WebSocket sessions began. It is
	// zero while it has none, and for apps of other kinds.
	ConnectedAt time.Time
}

// Unreachable reports whether the hub's last attempt to the app didn't reach
// it, and the hub hasn't heard from the app since that attempt started. The
// dispatcher holds the app's retries while it is (ADR-0013 §5).
func (a App) Unreachable() bool {
	return a.UnreachedAt.After(a.LastSeen)
}

// Disconnected reports whether the app is a websocket app with no session.
// The store holds all of its deliveries while it is, first attempts
// included, and only a session opening releases them (ADR-0031 §4).
func (a App) Disconnected() bool {
	return a.Kind == TransportWebSocket && a.ConnectedAt.IsZero()
}

// Online reports whether the app was seen less than PresenceTimeout before
// now, and for a websocket app also that it has a session (ADR-0031 §5).
// Presence is worked out when it is read, never stored.
func (a App) Online(now time.Time) bool {
	seen := now.Sub(a.LastSeen) < PresenceTimeout
	if a.Kind == TransportWebSocket {
		return !a.ConnectedAt.IsZero() && seen
	}
	return seen
}
