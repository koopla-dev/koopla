package domain

import (
	"cmp"
	"errors"
	"fmt"
	"strings"
)

// ErrInvalidVersion is returned by ParseVersion for text that is not a
// semantic version.
var ErrInvalidVersion = errors.New("not a semantic version")

// Version is a semantic version (semver.org 2.0.0). Its identity is its exact
// text, build metadata included; Compare orders by precedence, which ignores
// build metadata.
type Version struct {
	text                string
	major, minor, patch string   // digits, no leading zero
	pre                 []string // dot-separated pre-release identifiers
}

// ParseVersion parses a semantic version such as "1.2.0-rc.1+build.5".
func ParseVersion(s string) (Version, error) {
	core, build, hasBuild := strings.Cut(s, "+")
	if hasBuild && !identifiers(build, false) {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	core, pre, hasPre := strings.Cut(core, "-")
	if hasPre && !identifiers(pre, true) {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 || !numeric(parts[0]) || !numeric(parts[1]) || !numeric(parts[2]) {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	v := Version{text: s, major: parts[0], minor: parts[1], patch: parts[2]}
	if hasPre {
		v.pre = strings.Split(pre, ".")
	}
	return v, nil
}

// String returns the version exactly as it was parsed.
func (v Version) String() string { return v.text }

// Compare returns -1, 0 or +1 as v has lower, equal or higher precedence than
// w (semver 2.0.0 §11). Versions that differ only in build metadata compare
// equal.
func (v Version) Compare(w Version) int {
	if c := cmp.Or(
		compareNumeric(v.major, w.major),
		compareNumeric(v.minor, w.minor),
		compareNumeric(v.patch, w.patch),
	); c != 0 {
		return c
	}
	switch {
	case len(v.pre) == 0 && len(w.pre) == 0:
		return 0
	case len(v.pre) == 0:
		return 1 // a release outranks its pre-releases
	case len(w.pre) == 0:
		return -1
	}
	for i := range min(len(v.pre), len(w.pre)) {
		if c := compareIdentifier(v.pre[i], w.pre[i]); c != 0 {
			return c
		}
	}
	return cmp.Compare(len(v.pre), len(w.pre))
}

// CompareMajor returns -1, 0 or +1 as v's major version is below, equal
// to or above w's.
func (v Version) CompareMajor(w Version) int { return compareNumeric(v.major, w.major) }

// NextMajor returns the first release of the next major version:
// 3.0.2 gives 4.0.0, and 0.4.1-rc.1 gives 1.0.0.
func (v Version) NextMajor() Version { return release(increment(v.major), "0", "0") }

// release returns the version major.minor.patch, with no pre-release or
// build part. Each part is digits without a leading zero.
func release(major, minor, patch string) Version {
	return Version{text: major + "." + minor + "." + patch, major: major, minor: minor, patch: patch}
}

// increment adds one to a digit string, of any length.
func increment(digits string) string {
	b := []byte(digits)
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] < '9' {
			b[i]++
			return string(b)
		}
		b[i] = '0'
	}
	return "1" + string(b)
}

func compareIdentifier(a, b string) int {
	an, bn := allDigits(a), allDigits(b)
	switch {
	case an && bn:
		return compareNumeric(a, b)
	case an:
		return -1 // numeric identifiers rank below alphanumeric ones
	case bn:
		return 1
	default:
		return strings.Compare(a, b)
	}
}

// compareNumeric compares two digit strings without leading zeros, of any
// length, so no version overflows an integer type.
func compareNumeric(a, b string) int {
	return cmp.Or(cmp.Compare(len(a), len(b)), strings.Compare(a, b))
}

// identifiers reports whether s is a non-empty dot-separated list of
// [0-9A-Za-z-] identifiers. Pre-release numeric identifiers must not have a
// leading zero.
func identifiers(s string, preRelease bool) bool {
	for id := range strings.SplitSeq(s, ".") {
		if id == "" || strings.ContainsFunc(id, func(r rune) bool {
			return (r < '0' || r > '9') && (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && r != '-'
		}) {
			return false
		}
		if preRelease && allDigits(id) && !numeric(id) {
			return false
		}
	}
	return true
}

func numeric(s string) bool {
	return allDigits(s) && (s == "0" || s[0] != '0')
}

func allDigits(s string) bool {
	return s != "" && !strings.ContainsFunc(s, func(r rune) bool { return r < '0' || r > '9' })
}
