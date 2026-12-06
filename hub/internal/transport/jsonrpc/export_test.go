package jsonrpc

import "net"

// NewWithResolver returns a Caller that resolves names with resolver, so
// tests can make a name resolve to any address.
func NewWithResolver(opts Options, resolver *net.Resolver) *Caller {
	return newCaller(opts, resolver)
}
