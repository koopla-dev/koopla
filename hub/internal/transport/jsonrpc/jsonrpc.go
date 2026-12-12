// Package jsonrpc sends the hub's calls to "http" apps: JSON-RPC 2.0 over
// HTTPS, as spec README §7 describes (ADR-0009 §4). It implements
// core.Caller.
//
// It checks only the protocol: the HTTP status and the response's size
// here, and the messages with transport/callmsg, which the WebSocket
// transport shares (ADR-0031 §6). Whether the params and the result match
// the app's manifest is core's job.
//
// It sends through transport/egress, which decides which URLs the hub may
// call (ADR-0019 §8).
//
// It signs every request with the hub's call key, as README §7
// "Authentication" describes (ADR-0009 §8), so the app can tell the call
// came from its hub.
package jsonrpc

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/callmsg"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/spec/callsig"
)

// MaxResponseBytes is the largest response body the hub reads: 1 MiB, the
// same limit as its own API's request bodies.
const MaxResponseBytes = callmsg.MaxBytes

// Options configure a Caller.
type Options struct {
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// Egress sends the requests and decides which URLs the hub may call.
	// Nil means egress.New with no options: http:// only to loopback.
	Egress *egress.Client
	// Key is the hub's call key, which signs every request. Send fails
	// without one.
	Key callsig.SecretKey
	// Now is the clock each attempt is signed at. Nil means time.Now.
	Now func() time.Time
}

// Caller sends calls to "http" apps. It is safe for concurrent use, and
// keeps connections open between calls.
type Caller struct {
	egress    *egress.Client
	userAgent string
	key       callsig.SecretKey
	now       func() time.Time
}

// New returns a Caller.
func New(opts Options) *Caller {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	out := opts.Egress
	if out == nil {
		out = egress.New(egress.Options{})
	}
	return &Caller{egress: out, userAgent: "koopla-hub/" + opts.Version, key: opts.Key, now: now}
}

// Send signs one attempt of a call and posts it to the app's URL, and
// returns its answer. It implements core.Caller: see there for what each
// error means. A request the hub builds that breaks call.schema.json, or
// that it can't sign, is a bug in the hub, and comes back as a plain error.
// An http app is reached by its signature, never a bearer token, so
// to.Bearer is ignored (ADR-0030 §6).
func (c *Caller) Send(ctx context.Context, endpoint domain.Endpoint, req domain.CallRequest) (domain.Answer, error) {
	to := endpoint.Transport
	if to.Kind != domain.TransportHTTP {
		return domain.Answer{}, fmt.Errorf("jsonrpc: the transport %q is not http", to.Kind)
	}
	body, err := callmsg.Request(req)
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
		return domain.Answer{}, fmt.Errorf("%w: %w", domain.ErrURLNotAllowed, err)
	}
	for name, values := range signed {
		httpReq.Header[name] = values
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	httpReq.Header.Set("User-Agent", c.userAgent)

	resp, err := c.egress.Do(httpReq)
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
	return callmsg.Answer(req.ID, resp.StatusCode, raw)
}
