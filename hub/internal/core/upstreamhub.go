package core

import (
	"net"
	"net/url"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The team hub's address, as a local hub checks and names it (ADR-0035 §8).
// Here rather than in domain, which parses no URLs.

// parseUpstreamHub checks a team hub's address and returns its origin:
// https://, or http:// on a loopback host, so the link's token never crosses
// a network in the clear (ADR-0035 §8). A path, query or fragment other
// than "/" is refused. It fails with a *domain.InvalidUpstreamRequestError at
// /hub.
func parseUpstreamHub(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", domain.InvalidUpstreamHub("must be an http:// or https:// address with no path")
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !loopbackHost(u.Hostname()) {
			return "", domain.InvalidUpstreamHub("http:// is only allowed for a team hub on this machine")
		}
	default:
		return "", domain.InvalidUpstreamHub("must be an http:// or https:// address with no path")
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

// loopbackHost reports whether host names this machine: localhost or a
// loopback address.
func loopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
