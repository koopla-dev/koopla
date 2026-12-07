// Package spec exposes the Koopla manifest and protocol contracts to Go code.
//
// The files are embedded at build time, so Go code reads the same bytes the
// npm package @koopla/spec ships. Nothing is copied or generated (ADR-0001 §2,
// ADR-0003 §4).
package spec

import (
	"embed"
	"io/fs"
)

// ManifestSchema is manifest.schema.json: the JSON Schema 2020-12 document
// every manifest must pass. Register it under its $id before compiling.
//
//go:embed manifest.schema.json
var ManifestSchema []byte

// ManifestMessages is manifest.messages.json: the plain messages for
// ManifestSchema. "patterns" has one for every pattern, keyed by the JSON
// Pointer of the subschema that holds it, such as "/properties/version".
// "lengths" says a minLength or maxLength limit, with "{limit}" where the
// limit goes. Both checkers read it, so a person never sees a regular
// expression and gets the same words in Go and TypeScript.
//
//go:embed manifest.messages.json
var ManifestMessages []byte

// CallSchema is call.schema.json: the JSON Schema for the JSON-RPC messages of
// one action call. It refers to ManifestSchema by $id, so register both.
//
//go:embed call.schema.json
var CallSchema []byte

// EventSchema is event.schema.json: the JSON Schema for the message an app
// sends to publish an event. It refers to ManifestSchema by $id.
//
//go:embed event.schema.json
var EventSchema []byte

// RuleSchema is rule.schema.json: the JSON Schema for a rule, which wires one
// app's event to another app's action. It refers to ManifestSchema by $id.
//
//go:embed rule.schema.json
var RuleSchema []byte

// HubAPISchema is hub-api.schema.json: the bodies of the hub's own API under
// /api/v1 and the messages of its live stream, one per entry in $defs.
//
//go:embed hub-api.schema.json
var HubAPISchema []byte

// ProblemCodes is problem-codes.json: every problem code a hub or an app's
// SDK sends over HTTP. "codes" maps each code to its "status" by sender,
// "hub" or "app" or both, and a one-line "summary". The hub's tests check
// every code it can send against it (ADR-0028 §6).
//
//go:embed problem-codes.json
var ProblemCodes []byte

//go:embed fixtures
var fixtures embed.FS

// Fixtures is the conformance fixture tree, rooted at spec/fixtures.
var Fixtures = mustSub(fixtures, "fixtures")

func mustSub(fsys fs.FS, dir string) fs.FS {
	sub, err := fs.Sub(fsys, dir)
	if err != nil {
		panic(err) // unreachable: dir is a literal embedded above
	}
	return sub
}
