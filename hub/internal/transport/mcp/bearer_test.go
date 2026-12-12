package mcp_test

import (
	"errors"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

// A made-up bearer token the server under test takes, and another it
// refuses.
const (
	goodBearer = "sentinel-good-bearer"
	badBearer  = "sentinel-bad-bearer"
)

// demanding records every request's method and Authorization header, and
// answers 401 with WWW-Authenticate: Bearer to any that lacks want, as a
// server that needs a token does (ADR-0030 §6).
type demanding struct {
	mu   sync.Mutex
	want atomic.Pointer[string]
	seen []string // "<method> <Authorization>"
}

func newDemanding(want string) *demanding {
	d := &demanding{}
	d.want.Store(&want)
	return d
}

func (d *demanding) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("Authorization")
		d.mu.Lock()
		d.seen = append(d.seen, r.Method+" "+got)
		d.mu.Unlock()
		if got != "Bearer "+*d.want.Load() {
			w.Header().Set("WWW-Authenticate", `Bearer realm="mailer"`)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (d *demanding) requests() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.seen)
}

func withBearer(url, bearer string) domain.Endpoint {
	to := paired(url)
	to.Bearer = domain.Secret(bearer)
	return to
}

// TestBearerOnEveryRequest: every request of a session presents the token,
// on both protocol revisions: the initialize, the list, the call, the
// listen stream and the session's end.
func TestBearerOnEveryRequest(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			d := newDemanding(goodBearer)
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, d.wrap)
			a := newAdapter(t, mcp.Options{})

			if _, err := a.ListTools(t.Context(), "mailer", withBearer(ts.URL, goodBearer)); err != nil {
				t.Fatalf("ListTools: %v", err)
			}
			got, err := a.Send(t.Context(), withBearer(ts.URL, goodBearer), call("mailer", "send_email", `{"to":"a@b.c"}`))
			if err != nil || got.Error != nil {
				t.Fatalf("Send = %+v, %v", got, err)
			}
			if err := a.Close(); err != nil {
				t.Fatal(err)
			}
			requests := d.requests()
			if len(requests) < 3 {
				t.Fatalf("requests = %q, want at least the initialize, the list and the call", requests)
			}
			for _, r := range requests {
				if r[len(r)-len(goodBearer):] != goodBearer {
					t.Errorf("a request without the token: %q", r)
				}
			}
		})
	}
}

// TestBearerAuthorizationReasons: a server that needs a token answers 401
// to a list without one, authorization, and to a wrong one,
// authorization_refused; a call it refuses is unreachable with the status.
func TestBearerAuthorizationReasons(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, newDemanding(goodBearer).wrap)
			a := newAdapter(t, mcp.Options{})

			var list *domain.MCPUnreachableError
			_, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
			if !errors.As(err, &list) || list.Reason != domain.MCPNeedsAuthorization || list.HTTPStatus != http.StatusUnauthorized {
				t.Errorf("ListTools without a token = %v, want authorization with 401", err)
			}
			_, err = a.ListTools(t.Context(), "mailer", withBearer(ts.URL, badBearer))
			if !errors.As(err, &list) || list.Reason != domain.MCPAuthorizationRefused || list.HTTPStatus != http.StatusUnauthorized {
				t.Errorf("ListTools with a wrong token = %v, want authorization_refused with 401", err)
			}
			_, err = a.Send(t.Context(), withBearer(ts.URL, badBearer), call("mailer", "send_email", `{}`))
			var unreachable *domain.UnreachableError
			if !errors.As(err, &unreachable) || unreachable.HTTPStatus != http.StatusUnauthorized {
				t.Errorf("Send with a wrong token = %v, want unreachable with 401", err)
			}
		})
	}
}

// TestNewBearerConnectsAgain: a session made with one token isn't reused
// with another, so a replaced token takes effect at the next request, and
// a server that starts refusing the old one is reached with the new.
func TestNewBearerConnectsAgain(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			d := newDemanding(goodBearer)
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, d.wrap)
			a := newAdapter(t, mcp.Options{})
			if _, err := a.ListTools(t.Context(), "mailer", withBearer(ts.URL, goodBearer)); err != nil {
				t.Fatal(err)
			}

			rotated := "sentinel-rotated-bearer"
			d.want.Store(&rotated)
			if _, err := a.ListTools(t.Context(), "mailer", withBearer(ts.URL, rotated)); err != nil {
				t.Fatalf("ListTools with the new token: %v", err)
			}
			if got, err := a.Send(t.Context(), withBearer(ts.URL, rotated), call("mailer", "send_email", `{"to":"a@b.c"}`)); err != nil || got.Error != nil {
				t.Fatalf("Send with the new token = %+v, %v", got, err)
			}
			last := d.requests()[len(d.requests())-1]
			if last != "POST Bearer "+rotated {
				t.Errorf("the last request was %q, want the call with the new token", last)
			}
		})
	}
}

// TestNoBearerOverStdio: a stdio server never gets a header, and the
// endpoint's token is ignored there.
func TestNoBearerOverStdio(t *testing.T) {
	t.Parallel()
	a := newAdapter(t, mcp.Options{})
	to := stdio
	to.Bearer = goodBearer
	if _, err := a.ListTools(t.Context(), "mailer-local", to); !errors.Is(err, domain.ErrNotServing) {
		t.Errorf("ListTools of a stdio app the hub doesn't run = %v, want ErrNotServing", err)
	}
}
