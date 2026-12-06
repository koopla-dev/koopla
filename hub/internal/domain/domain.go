// Package domain is the hub's model: apps, the manifest versions they publish,
// presence, and the typed errors the use cases return (ADR-0005 §2, §6).
//
// It is pure: no I/O, no clock, no JSON tags and no SQL. Adapters map these
// types to their own wire and row types.
package domain

// AppID is an app's id, as its manifest declares it in "app".
type AppID string
