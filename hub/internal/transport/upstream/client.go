// Package upstream is a local hub's client of the team hub it is linked to
// (ADR-0035 §5): it exchanges link codes, publishes linked contracts,
// forwards events and revokes the link over the team hub's API, and opens
// the linked apps' sessions as a websocket app does (ADR-0031). It
// implements core.UpstreamClient.
//
// Every request goes through transport/egress. Its errors are the port's:
// a *domain.UpstreamUnreachableError, with its cause in the words of
// design/specs/cli-link.md §2.1, or a *domain.UpstreamProblemError.
package upstream

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// The limits of ADR-0035 §5 and ADR-0031 §2.
const (
	// DefaultTimeout is how long a request waits for the team hub's answer.
	DefaultTimeout = 10 * time.Second
	// DefaultPingEvery is how often a session pings the team hub, and
	// DefaultPongWithin how long it waits for the answer before it drops
	// the session.
	DefaultPingEvery  = 30 * time.Second
	DefaultPongWithin = 10 * time.Second
	// maxBody is the most of an answer the client reads.
	maxBody = 1 << 20
)

// Options configure a Client. The zero durations are the defaults.
type Options struct {
	Egress *egress.Client
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// Log gets one Warn line per relayed answer the session couldn't send.
	// Nil means slog.Default.
	Log        *slog.Logger
	Timeout    time.Duration
	PingEvery  time.Duration
	PongWithin time.Duration
}

// Client is core.UpstreamClient over HTTPS and WebSocket. It is safe for
// concurrent use.
type Client struct {
	egress     *egress.Client
	userAgent  string
	log        *slog.Logger
	timeout    time.Duration
	pingEvery  time.Duration
	pongWithin time.Duration
}

var _ core.UpstreamClient = (*Client)(nil)

// New returns a Client.
func New(opts Options) *Client {
	c := &Client{
		egress: opts.Egress, userAgent: "koopla-hub/" + opts.Version, log: opts.Log,
		timeout: opts.Timeout, pingEvery: opts.PingEvery, pongWithin: opts.PongWithin,
	}
	if c.log == nil {
		c.log = slog.Default()
	}
	if c.timeout == 0 {
		c.timeout = DefaultTimeout
	}
	if c.pingEvery == 0 {
		c.pingEvery = DefaultPingEvery
	}
	if c.pongWithin == 0 {
		c.pongWithin = DefaultPongWithin
	}
	return c
}

// Link exchanges a link code at hub. A hub without POST /api/v1/links
// answers 404 or 405 to it: it is older than links.
func (c *Client) Link(ctx context.Context, hub, code string) (core.UpstreamCredential, error) {
	body, err := json.Marshal(map[string]string{"code": code})
	if err != nil {
		return core.UpstreamCredential{}, err
	}
	var created struct {
		Secret string `json:"secret"`
		Link   struct {
			Name    string `json:"name"`
			TokenID string `json:"tokenId"`
		} `json:"link"`
	}
	err = c.do(ctx, hub, http.MethodPost, "/api/v1/links", "", body, nil, &created)
	var problem *domain.UpstreamProblemError
	if errors.As(err, &problem) && (problem.Status == http.StatusNotFound || problem.Status == http.StatusMethodNotAllowed) {
		return core.UpstreamCredential{}, domain.ErrUpstreamUnsupported
	}
	if err != nil {
		return core.UpstreamCredential{}, err
	}
	link, err := domain.ParseLinkName(created.Link.Name)
	if err != nil || created.Secret == "" || created.Link.TokenID == "" {
		return core.UpstreamCredential{}, &domain.UpstreamUnreachableError{
			Cause: domain.UpstreamError{Code: domain.UpstreamRefused, Detail: domain.UpstreamHost(hub) + " answered a link this hub can't read"},
			Err:   errors.Join(errors.New("upstream: the link's answer is incomplete"), err),
		}
	}
	return core.UpstreamCredential{Secret: domain.Secret(created.Secret), Link: link, Token: domain.TokenID(created.Link.TokenID)}, nil
}

// Publish publishes a linked manifest.
func (c *Client) Publish(ctx context.Context, hub string, secret domain.Secret, manifest []byte) error {
	return c.do(ctx, hub, http.MethodPost, "/api/v1/manifests", secret, manifest, nil, nil)
}

// Forward publishes a shared app's event under its linked id.
func (c *Client) Forward(ctx context.Context, hub string, secret domain.Secret, app domain.AppID, message []byte, key string) error {
	return c.do(ctx, hub, http.MethodPost, "/api/v1/apps/"+url.PathEscape(string(app))+"/events", secret, message,
		http.Header{"Idempotency-Key": {key}}, nil)
}

// Revoke revokes the link with its own token.
func (c *Client) Revoke(ctx context.Context, hub string, secret domain.Secret, link domain.LinkName) error {
	return c.do(ctx, hub, http.MethodDelete, "/api/v1/links/"+url.PathEscape(string(link)), secret, nil, nil, nil)
}

// do sends one request to the team hub and decodes a 2xx's body into out,
// if set.
func (c *Client) do(ctx context.Context, hub, method, path string, secret domain.Secret, body []byte, header http.Header, out any) error {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, hub+path, reader)
	if err != nil {
		return err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.userAgent)
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret.Reveal())
	}
	resp, err := c.egress.Do(req)
	if err != nil {
		return unreachable(hub, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return unreachable(hub, err)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if out == nil {
			return nil
		}
		if err := json.Unmarshal(raw, out); err != nil {
			return &domain.UpstreamUnreachableError{
				Cause: domain.UpstreamError{Code: domain.UpstreamRefused, Detail: domain.UpstreamHost(hub) + " answered something that isn't JSON"},
				Err:   err,
			}
		}
		return nil
	}
	return answered(hub, resp.StatusCode, resp.Header, raw)
}

// answered is the error of a status other than 2xx: a 5xx means the team
// hub can't be reached for now, anything else is its problem.
func answered(hub string, status int, header http.Header, raw []byte) error {
	if status >= 500 {
		return &domain.UpstreamUnreachableError{
			Cause: domain.UpstreamError{Code: domain.UpstreamServerError, Detail: fmt.Sprintf("%s answered %d", domain.UpstreamHost(hub), status)},
			Err:   fmt.Errorf("upstream: HTTP %d", status),
		}
	}
	var p struct {
		Code   string `json:"code"`
		Detail string `json:"detail"`
		Reason string `json:"reason"`
	}
	_ = json.Unmarshal(raw, &p)
	if p.Detail == "" {
		p.Detail = http.StatusText(status)
	}
	problem := &domain.UpstreamProblemError{Hub: hub, Status: status, Code: p.Code, Detail: p.Detail, Reason: p.Reason}
	if seconds, err := strconv.Atoi(header.Get("Retry-After")); err == nil && seconds > 0 {
		problem.RetryAfter = time.Duration(seconds) * time.Second
	}
	return problem
}

// unreachable wraps a failure to reach the team hub with its cause, in
// design/specs/cli-link.md §2.1's words.
func unreachable(hub string, err error) error {
	host := domain.UpstreamHost(hub)
	cause := domain.UpstreamError{Code: domain.UpstreamUnreachable, Detail: "Can't reach " + host + ": the connection failed"}
	var (
		dns       *net.DNSError
		netErr    net.Error
		hostname  x509.HostnameError
		unknown   x509.UnknownAuthorityError
		invalid   x509.CertificateInvalidError
		tlsRecord tls.RecordHeaderError
		verify    *tls.CertificateVerificationError
	)
	switch {
	case errors.As(err, &dns) && dns.IsNotFound:
		cause.Detail = "Can't reach " + host + ": no such host"
	case errors.Is(err, syscall.ECONNREFUSED):
		cause.Detail = "Can't reach " + host + ": connection refused"
	case errors.As(err, &hostname), errors.As(err, &unknown), errors.As(err, &invalid), errors.As(err, &verify), errors.As(err, &tlsRecord):
		cause = domain.UpstreamError{Code: domain.UpstreamCertificate, Detail: "Can't reach " + host + ": its certificate isn't valid for this name"}
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		cause = domain.UpstreamError{Code: domain.UpstreamTimeout, Detail: "Can't reach " + host + ": no answer in 10s"}
	case errors.Is(err, domain.ErrURLNotAllowed):
		cause.Detail = "Can't reach " + host + ": the local hub may not connect to its address"
	}
	return &domain.UpstreamUnreachableError{Cause: cause, Err: err}
}
