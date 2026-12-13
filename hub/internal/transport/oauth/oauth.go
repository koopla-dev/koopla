// Package oauth speaks OAuth 2.1 to MCP servers' authorization servers
// (ADR-0034 §4): it discovers an MCP server's authorization server, registers
// the hub as a client (RFC 7591), trades codes and refresh tokens for tokens,
// and revokes them (RFC 7009). It implements core.AuthorizationServers.
//
// Every request goes through transport/egress, so it reaches only the URLs
// calls may reach, with no proxy and no redirects, and reads at most 1 MiB
// of any answer. Tokens, codes, verifiers and client secrets are revealed
// only into the requests this package builds; no error it returns holds one,
// nor any body the authorization server answered, only its cleaned error
// code.
package oauth

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// Timeout is how long each operation may take: all of discovery, one
// registration, one token request, or both revocations (ADR-0034 §4, §5,
// §9, §10).
const Timeout = 10 * time.Second

// maxBodyBytes is how much of any answer the hub reads (ADR-0025 §2).
const maxBodyBytes = 1 << 20

// Options configure Servers.
type Options struct {
	// Version is the hub's version, sent as "User-Agent: koopla-hub/<Version>".
	Version string
	// Egress sends the requests and decides which URLs the hub may reach.
	// Nil means egress.New with no options: http:// only to loopback.
	Egress *egress.Client
}

// Servers is core.AuthorizationServers over transport/egress. It is safe for
// concurrent use.
type Servers struct {
	client  *http.Client
	timeout time.Duration
}

// New returns Servers.
func New(opts Options) *Servers {
	return newServers(opts, Timeout)
}

func newServers(opts Options, timeout time.Duration) *Servers {
	out := opts.Egress
	if out == nil {
		out = egress.New(egress.Options{})
	}
	return &Servers{
		client: &http.Client{
			Transport: egressTransport{egress: out, userAgent: "koopla-hub/" + opts.Version},
			// egress returns a 3xx as the answer; this client must not
			// follow it either.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		timeout: timeout,
	}
}

// egressTransport sends each request through transport/egress, with the
// hub's User-Agent.
type egressTransport struct {
	egress    *egress.Client
	userAgent string
}

func (t egressTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("User-Agent", t.userAgent)
	return t.egress.Do(req)
}

// postForm posts form to endpoint as application/x-www-form-urlencoded,
// after auth has added the client's credentials, and returns the answer's
// status and at most maxBodyBytes of its body. err is a failure to send or
// to read; the caller decides what a status means.
func (s *Servers) postForm(ctx context.Context, endpoint string, form url.Values, auth clientAuth) (status int, body []byte, err error) {
	if err := auth.apply(form); err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	auth.header(req)
	return s.send(req)
}

// send sends req and reads at most maxBodyBytes of the answer.
func (s *Servers) send(req *http.Request) (status int, body []byte, err error) {
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err = io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, body, nil
}

// clientAuth is how the hub authenticates at a token or revocation endpoint
// (RFC 6749 §2.3.1, RFC 7591 §2).
type clientAuth struct {
	id     string
	secret domain.Secret
	method string
}

// errAuthMethod reports a token_endpoint_auth_method the hub doesn't speak.
var errAuthMethod = errors.New("the client's token_endpoint_auth_method is not one the hub supports")

// apply adds the credentials that go in the body: client_id for none,
// client_id and client_secret for client_secret_post.
func (a clientAuth) apply(form url.Values) error {
	switch a.method {
	case domain.AuthMethodNone, "":
		form.Set("client_id", a.id)
	case domain.AuthMethodPost:
		form.Set("client_id", a.id)
		form.Set("client_secret", a.secret.Reveal())
	case domain.AuthMethodBasic:
	default:
		return errAuthMethod
	}
	return nil
}

// header adds HTTP Basic for client_secret_basic, with the id and secret
// form-encoded first as RFC 6749 §2.3.1 says.
func (a clientAuth) header(req *http.Request) {
	if a.method == domain.AuthMethodBasic {
		req.SetBasicAuth(url.QueryEscape(a.id), url.QueryEscape(a.secret.Reveal()))
	}
}
