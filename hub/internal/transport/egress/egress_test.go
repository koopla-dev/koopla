package egress_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// server is an httptest server that answers 204 and counts its requests.
func server(t *testing.T) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var hits atomic.Int64
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(s.Close)
	return s, &hits
}

// do posts to url and returns the response's status.
func do(ctx context.Context, c *egress.Client, url string) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, strings.NewReader("{}"))
	if err != nil {
		return 0, err
	}
	resp, err := c.Do(req)
	if err != nil {
		return 0, err
	}
	_ = resp.Body.Close()
	return resp.StatusCode, nil
}

func TestWhichURLs(t *testing.T) {
	t.Parallel()

	refused := func(t *testing.T, c *egress.Client, url string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		if _, err := do(ctx, c, url); !errors.Is(err, domain.ErrURLNotAllowed) {
			t.Errorf("Do(%s): error = %v, want ErrURLNotAllowed", url, err)
		}
	}
	// tried sends to an address nothing answers on (TEST-NET-1) and
	// requires that the URL was not refused.
	tried := func(t *testing.T, c *egress.Client, url string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		defer cancel()
		if _, err := do(ctx, c, url); errors.Is(err, domain.ErrURLNotAllowed) {
			t.Errorf("Do(%s) was refused: %v", url, err)
		}
	}
	strict := egress.New(egress.Options{})
	lax := egress.New(egress.Options{AllowHTTP: true})

	t.Run("http:// to another host needs AllowHTTP", func(t *testing.T) {
		t.Parallel()
		refused(t, strict, "http://192.0.2.1/koopla")
		refused(t, strict, "http://invoicer.acme.internal/koopla")
		tried(t, lax, "http://192.0.2.1/koopla")
		tried(t, strict, "https://192.0.2.1/koopla")
	})
	t.Run("http:// to loopback works without AllowHTTP", func(t *testing.T) {
		t.Parallel()
		s, hits := server(t)
		port := s.URL[strings.LastIndex(s.URL, ":"):]
		for _, url := range []string{s.URL, "http://localhost" + port} {
			if status, err := do(t.Context(), strict, url); err != nil || status != http.StatusNoContent {
				t.Errorf("Do(%s) = %d, %v; want 204", url, status, err)
			}
		}
		if hits.Load() != 2 {
			t.Errorf("the server got %d requests, want 2", hits.Load())
		}
	})
	t.Run("link-local, multicast and unspecified addresses are refused when dialing", func(t *testing.T) {
		t.Parallel()
		for _, host := range []string{"169.254.169.254", "[fe80::1]", "224.0.0.1", "[ff02::1]", "0.0.0.0", "[::]"} {
			refused(t, lax, "https://"+host+"/koopla")
			refused(t, lax, "http://"+host+"/koopla")
		}
	})
	t.Run("a name that resolves to link-local is refused when dialing", func(t *testing.T) {
		t.Parallel()
		metadata := egress.NewWithResolver(egress.Options{AllowHTTP: true}, fakeResolver(netip.MustParseAddr("169.254.169.254")))
		refused(t, metadata, "https://metadata.example.test/koopla")
		refused(t, metadata, "http://metadata.example.test/koopla")
	})
	t.Run("a .localhost name that resolves elsewhere is refused when dialing", func(t *testing.T) {
		t.Parallel()
		elsewhere := egress.NewWithResolver(egress.Options{}, fakeResolver(netip.MustParseAddr("192.0.2.1")))
		refused(t, elsewhere, "http://app.localhost/koopla")
	})
	t.Run("other schemes", func(t *testing.T) {
		t.Parallel()
		refused(t, lax, "ftp://192.0.2.1/koopla")
	})
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	t.Parallel()

	elsewhere, hits := server(t)
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL, status)
		}))
		got, err := do(t.Context(), egress.New(egress.Options{}), redirect.URL)
		redirect.Close()
		if err != nil || got != status {
			t.Errorf("redirect %d: Do = %d, %v; want the %d itself", status, got, err, status)
		}
	}
	if n := hits.Load(); n != 0 {
		t.Errorf("the redirect's target got %d requests, want none", n)
	}
}
