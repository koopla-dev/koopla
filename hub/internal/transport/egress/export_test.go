package egress

import "net"

// NewWithResolver returns a Client that resolves names with resolver, so
// tests can make a name resolve to any address.
func NewWithResolver(opts Options, resolver *net.Resolver) *Client {
	return newClient(opts, resolver)
}
