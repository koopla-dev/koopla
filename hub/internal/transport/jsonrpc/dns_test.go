package jsonrpc_test

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
)

// fakeResolver resolves every name to addr, through a DNS server that runs
// on an in-memory connection. Go's resolver reads it as a TCP connection, so
// messages carry a two-byte length.
func fakeResolver(addr netip.Addr) *net.Resolver {
	return &net.Resolver{
		PreferGo: true,
		Dial: func(context.Context, string, string) (net.Conn, error) {
			client, server := net.Pipe()
			go serveDNS(server, addr)
			return client, nil
		},
	}
}

func serveDNS(conn net.Conn, addr netip.Addr) {
	defer func() { _ = conn.Close() }()
	for {
		var size [2]byte
		if _, err := io.ReadFull(conn, size[:]); err != nil {
			return
		}
		query := make([]byte, binary.BigEndian.Uint16(size[:]))
		if _, err := io.ReadFull(conn, query); err != nil {
			return
		}
		reply := dnsReply(query, addr)
		binary.BigEndian.PutUint16(size[:], uint16(len(reply))) //nolint:gosec // G115: a reply to one question is under 100 bytes
		if _, err := conn.Write(append(size[:], reply...)); err != nil {
			return
		}
	}
}

// dnsReply answers a query's one question with addr when the question asks
// for its type (A or AAAA), and with no records otherwise.
func dnsReply(query []byte, addr netip.Addr) []byte {
	end := 12
	for end < len(query) && query[end] != 0 {
		end += int(query[end]) + 1
	}
	end += 5 // the root label, then QTYPE and QCLASS
	if end > len(query) {
		return nil
	}
	qtype := binary.BigEndian.Uint16(query[end-4 : end-2])
	match := (qtype == 1 && addr.Is4()) || (qtype == 28 && addr.Is6())

	reply := append([]byte{}, query[:2]...) // the query's id
	reply = append(reply, 0x81, 0x80, 0, 1) // a response, recursion available; one question
	if match {
		reply = append(reply, 0, 1, 0, 0, 0, 0)
	} else {
		reply = append(reply, 0, 0, 0, 0, 0, 0)
	}
	reply = append(reply, query[12:end]...)
	if match {
		rdlength := byte(4)
		if addr.Is6() {
			rdlength = 16
		}
		reply = append(reply, 0xc0, 12) // the question's name
		reply = append(reply, query[end-4:end]...)
		reply = append(reply, 0, 0, 0, 60, 0, rdlength)
		reply = append(reply, addr.AsSlice()...)
	}
	return reply
}
