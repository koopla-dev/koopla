//go:build race

package core_test

// raceEnabled reports whether the race detector is on. It slows SQLite
// tenfold, so tests that run thousands of events through the hub run fewer.
const raceEnabled = true
