// Package domain is the hub's model: apps, the manifest versions they publish,
// presence, and the typed errors the use cases return (ADR-0005 §2, §6); and
// principals, scopes, tokens and pairing codes, with the pure checks that
// authorise a request (ADR-0007).
//
// It is pure: no I/O, no clock, no randomness, no JSON tags and no SQL.
// Adapters map these types to their own wire and row types, and callers pass
// in the time and random bytes.
package domain

// AppID is an app's id, as its manifest declares it in "app".
type AppID string
