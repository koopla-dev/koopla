package mcp_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

// failing answers every POST with status while down is set.
func failing(status int, down *atomic.Bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if down.Load() && r.Method == http.MethodPost {
				http.Error(w, http.StatusText(status), status)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func TestUnreachableServer(t *testing.T) {
	t.Parallel()
	ts := serveHTTP(t, newServer(&serverHooks{}), true, nil)
	url := ts.URL
	ts.Close()
	a := newAdapter(t, mcp.Options{})

	_, err := a.ListTools(t.Context(), "mailer", paired(url))
	var list *domain.MCPUnreachableError
	if !errors.As(err, &list) || list.Reason != domain.MCPNoConnection {
		t.Errorf("ListTools = %v, want no_connection", err)
	}
	_, err = a.Send(t.Context(), paired(url), call("mailer", "send_email", `{}`))
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) || unreachable.HTTPStatus != 0 {
		t.Errorf("Send = %v, want *domain.UnreachableError with no status", err)
	}
}

// TestHTTPStatusAndReconnect: a status other than 2xx is unreachable, with
// the status, and the first answer after it reports the app to OnChange.
func TestHTTPStatusAndReconnect(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			var down atomic.Bool
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, failing(http.StatusServiceUnavailable, &down))
			c := newChanges()
			a := newAdapter(t, mcp.Options{OnChange: c.record})
			if _, err := a.ListTools(t.Context(), "mailer", paired(ts.URL)); err != nil {
				t.Fatal(err)
			}

			down.Store(true)
			_, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "send_email", `{"to":"a@b.c"}`))
			var unreachable *domain.UnreachableError
			if !errors.As(err, &unreachable) || unreachable.HTTPStatus != http.StatusServiceUnavailable {
				t.Errorf("Send = %v, want unreachable with 503", err)
			}
			_, err = a.ListTools(t.Context(), "mailer", paired(ts.URL))
			var list *domain.MCPUnreachableError
			if !errors.As(err, &list) || list.Reason != domain.MCPHTTPStatus || list.HTTPStatus != http.StatusServiceUnavailable {
				t.Errorf("ListTools = %v, want http_status 503", err)
			}
			c.none(t, 100*time.Millisecond)

			down.Store(false)
			if _, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "send_email", `{"to":"a@b.c"}`)); err != nil {
				t.Fatal(err)
			}
			if app := c.next(t, time.Second); app != "mailer" {
				t.Errorf("OnChange(%s), want mailer", app)
			}
		})
	}
}

func TestNeedsAuthorization(t *testing.T) {
	t.Parallel()
	var down atomic.Bool
	down.Store(true)
	ts := serveHTTP(t, newServer(&serverHooks{}), true, failing(http.StatusUnauthorized, &down))
	a := newAdapter(t, mcp.Options{})

	_, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
	var list *domain.MCPUnreachableError
	if !errors.As(err, &list) || list.Reason != domain.MCPNeedsAuthorization || list.HTTPStatus != http.StatusUnauthorized {
		t.Errorf("ListTools = %v, want authorization with 401", err)
	}
	_, err = a.Send(t.Context(), paired(ts.URL), call("mailer", "send_email", `{}`))
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) || unreachable.HTTPStatus != http.StatusUnauthorized {
		t.Errorf("Send = %v, want unreachable with 401", err)
	}
}

func TestNoRedirects(t *testing.T) {
	t.Parallel()
	hooks := &serverHooks{}
	target := serveHTTP(t, newServer(hooks), true, nil)
	var hits atomic.Int32
	counted := serveHTTP(t, newServer(hooks), true, func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			next.ServeHTTP(w, r)
		})
	})
	_ = target
	redirect := serveHTTP(t, newServer(&serverHooks{}), true, func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, counted.URL, http.StatusTemporaryRedirect)
		})
	})
	a := newAdapter(t, mcp.Options{})

	_, err := a.ListTools(t.Context(), "mailer", paired(redirect.URL))
	var list *domain.MCPUnreachableError
	if !errors.As(err, &list) || list.Reason != domain.MCPHTTPStatus || list.HTTPStatus != http.StatusTemporaryRedirect {
		t.Errorf("ListTools = %v, want http_status 307", err)
	}
	_, err = a.Send(t.Context(), paired(redirect.URL), call("mailer", "send_email", `{}`))
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) || unreachable.HTTPStatus != http.StatusTemporaryRedirect {
		t.Errorf("Send = %v, want unreachable with 307", err)
	}
	if n := hits.Load(); n != 0 {
		t.Errorf("the redirect's target got %d requests, want none", n)
	}
}

func TestEgressRefusals(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		opts egress.Options
		url  string
	}{
		{"http:// to another host", egress.Options{}, "http://10.255.255.1/mcp"},
		{"a link-local address", egress.Options{AllowHTTP: true}, "http://169.254.169.254/mcp"},
		{"another scheme", egress.Options{}, "ftp://mailer.example/mcp"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			a := newAdapter(t, mcp.Options{Egress: egress.New(tt.opts)})

			_, err := a.ListTools(t.Context(), "mailer", paired(tt.url))
			var list *domain.MCPUnreachableError
			if !errors.As(err, &list) || list.Reason != domain.MCPEgressRefused || !errors.Is(err, domain.ErrURLNotAllowed) {
				t.Errorf("ListTools = %v, want an egress refusal matching ErrURLNotAllowed", err)
			}
			if _, err := a.Send(t.Context(), paired(tt.url), call("mailer", "send_email", `{}`)); !errors.Is(err, domain.ErrURLNotAllowed) {
				t.Errorf("Send = %v, want an error matching ErrURLNotAllowed", err)
			}
		})
	}
}

// TestUnreadableAnswer: a 2xx whose result the SDK can't read is a bad
// response, not unreachable: the server took the call.
func TestUnreadableAnswer(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					body, _ := io.ReadAll(r.Body)
					var msg struct {
						ID     json.RawMessage `json:"id"`
						Method string          `json:"method"`
					}
					_ = json.Unmarshal(body, &msg)
					if msg.Method == "tools/call" {
						w.Header().Set("Content-Type", "application/json")
						_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(msg.ID) + `,"result":{"content":"not an array"}}`))
						return
					}
					r.Body = io.NopCloser(bytes.NewReader(body))
					next.ServeHTTP(w, r)
				})
			})
			a := newAdapter(t, mcp.Options{})

			_, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "send_email", `{"to":"a@b.c"}`))
			var bad *domain.BadResponseError
			if !errors.As(err, &bad) || bad.Reason == "" {
				t.Errorf("Send = %v, want *domain.BadResponseError", err)
			}
		})
	}
}

func TestNotMCPServer(t *testing.T) {
	t.Parallel()
	ts := serveHTTP(t, newServer(&serverHooks{}), true, func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>a web page</html>"))
		})
	})
	a := newAdapter(t, mcp.Options{})

	_, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
	var list *domain.MCPUnreachableError
	if !errors.As(err, &list) || list.Reason != domain.MCPNotServer {
		t.Errorf("ListTools = %v, want not_mcp", err)
	}
}

func TestSendRefusesAnotherTransport(t *testing.T) {
	t.Parallel()
	a := newAdapter(t, mcp.Options{})
	_, err := a.Send(t.Context(), domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportHTTP, URL: "https://a.example"}}, call("mailer", "x", `{}`))
	var unreachable *domain.UnreachableError
	if err == nil || errors.As(err, &unreachable) {
		t.Errorf("Send over http = %v, want a plain error", err)
	}
}

func TestClosed(t *testing.T) {
	t.Parallel()
	ts := serveHTTP(t, newServer(&serverHooks{}), true, nil)
	a := newAdapter(t, mcp.Options{})
	if _, err := a.ListTools(t.Context(), "mailer", paired(ts.URL)); err != nil {
		t.Fatal(err)
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ListTools(t.Context(), "mailer", paired(ts.URL)); !errors.Is(err, mcp.ErrClosed) {
		t.Errorf("ListTools after Close = %v, want ErrClosed", err)
	}
}
