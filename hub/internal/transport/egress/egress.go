// Package egress is how the hub reaches out over HTTP: to apps' JSON-RPC
// endpoints (transport/jsonrpc) and to the audit webhook
// (transport/webhook), with one set of address rules so the two can't drift
// (ADR-0009 §4, ADR-0019 §8).
//
// It checks each resolved address as it dials, so DNS can't change the
// answer after the check. It refuses link-local, multicast and unspecified
// addresses, allows http:// only to loopback unless AllowHTTP is set, uses
// no proxy and follows no redirects. It implements no port.
package egress

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Options configure a Client.
type Options struct {
	// AllowHTTP lets the hub reach http:// URLs on any host. Without it,
	// http:// works only for loopback hosts (koopla-hub --allow-http-apps).
	AllowHTTP bool
}

// Client sends the hub's outbound requests. It is safe for concurrent use,
// and keeps connections open between requests.
type Client struct {
	allowHTTP bool
	// public reaches https:// URLs, and http:// URLs when AllowHTTP is set.
	public *http.Client
	// loopback reaches http:// URLs on loopback hosts.
	loopback *http.Client
}

// New returns a Client.
func New(opts Options) *Client {
	return newClient(opts, net.DefaultResolver)
}

func newClient(opts Options, resolver *net.Resolver) *Client {
	return &Client{
		allowHTTP: opts.AllowHTTP,
		public:    httpClient(resolver, publicAddr),
		loopback:  httpClient(resolver, netip.Addr.IsLoopback),
	}
}

// Do sends req and returns its response, as http.Client.Do does. A URL the
// hub may not reach fails with an error wrapping domain.ErrURLNotAllowed:
// before anything is sent for its scheme and host, or when it is dialed for
// the address its host resolves to. A 3xx is returned as the response, not
// followed.
func (c *Client) Do(req *http.Request) (*http.Response, error) {
	client, err := c.clientFor(req)
	if err != nil {
		return nil, err
	}
	return client.Do(req) //nolint:gosec // G704: this is where outbound URLs are checked: the scheme and host above, each address as it is dialed
}

// For returns the client that may reach u, for a library that sends its
// own requests, such as a WebSocket dial: it checks u's scheme and host as
// Do does, and each address as it is dialed. It fails with an error
// wrapping domain.ErrURLNotAllowed.
func (c *Client) For(u *url.URL) (*http.Client, error) {
	return c.clientFor(&http.Request{URL: u})
}

// clientFor picks the client for a request's URL, or refuses the URL.
func (c *Client) clientFor(req *http.Request) (*http.Client, error) {
	u := req.URL
	switch {
	case u.Scheme == "https" || (u.Scheme == "http" && c.allowHTTP):
		return c.public, nil
	case u.Scheme == "http" && loopbackHost(u.Hostname()):
		return c.loopback, nil
	case u.Scheme == "http":
		return nil, fmt.Errorf("%w: http:// to %s needs koopla-hub --allow-http-apps", domain.ErrURLNotAllowed, u.Hostname())
	default:
		return nil, fmt.Errorf("%w: the scheme %q", domain.ErrURLNotAllowed, u.Scheme)
	}
}

// httpClient returns a client that connects only to addresses allowed
// accepts, and never follows redirects.
func httpClient(resolver *net.Resolver, allowed func(netip.Addr) bool) *http.Client {
	dialer := &net.Dialer{
		Timeout:  30 * time.Second,
		Resolver: resolver,
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil || !allowed(ap.Addr().Unmap()) {
				return fmt.Errorf("%w: the address %s", domain.ErrURLNotAllowed, address)
			}
			return nil
		},
	}
	return &http.Client{
		Transport: &http.Transport{
			// No proxy: a proxy would dial the URL's address unchecked.
			Proxy:                 nil,
			DialContext:           dialer.DialContext,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          100,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			ExpectContinueTimeout: time.Second,
		},
		// A redirect would send the request to a URL nobody configured, so
		// a 3xx is the answer.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// publicAddr refuses link-local, multicast and unspecified addresses, which
// include cloud metadata services at 169.254.169.254. Private ranges stay
// allowed: a self-hosted hub reaches apps on its own network.
func publicAddr(a netip.Addr) bool {
	return !a.IsLinkLocalUnicast() && !a.IsLinkLocalMulticast() && !a.IsInterfaceLocalMulticast() &&
		!a.IsMulticast() && !a.IsUnspecified()
}

// loopbackHost reports whether a URL's host names this machine. Names are
// checked again when they resolve.
func loopbackHost(host string) bool {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap().IsLoopback()
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	return host == "localhost" || strings.HasSuffix(host, ".localhost")
}
