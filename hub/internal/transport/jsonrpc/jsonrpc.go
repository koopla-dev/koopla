// Package jsonrpc sends the hub's calls to "http" apps: JSON-RPC 2.0 over
// HTTPS, as spec README §7 describes (ADR-0009 §4). It implements
// core.Caller.
//
// It checks only the protocol: the request and the response against
// call.schema.json, the HTTP status, the response's id and size. Whether the
// params and the result match the app's manifest is core's job.
//
// It signs every request with the hub's call key, as README §7
// "Authentication" describes (ADR-0009 §8), so the app can tell the call
// came from its hub.
package jsonrpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/callsig"
	"github.com/koopla-dev/koopla/spec/validate"
)

// MaxResponseBytes is the largest response body the hub reads: 1 MiB, the
// same limit as its own API's request bodies.
const MaxResponseBytes = 1 << 20

// Options configure a Caller.
type Options struct {
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// AllowHTTP lets the hub call http:// URLs on any host. Without it,
	// http:// works only for loopback hosts (koopla-hub --allow-http-apps).
	AllowHTTP bool
	// Key is the hub's call key, which signs every request. Send fails
	// without one.
	Key callsig.SecretKey
	// Now is the clock each attempt is signed at. Nil means time.Now.
	Now func() time.Time
}

// Caller sends calls to "http" apps. It is safe for concurrent use, and
// keeps connections open between calls.
type Caller struct {
	allowHTTP bool
	userAgent string
	key       callsig.SecretKey
	now       func() time.Time
	// public calls https:// apps, and http:// apps when AllowHTTP is set.
	public *http.Client
	// loopback calls http:// apps on loopback hosts.
	loopback *http.Client
}

// New returns a Caller.
func New(opts Options) *Caller {
	return newCaller(opts, net.DefaultResolver)
}

func newCaller(opts Options, resolver *net.Resolver) *Caller {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Caller{
		allowHTTP: opts.AllowHTTP,
		userAgent: "koopla-hub/" + opts.Version,
		key:       opts.Key,
		now:       now,
		public:    newClient(resolver, publicAddr),
		loopback:  newClient(resolver, netip.Addr.IsLoopback),
	}
}

// newClient returns a client that connects only to addresses allowed
// accepts, and never follows redirects. The check runs on the resolved
// address as it is dialed, so DNS can't change the answer after the check.
func newClient(resolver *net.Resolver, allowed func(netip.Addr) bool) *http.Client {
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
			// No proxy: a proxy would dial the app's address unchecked.
			Proxy:                 nil,
			DialContext:           dialer.DialContext,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          100,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			ExpectContinueTimeout: time.Second,
		},
		// A redirect would send the call to a URL the manifest doesn't
		// name, so a 3xx is the answer.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// publicAddr refuses link-local, multicast and unspecified addresses, which
// include cloud metadata services at 169.254.169.254. Private ranges stay
// allowed: a self-hosted hub calls apps on its own network.
func publicAddr(a netip.Addr) bool {
	return !a.IsLinkLocalUnicast() && !a.IsLinkLocalMulticast() && !a.IsInterfaceLocalMulticast() &&
		!a.IsMulticast() && !a.IsUnspecified()
}

// Send signs one attempt of a call and posts it to the app's URL, and
// returns its answer. It implements core.Caller: see there for what each
// error means. A request the hub builds that breaks call.schema.json, or
// that it can't sign, is a bug in the hub, and comes back as a plain error.
func (c *Caller) Send(ctx context.Context, to domain.Transport, req domain.CallRequest) (domain.Answer, error) {
	if to.Kind != domain.TransportHTTP {
		return domain.Answer{}, fmt.Errorf("jsonrpc: the transport %q is not http", to.Kind)
	}
	client, err := c.client(to.URL)
	if err != nil {
		return domain.Answer{}, err
	}
	body, err := requestBody(req)
	if err != nil {
		return domain.Answer{}, err
	}
	// The app id is the endpoint id, so a call signed for one app fails at
	// another. Each attempt is signed again, at its own time.
	signed, err := callsig.Sign(c.key, string(req.App), string(req.ID), c.now(), body)
	if err != nil {
		return domain.Answer{}, fmt.Errorf("jsonrpc: sign the request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, to.URL, bytes.NewReader(body))
	if err != nil {
		return domain.Answer{}, fmt.Errorf("jsonrpc: %w", err)
	}
	for name, values := range signed {
		httpReq.Header[name] = values
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	httpReq.Header.Set("User-Agent", c.userAgent)

	resp, err := client.Do(httpReq)
	if err != nil {
		if errors.Is(err, domain.ErrURLNotAllowed) || ctx.Err() != nil {
			return domain.Answer{}, err
		}
		return domain.Answer{}, &domain.UnreachableError{Err: err}
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: resp.StatusCode}
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBytes+1))
	switch {
	case err != nil && ctx.Err() != nil:
		return domain.Answer{}, err
	case err != nil:
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: resp.StatusCode, Err: err}
	case len(raw) > MaxResponseBytes:
		return domain.Answer{}, &domain.BadResponseError{HTTPStatus: resp.StatusCode, Reason: "the response is larger than 1 MiB"}
	}
	return answer(req.ID, resp.StatusCode, raw)
}

// client picks the client for an app's URL, or refuses the URL.
func (c *Caller) client(rawURL string) (*http.Client, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", domain.ErrURLNotAllowed, err)
	}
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

// loopbackHost reports whether a URL's host names this machine. Names are
// checked again when they resolve.
func loopbackHost(host string) bool {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Unmap().IsLoopback()
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	return host == "localhost" || strings.HasSuffix(host, ".localhost")
}

// request is a call's JSON-RPC request (spec README §7). The fields are in
// the order of the spec's examples.
type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      domain.CallID   `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	Meta    requestMeta     `json:"meta"`
}

type requestMeta struct {
	Rule    string `json:"rule,omitempty"`
	Event   string `json:"event,omitempty"`
	Attempt int    `json:"attempt"`
}

// requestBody encodes the request and checks it with validate.Call.
func requestBody(req domain.CallRequest) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err := enc.Encode(request{
		JSONRPC: "2.0",
		ID:      req.ID,
		Method:  req.Action,
		Params:  req.Params,
		Meta:    requestMeta{Rule: req.Meta.Rule, Event: req.Meta.Event, Attempt: req.Meta.Attempt},
	})
	if err != nil {
		return nil, fmt.Errorf("jsonrpc: encode the request: %w", err)
	}
	body := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	if err := validate.Call(body); err != nil {
		return nil, fmt.Errorf("jsonrpc: the hub built a request that breaks call.schema.json: %w", err)
	}
	return body, nil
}

// response is the part of a JSON-RPC message the hub reads back.
type response struct {
	Method json.RawMessage `json:"method"`
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    json.Number     `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	} `json:"error"`
}

// answer reads a 200 response's body: a result or an error for the call id,
// or a *domain.BadResponseError.
func answer(id domain.CallID, status int, body []byte) (domain.Answer, error) {
	bad := func(reason string) error {
		return &domain.BadResponseError{HTTPStatus: status, Reason: reason, Body: body}
	}
	err := validate.Call(body)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		return domain.Answer{}, &domain.BadResponseError{HTTPStatus: status, Problems: invalid.Problems, Body: body}
	case errors.Is(err, validate.ErrNotJSON):
		return domain.Answer{}, &domain.BadResponseError{HTTPStatus: status, Reason: "the response is not JSON"}
	case err != nil:
		return domain.Answer{}, fmt.Errorf("jsonrpc: check the response: %w", err)
	}

	var msg response
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&msg); err != nil {
		return domain.Answer{}, bad("the response can't be read: " + err.Error())
	}
	if msg.Method != nil {
		return domain.Answer{}, bad("the app sent a request, not a response")
	}
	// The schema allows a null id only on an error, when the app couldn't
	// read the request's id.
	if string(msg.ID) != "null" {
		var got string
		if err := json.Unmarshal(msg.ID, &got); err != nil || got != string(id) {
			return domain.Answer{}, bad(fmt.Sprintf("the response's id %s is not the call's id %q", msg.ID, id))
		}
	}

	out := domain.Answer{HTTPStatus: status, Body: body}
	if msg.Error == nil {
		out.Result = msg.Result
		return out, nil
	}
	code, ok := errorCode(msg.Error.Code)
	if !ok {
		return domain.Answer{}, bad(fmt.Sprintf("the error code %s is out of range", msg.Error.Code))
	}
	out.Error = &domain.AppError{Code: code, Message: msg.Error.Message, Data: msg.Error.Data}
	return out, nil
}

// errorCode reads an integer error code, which JSON may write as 4009,
// 4009.0 or 4.009e3.
func errorCode(n json.Number) (int, bool) {
	if i, err := strconv.ParseInt(string(n), 10, 0); err == nil {
		return int(i), true
	}
	f, err := n.Float64()
	if err != nil || f != math.Trunc(f) || f < math.MinInt32 || f > math.MaxInt32 {
		return 0, false
	}
	return int(f), true
}
