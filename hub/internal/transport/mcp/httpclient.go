package mcp

import (
	"context"
	"net/http"
	"strings"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// httpClient returns the client the SDK sends through: transport/egress's,
// so MCP servers are held to the URLs http apps are, and never a redirect.
// The SDK follows same-origin redirects unless the client says otherwise.
func httpClient(out *egress.Client, userAgent string) *http.Client {
	return &http.Client{
		Transport:     egressTransport{egress: out, userAgent: userAgent},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// egressTransport sends each request through transport/egress, and records
// its status on the request's exchange, if it has one.
type egressTransport struct {
	egress    *egress.Client
	userAgent string
}

func (t egressTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("User-Agent", t.userAgent)
	resp, err := t.egress.Do(req)
	if err == nil && req.Method == http.MethodPost {
		if ex, ok := req.Context().Value(exchangeKey{}).(*exchange); ok {
			ex.saw(resp.StatusCode, resp.Header.Values("WWW-Authenticate"))
		}
	}
	return resp, err
}

// exchange records the HTTP answers to one operation's POSTs. The SDK's
// errors say a status only in their text, so the adapter reads it here: a
// status tells unreachable from a bad response (ADR-0025 §6), and 401 from
// a server that is down. A 401's challenge names the server's
// authorization server (ADR-0034 §4).
type exchange struct {
	mu       sync.Mutex
	status   int  // the last status other than 2xx, or 0
	answered bool // a POST was answered 2xx
	// challenge is the WWW-Authenticate header values of the last 401.
	challenge []string
}

type exchangeKey struct{}

// withExchange returns a context whose POSTs record into a new exchange.
func withExchange(ctx context.Context) (context.Context, *exchange) {
	ex := &exchange{}
	return context.WithValue(ctx, exchangeKey{}, ex), ex
}

// saw records a POST's status, and the WWW-Authenticate header values it
// came with.
func (ex *exchange) saw(status int, challenge []string) {
	ex.mu.Lock()
	defer ex.mu.Unlock()
	if status >= 200 && status < 300 {
		ex.answered = true
		return
	}
	ex.status = status
	if status == http.StatusUnauthorized {
		ex.challenge = challenge
	}
}

// result returns the last status other than 2xx, or 0, and whether a POST
// was answered 2xx. A nil exchange, as for stdio, saw nothing.
func (ex *exchange) result() (status int, answered bool) {
	if ex == nil {
		return 0, false
	}
	ex.mu.Lock()
	defer ex.mu.Unlock()
	return ex.status, ex.answered
}

// bearerChallenge returns the Bearer challenge of the last 401, or none when it
// had none or it can't be parsed: discovery then tries the well-known URLs
// (ADR-0034 §4).
func (ex *exchange) bearerChallenge() domain.AuthChallenge {
	if ex == nil {
		return domain.AuthChallenge{}
	}
	ex.mu.Lock()
	headers := ex.challenge
	ex.mu.Unlock()
	challenges, err := oauthex.ParseWWWAuthenticate(headers)
	if err != nil {
		return domain.AuthChallenge{}
	}
	for _, c := range challenges {
		if c.Scheme != "bearer" {
			continue
		}
		return domain.AuthChallenge{ResourceMetadata: c.Params["resource_metadata"], Scope: strings.Fields(c.Params["scope"])}
	}
	return domain.AuthChallenge{}
}
