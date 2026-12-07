package mcptools

import (
	"fmt"
	"strings"
)

// maxName is the most characters an action or schema name has (README §2).
const maxName = 64

// ActionName writes a tool's name in snake_case, as README §7 says: "_"
// between a lower-case letter or digit and the capital after it, and before
// the last capital of a run followed by a lower-case letter; then lower case;
// then each run of characters outside a-z and 0-9 as one "_", trimmed from
// both ends. It returns false when the result is empty, starts with a digit
// or is longer than 64 characters.
func ActionName(tool string) (string, bool) {
	name, why := actionName(tool)
	return name, why == ""
}

// actionName is ActionName with the reason it refuses a name, or "".
func actionName(tool string) (name, why string) {
	name = snakeCase(tool)
	switch {
	case name == "":
		return "", fmt.Sprintf("%q has no letter or digit to name an action", tool)
	case isDigit(rune(name[0])):
		return "", fmt.Sprintf("%q becomes %q, which starts with a digit", tool, name)
	case len(name) > maxName:
		return "", fmt.Sprintf("%q becomes an action name longer than %d characters", tool, maxName)
	}
	return name, ""
}

func snakeCase(tool string) string {
	src := []rune(tool)
	var b strings.Builder
	for i, r := range src {
		if isUpper(r) && i > 0 {
			prev := src[i-1]
			nextLower := i+1 < len(src) && isLower(src[i+1])
			if isLower(prev) || isDigit(prev) || (isUpper(prev) && nextLower) {
				b.WriteByte('_')
			}
		}
		b.WriteRune(r)
	}

	var out strings.Builder
	gap := false
	for _, r := range b.String() {
		if isUpper(r) {
			r += 'a' - 'A'
		}
		if !isLower(r) && !isDigit(r) {
			gap = true
			continue
		}
		if gap && out.Len() > 0 {
			out.WriteByte('_')
		}
		gap = false
		out.WriteRune(r)
	}
	return out.String()
}

// schemaToken writes part of a schema name: every character outside
// A-Z, a-z, 0-9 and "_" as "_" (ADR-0025 §3.2).
func schemaToken(s string) string {
	return strings.Map(func(r rune) rune {
		if isUpper(r) || isLower(r) || isDigit(r) || r == '_' {
			return r
		}
		return '_'
	}, s)
}

func isUpper(r rune) bool { return 'A' <= r && r <= 'Z' }
func isLower(r rune) bool { return 'a' <= r && r <= 'z' }
func isDigit(r rune) bool { return '0' <= r && r <= '9' }
