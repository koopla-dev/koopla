// Package jsonpointer builds and resolves RFC 6901 JSON Pointers over values
// decoded from JSON into map[string]any, []any and scalars.
package jsonpointer

import (
	"strconv"
	"strings"
)

var (
	escaper   = strings.NewReplacer("~", "~0", "/", "~1")
	unescaper = strings.NewReplacer("~1", "/", "~0", "~")
)

// New builds a pointer from its reference tokens. No tokens is the root, "".
func New(tokens ...string) string {
	var b strings.Builder
	for _, tok := range tokens {
		b.WriteByte('/')
		b.WriteString(escaper.Replace(tok))
	}
	return b.String()
}

// Tokens splits a pointer into its unescaped reference tokens. It returns
// false if ptr is neither "" nor starts with "/".
func Tokens(ptr string) ([]string, bool) {
	if ptr == "" {
		return nil, true
	}
	rest, ok := strings.CutPrefix(ptr, "/")
	if !ok {
		return nil, false
	}
	tokens := strings.Split(rest, "/")
	for i, tok := range tokens {
		tokens[i] = unescaper.Replace(tok)
	}
	return tokens, true
}

// Resolve returns the value ptr names in doc.
func Resolve(doc any, ptr string) (any, bool) {
	tokens, ok := Tokens(ptr)
	if !ok {
		return nil, false
	}
	for _, tok := range tokens {
		switch v := doc.(type) {
		case map[string]any:
			if doc, ok = v[tok]; !ok {
				return nil, false
			}
		case []any:
			i, err := strconv.Atoi(tok)
			if err != nil || i < 0 || i >= len(v) || strconv.Itoa(i) != tok {
				return nil, false
			}
			doc = v[i]
		default:
			return nil, false
		}
	}
	return doc, true
}
