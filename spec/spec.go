// Package spec exposes the Koopla manifest and protocol contracts to Go code.
//
// The files are embedded at build time, so Go code reads the same bytes the
// npm package @koopla/spec ships. Nothing is copied or generated (ADR-0001 §2).
package spec

import (
	"embed"
	"io/fs"
)

//go:embed fixtures
var fixtures embed.FS

// Fixtures is the conformance fixture tree, rooted at spec/fixtures.
var Fixtures fs.FS = mustSub(fixtures, "fixtures")

func mustSub(fsys fs.FS, dir string) fs.FS {
	sub, err := fs.Sub(fsys, dir)
	if err != nil {
		panic(err) // unreachable: dir is a literal embedded above
	}
	return sub
}
