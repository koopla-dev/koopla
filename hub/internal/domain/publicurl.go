package domain

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// The hub's address for browsers (ADR-0034 §3), parsed with strings alone:
// domain imports no net package (ADR-0001 §2).

// ParsePublicURL checks a --public-url and returns its redirect URI
// (ADR-0034 §3): an absolute https:// URL, or http:// with a loopback host
// (127.0.0.0/8, [::1] or localhost), with no user info, query or fragment.
// A path is kept, and a trailing / is dropped. It fails with an
// *InvalidPublicURLError.
func ParsePublicURL(raw string) (RedirectURI, error) {
	fail := func(reason string) (RedirectURI, error) {
		return RedirectURI{}, &InvalidPublicURLError{URL: raw, Reason: reason}
	}
	scheme, rest, ok := strings.Cut(raw, "://")
	authority, path := rest, ""
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		authority, path = rest[:i], rest[i:]
	}
	host, port, hostOK := splitHost(authority)
	switch {
	case !ok || scheme == "" || authority == "" || strings.ContainsFunc(raw, notURLRune):
		return fail("it must be an absolute URL, such as https://hub.example.com")
	case strings.Contains(authority, "@"):
		return fail("it must not have user info")
	case strings.Contains(path, "?"):
		return fail("it must not have a query")
	case strings.Contains(path, "#"):
		return fail("it must not have a fragment")
	case !hostOK || host == "" || (port != "" && !digits(port)):
		return fail("it must be an absolute URL, such as https://hub.example.com")
	}
	scheme = strings.ToLower(scheme)
	switch scheme {
	case "https":
	case "http":
		if !LoopbackHost(host) {
			return fail("an http:// address must be on loopback (127.0.0.1, [::1] or localhost); use https:// otherwise")
		}
	default:
		return fail("it must start with https://, or http:// on loopback")
	}
	return RedirectURI{uri: scheme + "://" + strings.ToLower(authority) + strings.TrimRight(path, "/") + CallbackPath}, nil
}

// errNoPort is a --listen address without a port.
var errNoPort = errors.New("missing port in address")

// DefaultPublicURL is --public-url's default for a hub listening on listen
// (ADR-0034 §3): http://127.0.0.1:<port>, or http://[::1]:<port> when
// listen's host is ::1.
func DefaultPublicURL(listen string) (string, error) {
	host, port, ok := splitHost(listen)
	if !ok || port == "" {
		return "", fmt.Errorf("--listen %q: %w", listen, errNoPort)
	}
	if host == "::1" {
		return "http://[::1]:" + port, nil
	}
	return "http://127.0.0.1:" + port, nil
}

// String returns the redirect URI.
func (r RedirectURI) String() string { return r.uri }

// PublicURL returns the public URL the redirect URI was made from: the
// address browsers reach the hub at, with no trailing slash. The hub builds
// the links it sends people from it (ADR-0037 §3).
func (r RedirectURI) PublicURL() string { return strings.TrimSuffix(r.uri, CallbackPath) }

// Loopback reports whether the redirect URI is a loopback http:// one, for
// which the hub registers as a native application (RFC 8252).
func (r RedirectURI) Loopback() bool {
	rest, ok := strings.CutPrefix(r.uri, "http://")
	if !ok {
		return false
	}
	if i := strings.Index(rest, "/"); i >= 0 {
		rest = rest[:i]
	}
	host, _, ok := splitHost(rest)
	return ok && LoopbackHost(host)
}

// LoopbackHost reports whether host is localhost or a loopback IP literal:
// an IPv4 address in 127.0.0.0/8, or ::1, with or without brackets.
func LoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	if inner, ok := strings.CutPrefix(host, "["); ok {
		host, ok = strings.CutSuffix(inner, "]")
		if !ok {
			return false
		}
		return ipv6Loopback(host)
	}
	if strings.Contains(host, ":") {
		return ipv6Loopback(host)
	}
	return ipv4Loopback(host)
}

// splitHost splits an authority "host[:port]", where an IPv6 host is in
// brackets, into the host without brackets and the port, "" when it has
// none.
func splitHost(authority string) (host, port string, ok bool) {
	if inner, isV6 := strings.CutPrefix(authority, "["); isV6 {
		host, after, closed := strings.Cut(inner, "]")
		if !closed {
			return "", "", false
		}
		if after == "" {
			return host, "", true
		}
		port, hasPort := strings.CutPrefix(after, ":")
		return host, port, hasPort
	}
	if strings.Count(authority, ":") > 1 {
		return "", "", false
	}
	host, port, _ = strings.Cut(authority, ":")
	return host, port, true
}

// ipv4Loopback reports whether s is a dotted-quad IPv4 address in
// 127.0.0.0/8.
func ipv4Loopback(s string) bool {
	parts := strings.Split(s, ".")
	if len(parts) != 4 {
		return false
	}
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || !digits(p) || n > 255 || (len(p) > 1 && p[0] == '0') {
			return false
		}
	}
	return parts[0] == "127"
}

// ipv6Loopback reports whether s is ::1 in any of its spellings, such as
// 0:0:0:0:0:0:0:1.
func ipv6Loopback(s string) bool {
	head, tail, compressed := strings.Cut(s, "::")
	if compressed && strings.Contains(tail, "::") {
		return false
	}
	groups := func(part string) ([]uint64, bool) {
		if part == "" {
			return nil, true
		}
		var out []uint64
		for g := range strings.SplitSeq(part, ":") {
			n, err := strconv.ParseUint(g, 16, 16)
			if err != nil || g == "" || len(g) > 4 {
				return nil, false
			}
			out = append(out, n)
		}
		return out, true
	}
	front, ok1 := groups(head)
	back, ok2 := groups(tail)
	n := len(front) + len(back)
	if !ok1 || !ok2 || (compressed && n > 7) || (!compressed && n != 8) {
		return false
	}
	all := append(append(front, make([]uint64, 8-n)...), back...)
	for _, g := range all[:7] {
		if g != 0 {
			return false
		}
	}
	return all[7] == 1
}

// digits reports whether s is one or more ASCII digits.
func digits(s string) bool {
	return s != "" && !strings.ContainsFunc(s, func(r rune) bool { return r < '0' || r > '9' })
}

// notURLRune reports whether r can't appear in a URL as it is: a space or
// a control character.
func notURLRune(r rune) bool { return r <= ' ' || r == 0x7f }
