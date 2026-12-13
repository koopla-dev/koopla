package upstream_test

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/hub/internal/transport/upstream"
)

const secret = domain.Secret("kpl_hub_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")

func newClient(opts upstream.Options) *upstream.Client {
	opts.Egress = egress.New(egress.Options{})
	opts.Version = "0.2.0"
	return upstream.New(opts)
}

func TestLink(t *testing.T) {
	t.Parallel()
	var got struct {
		path, body, auth string
	}
	team := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got.path, got.body, got.auth = r.Method+" "+r.URL.Path, string(body), r.Header.Get("Authorization")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{"secret":"`+secret.Reveal()+`","link":{"name":"ada","tokenId":"tok_00000000000000a1","prefix":"kpl_hub_0123"}}`)
	}))
	defer team.Close()

	cred, err := newClient(upstream.Options{}).Link(t.Context(), team.URL, "KPL-7Q4-M2X")
	if err != nil {
		t.Fatal(err)
	}
	if cred.Link != "ada" || cred.Token != "tok_00000000000000a1" || cred.Secret != secret {
		t.Errorf("credential = %+v", cred)
	}
	if got.path != "POST /api/v1/links" || got.body != `{"code":"KPL-7Q4-M2X"}` || got.auth != "" {
		t.Errorf("request = %+v, want POST /api/v1/links with the code and no credential", got)
	}
}

func TestErrors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		status int
		body   string
		header http.Header
		check  func(t *testing.T, host string, err error)
		link   bool
	}{
		{name: "a hub older than links", status: 404, link: true, body: `{"code":"not_found"}`, check: func(t *testing.T, _ string, err error) {
			if !errors.Is(err, domain.ErrUpstreamUnsupported) {
				t.Errorf("err = %v, want domain.ErrUpstreamUnsupported", err)
			}
		}},
		{name: "a problem", status: 410, link: true, body: `{"code":"pairing_code_used","detail":"Used.","reason":"x"}`, check: func(t *testing.T, _ string, err error) {
			var p *domain.UpstreamProblemError
			if !errors.As(err, &p) || p.Status != 410 || p.Code != "pairing_code_used" || p.Detail != "Used." || p.Reason != "x" {
				t.Errorf("err = %#v, want the problem", err)
			}
		}},
		{name: "too many attempts", status: 429, body: `{"code":"too_many_attempts"}`, header: http.Header{"Retry-After": {"2"}}, check: func(t *testing.T, _ string, err error) {
			var p *domain.UpstreamProblemError
			if !errors.As(err, &p) || p.RetryAfter != 2*time.Second {
				t.Errorf("err = %#v, want Retry-After 2s", err)
			}
		}},
		{name: "a 5xx", status: 503, check: func(t *testing.T, host string, err error) {
			var u *domain.UpstreamUnreachableError
			want := domain.UpstreamError{Code: domain.UpstreamServerError, Detail: host + " answered 503"}
			if !errors.As(err, &u) || u.Cause != want {
				t.Errorf("err = %v, want %+v", err, want)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			team := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				for k, v := range tt.header {
					w.Header()[k] = v
				}
				w.Header().Set("Content-Type", "application/problem+json")
				w.WriteHeader(tt.status)
				_, _ = io.WriteString(w, tt.body)
			}))
			defer team.Close()
			c := newClient(upstream.Options{})
			var err error
			if tt.link {
				_, err = c.Link(t.Context(), team.URL, "KPL-7Q4-M2X")
			} else {
				err = c.Publish(t.Context(), team.URL, secret, []byte(`{}`))
			}
			tt.check(t, strings.TrimPrefix(team.URL, "http://"), err)
		})
	}
}

func TestUnreachable(t *testing.T) {
	t.Parallel()
	l, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_ = l.Close()

	err = newClient(upstream.Options{}).Publish(t.Context(), "http://"+addr, secret, []byte(`{}`))
	var u *domain.UpstreamUnreachableError
	want := domain.UpstreamError{Code: domain.UpstreamUnreachable, Detail: "Can't reach " + addr + ": connection refused"}
	if !errors.As(err, &u) || u.Cause != want {
		t.Errorf("err = %v, want %+v", err, want)
	}

	// No answer in time.
	block := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-block }))
	defer slow.Close()
	defer close(block)
	err = newClient(upstream.Options{Timeout: 50 * time.Millisecond}).Publish(t.Context(), slow.URL, secret, []byte(`{}`))
	if !errors.As(err, &u) || u.Cause.Code != domain.UpstreamTimeout {
		t.Errorf("err = %v, want a timeout", err)
	}
}

func TestForwardAndRevoke(t *testing.T) {
	t.Parallel()
	var (
		mu  sync.Mutex
		got []string
	)
	team := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, r.Method+" "+r.URL.Path+" "+r.Header.Get("Idempotency-Key")+" "+r.Header.Get("Authorization")+" "+string(body))
		mu.Unlock()
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"id":"evt_1","receivedAt":"2026-12-12T09:14:03.120Z"}`)
	}))
	defer team.Close()
	c := newClient(upstream.Options{})
	if err := c.Forward(t.Context(), team.URL, secret, "ada-notes", []byte(`{"event":"note.saved","payload":{}}`), "evt_local"); err != nil {
		t.Fatal(err)
	}
	if err := c.Revoke(t.Context(), team.URL, secret, "ada"); err != nil {
		t.Fatal(err)
	}
	bearer := "Bearer " + secret.Reveal()
	want := []string{
		"POST /api/v1/apps/ada-notes/events evt_local " + bearer + ` {"event":"note.saved","payload":{}}`,
		"DELETE /api/v1/links/ada  " + bearer + " ",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("requests =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// socketTeam is a team hub that accepts one session per request and hands
// it to serve.
func socketTeam(t *testing.T, serve func(ctx context.Context, conn *websocket.Conn)) *httptest.Server {
	t.Helper()
	team := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/apps/ada-notes/socket" || r.Header.Get("Authorization") != "Bearer "+secret.Reveal() {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"koopla.v1"}})
		if err != nil {
			return
		}
		serve(r.Context(), conn)
	}))
	t.Cleanup(team.Close)
	return team
}

func TestSessionRelaysCalls(t *testing.T) {
	t.Parallel()
	answers := make(chan string, 1)
	team := socketTeam(t, func(ctx context.Context, conn *websocket.Conn) {
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"jsonrpc":"2.0","id":"call_1","method":"create_note","params":{"title":"x"},"meta":{"rule":"r","event":"evt_1","attempt":2}}`))
		_, data, err := conn.Read(ctx)
		if err == nil {
			answers <- string(data)
		}
		_, _, _ = conn.Read(ctx)
	})
	var got domain.CallRequest
	s, err := newClient(upstream.Options{}).Open(t.Context(), team.URL, secret, "ada-notes", func(_ context.Context, req domain.CallRequest) ([]byte, bool) {
		got = req
		return []byte(`{"jsonrpc":"2.0","id":"call_1","result":{}}`), true
	})
	if err != nil {
		t.Fatal(err)
	}
	if a := <-answers; a != `{"jsonrpc":"2.0","id":"call_1","result":{}}` {
		t.Errorf("answer = %s", a)
	}
	if got.ID != "call_1" || got.Action != "create_note" || string(got.Params) != `{"title":"x"}` || got.Meta != (domain.CallMeta{Rule: "r", Event: "evt_1", Attempt: 2}) {
		t.Errorf("relayed = %+v", got)
	}
	s.Close(t.Context())
	if err := s.Err(); err != nil {
		t.Errorf("Err after Close = %v, want nil", err)
	}
}

func TestSessionCloses(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		code websocket.StatusCode
		want func(t *testing.T, err error)
	}{
		{"revoked", 4001, func(t *testing.T, err error) {
			var p *domain.UpstreamProblemError
			if !errors.As(err, &p) || p.Status != 401 {
				t.Errorf("Err = %v, want a 401 problem", err)
			}
		}},
		{"forbidden", 4003, func(t *testing.T, err error) {
			var p *domain.UpstreamProblemError
			if !errors.As(err, &p) || p.Status != 403 {
				t.Errorf("Err = %v, want a 403 problem", err)
			}
		}},
		{"restarting", websocket.StatusGoingAway, func(t *testing.T, err error) {
			var u *domain.UpstreamUnreachableError
			if !errors.As(err, &u) || u.Cause.Code != domain.UpstreamRestarting || !strings.HasSuffix(u.Cause.Detail, " is restarting") {
				t.Errorf("Err = %v, want restarting", err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			team := socketTeam(t, func(_ context.Context, conn *websocket.Conn) {
				_ = conn.Close(tt.code, "")
			})
			s, err := newClient(upstream.Options{}).Open(t.Context(), team.URL, secret, "ada-notes", nil)
			if err != nil {
				t.Fatal(err)
			}
			<-s.Done()
			tt.want(t, s.Err())
		})
	}
}

func TestSessionPings(t *testing.T) {
	t.Parallel()
	// The team hub answers the first ping and not the second.
	team := socketTeam(t, func(ctx context.Context, conn *websocket.Conn) {
		_, _, err := conn.Read(ctx)
		if err != nil {
			return
		}
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"jsonrpc":"2.0","id":"ping-1","result":{}}`))
		_, _, _ = conn.Read(ctx)
		_, _, _ = conn.Read(ctx)
	})
	s, err := newClient(upstream.Options{PingEvery: 20 * time.Millisecond, PongWithin: 50 * time.Millisecond}).
		Open(t.Context(), team.URL, secret, "ada-notes", nil)
	if err != nil {
		t.Fatal(err)
	}
	<-s.Done()
	var u *domain.UpstreamUnreachableError
	want := domain.UpstreamError{Code: domain.UpstreamSessionUnanswered, Detail: "The session for notes stopped answering"}
	if !errors.As(s.Err(), &u) || u.Cause != want {
		t.Errorf("Err = %v, want %+v", s.Err(), want)
	}
}

func TestOpenRefused(t *testing.T) {
	t.Parallel()
	team := socketTeam(t, func(context.Context, *websocket.Conn) {})
	_, err := newClient(upstream.Options{}).Open(t.Context(), team.URL, "kpl_hub_wrong", "ada-notes", nil)
	var p *domain.UpstreamProblemError
	if !errors.As(err, &p) || p.Status != 401 {
		t.Errorf("Open with a wrong token = %v, want a 401 problem", err)
	}
}
