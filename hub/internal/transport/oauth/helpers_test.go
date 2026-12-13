package oauth_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/transport/oauth"
)

// Servers is core's AuthorizationServers.
var _ core.AuthorizationServers = (*oauth.Servers)(nil)

// newServers returns Servers on the default egress client: http:// only to
// loopback, which is where every test server listens.
func newServers() *oauth.Servers {
	return oauth.New(oauth.Options{Version: "test"})
}

// authServer is an MCP server and its authorization server on one loopback
// httptest server. It records every request it is sent.
type authServer struct {
	srv  *httptest.Server
	mux  *http.ServeMux
	mu   sync.Mutex
	seen []seenRequest
}

// seenRequest is what a request carried.
type seenRequest struct {
	Method    string
	Path      string
	UserAgent string
	Form      url.Values
	JSON      map[string]any
	// User and Password are the HTTP Basic credentials, as sent.
	User, Password string
}

func newAuthServer(t *testing.T) *authServer {
	t.Helper()
	a := &authServer{mux: http.NewServeMux()}
	a.srv = httptest.NewServer(http.HandlerFunc(a.record))
	t.Cleanup(a.srv.Close)
	return a
}

func (a *authServer) record(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	seen := seenRequest{Method: r.Method, Path: r.URL.Path, UserAgent: r.UserAgent()}
	seen.User, seen.Password, _ = r.BasicAuth()
	switch r.Header.Get("Content-Type") {
	case "application/x-www-form-urlencoded":
		seen.Form, _ = url.ParseQuery(string(body))
	case "application/json":
		_ = json.Unmarshal(body, &seen.JSON)
	}
	a.mu.Lock()
	a.seen = append(a.seen, seen)
	a.mu.Unlock()
	r.Body = io.NopCloser(bytes.NewReader(body))
	a.mux.ServeHTTP(w, r)
}

// URL is the server's origin, such as http://127.0.0.1:1234.
func (a *authServer) URL() string { return a.srv.URL }

// requests returns the requests to path, in order.
func (a *authServer) requests(path string) []seenRequest {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []seenRequest
	for _, r := range a.seen {
		if r.Path == path {
			out = append(out, r)
		}
	}
	return out
}

// serveJSON answers path with status and body as JSON.
func (a *authServer) serveJSON(path string, status int, body any) {
	a.mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	})
}

// serveRedirect answers path with a 302 to target.
func (a *authServer) serveRedirect(path, target string) {
	a.mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target, http.StatusTemporaryRedirect)
	})
}

// serveBlocked answers path only once the request is given up, or after a
// minute.
func (a *authServer) serveBlocked(path string) {
	a.mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(time.Minute):
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	})
}

// resourceMeta is protected resource metadata (RFC 9728).
func resourceMeta(resource string, servers ...string) map[string]any {
	m := map[string]any{"resource": resource}
	if len(servers) > 0 {
		m["authorization_servers"] = servers
	}
	return m
}

// serverMeta is authorization server metadata (RFC 8414) for an issuer at
// origin that the hub can use, with every optional field the hub reads.
func serverMeta(origin string) map[string]any {
	return map[string]any{
		"issuer":                                         origin,
		"authorization_endpoint":                         origin + "/authorize",
		"token_endpoint":                                 origin + "/token",
		"registration_endpoint":                          origin + "/register",
		"revocation_endpoint":                            origin + "/revoke",
		"response_types_supported":                       []string{"code"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none", "client_secret_basic"},
		"scopes_supported":                               []string{"mail.send", "offline_access"},
		"authorization_response_iss_parameter_supported": true,
	}
}

// with returns a copy of m with changes made: a nil value deletes the key.
func with(m map[string]any, changes map[string]any) map[string]any {
	out := maps.Clone(m)
	for k, v := range changes {
		if v == nil {
			delete(out, k)
			continue
		}
		out[k] = v
	}
	return out
}

// closedURL is a loopback URL nothing listens on.
func closedURL(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.NotFoundHandler())
	u := srv.URL
	srv.Close()
	return u
}

// messages returns the message of err and of every error it wraps.
func messages(err error) []string {
	if err == nil {
		return nil
	}
	out := []string{err.Error()}
	switch u := err.(type) { //nolint:errorlint // walks the chain itself, through both Unwrap forms
	case interface{ Unwrap() error }:
		out = append(out, messages(u.Unwrap())...)
	case interface{ Unwrap() []error }:
		for _, e := range u.Unwrap() {
			out = append(out, messages(e)...)
		}
	}
	return out
}

// assertNoSecret fails when err, or any error it wraps, says one of
// secrets.
func assertNoSecret(t *testing.T, err error, secrets ...string) {
	t.Helper()
	if err == nil {
		t.Fatal("want an error")
	}
	for _, msg := range messages(err) {
		for _, s := range secrets {
			if strings.Contains(msg, s) {
				t.Errorf("error %q holds the secret %q", msg, s)
			}
		}
	}
}

// asError returns err as a *T, failing the test when it isn't one.
func asError[T error](t *testing.T, err error) T {
	t.Helper()
	target, ok := errors.AsType[T](err)
	if !ok {
		t.Fatalf("error = %v (%T), want a %T", err, err, target)
	}
	return target
}
