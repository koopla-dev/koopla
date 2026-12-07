// Package domain is the hub's model: apps, the manifest versions they publish,
// presence, and the typed errors the use cases return (ADR-0005 §2, §6); and
// principals, scopes, tokens and pairing codes, with the pure checks that
// authorise a request (ADR-0007).
//
// It is pure: no I/O, no clock, no randomness, no JSON tags and no SQL.
// Adapters map these types to their own wire and row types, and callers pass
// in the time and random bytes.
package domain

import "regexp"

// AppID is an app's id, as its manifest declares it in "app".
type AppID string

// appIDPattern is the spec's appId: lowercase letters, digits and hyphens,
// starting with a letter.
var appIDPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

// Valid reports whether id follows the spec's appId: its pattern, and at
// most 63 characters.
func (id AppID) Valid() bool { return len(id) <= 63 && appIDPattern.MatchString(string(id)) }
