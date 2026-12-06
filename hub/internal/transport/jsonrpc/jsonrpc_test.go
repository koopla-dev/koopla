package jsonrpc_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

const callID domain.CallID = "call_8f2k1"

// app is an httptest app that answers every request with status and the
// body reply returns for it, and keeps what it was sent.
type app struct {
	*httptest.Server
	hits    atomic.Int64
	request atomic.Pointer[http.Request]
	body    atomic.Pointer[[]byte]
}

func newApp(t *testing.T, status int, body string) *app {
	t.Helper()
	return newReplyingApp(t, status, func([]byte) string { return body })
}

func newReplyingApp(t *testing.T, status int, reply func(request []byte) string) *app {
	t.Helper()
	a := &app{}
	a.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.hits.Add(1)
		got, _ := io.ReadAll(r.Body)
		a.request.Store(r)
		a.body.Store(&got)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply(got))
	}))
	t.Cleanup(a.Close)
	return a
}

// echoApp answers 200 with a template whose "ID" is the request's id.
type echoApp struct {
	*app
	template string
}

func newEchoApp(t *testing.T, template string) *echoApp {
	t.Helper()
	e := &echoApp{template: template}
	e.app = newReplyingApp(t, http.StatusOK, func(request []byte) string {
		var r struct {
			ID domain.CallID `json:"id"`
		}
		_ = json.Unmarshal(request, &r)
		return string(e.sent(r.ID))
	})
	return e
}

// sent is the body the app answers a call with.
func (e *echoApp) sent(id domain.CallID) []byte {
	return []byte(strings.Replace(e.template, `"ID"`, `"`+string(id)+`"`, 1))
}

func (a *app) transport() domain.Transport {
	return domain.Transport{Kind: domain.TransportHTTP, URL: a.URL + "/koopla"}
}

func call() domain.CallRequest {
	return domain.CallRequest{
		ID: callID, App: "invoicer", Action: "create_invoice",
		Params: []byte(`{"billTo":"ana@example.com","amount":129.9,"currency":"EUR"}`),
		Meta:   domain.CallMeta{Rule: "invoice-on-order", Event: "evt_01J8Z3", Attempt: 1},
	}
}

func send(t *testing.T, c *jsonrpc.Caller, to domain.Transport, req domain.CallRequest) (domain.Answer, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	return c.Send(ctx, to, req)
}

// TestRequestFixtures rebuilds each valid request fixture from its fields
// and compares the bytes the app receives with the fixture's.
func TestRequestFixtures(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "calls/valid/request*.json")
	if err != nil || len(names) == 0 {
		t.Fatalf("no request fixtures: %v", err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			raw, err := fs.ReadFile(spec.Fixtures, name)
			if err != nil {
				t.Fatal(err)
			}
			var f struct {
				ID     string          `json:"id"`
				Method string          `json:"method"`
				Params json.RawMessage `json:"params"`
				Meta   struct {
					Rule    string `json:"rule"`
					Event   string `json:"event"`
					Attempt int    `json:"attempt"`
				} `json:"meta"`
			}
			if err := json.Unmarshal(raw, &f); err != nil {
				t.Fatal(err)
			}
			var params bytes.Buffer
			if err := json.Compact(&params, f.Params); err != nil {
				t.Fatal(err)
			}
			a := newApp(t, http.StatusOK, `{"jsonrpc":"2.0","id":"`+f.ID+`","result":null}`)
			req := domain.CallRequest{
				ID: domain.CallID(f.ID), App: "invoicer", Action: f.Method, Params: params.Bytes(),
				Meta: domain.CallMeta{Rule: f.Meta.Rule, Event: f.Meta.Event, Attempt: f.Meta.Attempt},
			}

			if _, err := send(t, jsonrpc.New(jsonrpc.Options{Version: "0.1.0", Key: hubKey}), a.transport(), req); err != nil {
				t.Fatalf("Send: %v", err)
			}

			var want bytes.Buffer
			if err := json.Compact(&want, raw); err != nil {
				t.Fatal(err)
			}
			if diff := cmp.Diff(want.String(), string(*a.body.Load())); diff != "" {
				t.Errorf("request body mismatch (-fixture +sent):\n%s", diff)
			}
			r := a.request.Load()
			got := map[string]string{
				"method": r.Method, "path": r.URL.Path, "Content-Type": r.Header.Get("Content-Type"),
				"Accept": r.Header.Get("Accept"), "User-Agent": r.Header.Get("User-Agent"),
			}
			wantHeaders := map[string]string{
				"method": "POST", "path": "/koopla", "Content-Type": "application/json",
				"Accept": "application/json", "User-Agent": "koopla-hub/0.1.0",
			}
			if diff := cmp.Diff(wantHeaders, got); diff != "" {
				t.Errorf("request mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

func TestAnswers(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		body string
		want domain.Answer // Body is the body
	}{
		{
			name: "a result",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","result":{"id":"INV-2041","status":"sent"}}`,
			want: domain.Answer{Result: []byte(`{"id":"INV-2041","status":"sent"}`)},
		},
		{
			name: "a null result",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","result":null}`,
			want: domain.Answer{Result: []byte(`null`)},
		},
		{
			name: "a JSON-RPC error with data",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":4009,"message":"already paid","data":{"status":"paid"}}}`,
			want: domain.Answer{Error: &domain.AppError{Code: 4009, Message: "already paid", Data: []byte(`{"status":"paid"}`)}},
		},
		{
			name: "an error code written as a float",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":-3.2602e4,"message":"amount must be a number"}}`,
			want: domain.Answer{Error: &domain.AppError{Code: -32602, Message: "amount must be a number"}},
		},
		{
			name: "an error with a null id",
			body: `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"the request is not valid JSON"}}`,
			want: domain.Answer{Error: &domain.AppError{Code: -32700, Message: "the request is not valid JSON"}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			a := newApp(t, http.StatusOK, tt.body)

			got, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), a.transport(), call())
			if err != nil {
				t.Fatalf("Send: %v", err)
			}
			want := tt.want
			want.HTTPStatus, want.Body = 200, []byte(tt.body)
			if diff := cmp.Diff(want, got); diff != "" {
				t.Errorf("Answer mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

func TestBadResponses(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		body     string
		problems []string // the problems' pointers, when the body breaks the schema
		keepBody bool
	}{
		{"a wrong id", `{"jsonrpc":"2.0","id":"call_other","result":{}}`, nil, true},
		{"a request sent back", `{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice","params":{},"meta":{"attempt":1}}`, nil, true},
		{"a body that isn't JSON", `<html>Bad gateway</html>`, nil, false},
		{"an empty body", ``, nil, false},
		{"a number id", `{"jsonrpc":"2.0","id":1,"result":{}}`, []string{"/id"}, true},
		{"a result with a null id", `{"jsonrpc":"2.0","id":null,"result":{}}`, []string{"/id"}, true},
		{"a result and an error", `{"jsonrpc":"2.0","id":"call_8f2k1","result":{},"error":{"code":1,"message":"m"}}`, []string{""}, true},
		{"an error code out of range", `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":1e300,"message":"m"}}`, nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			a := newApp(t, http.StatusOK, tt.body)

			_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), a.transport(), call())

			var bad *domain.BadResponseError
			if !errors.As(err, &bad) {
				t.Fatalf("Send error = %v, want *domain.BadResponseError", err)
			}
			if bad.HTTPStatus != 200 {
				t.Errorf("HTTPStatus = %d, want 200", bad.HTTPStatus)
			}
			if got := bad.Body != nil; got != tt.keepBody {
				t.Errorf("Body kept = %t, want %t: the body is kept when it is JSON", got, tt.keepBody)
			}
			if len(tt.problems) == 0 {
				if len(bad.Problems) != 0 || bad.Reason == "" {
					t.Errorf("BadResponseError = %+v, want a reason and no problems", bad)
				}
				return
			}
			var invalid *validate.InvalidError
			if !errors.As(err, &invalid) {
				t.Fatalf("the error does not unwrap to *validate.InvalidError: %v", err)
			}
			for _, at := range tt.problems {
				found := false
				for _, p := range invalid.Problems {
					found = found || p.At == at
				}
				if !found {
					t.Errorf("no problem at %q: %v", at, invalid.Problems)
				}
			}
		})
	}
}

func TestStatusMustBe200(t *testing.T) {
	t.Parallel()

	for _, status := range []int{http.StatusNoContent, http.StatusUnauthorized, http.StatusInternalServerError, http.StatusBadGateway} {
		a := newApp(t, status, `{"jsonrpc":"2.0","id":"call_8f2k1","result":{}}`)
		_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), a.transport(), call())
		var unreachable *domain.UnreachableError
		if !errors.As(err, &unreachable) || unreachable.HTTPStatus != status {
			t.Errorf("status %d: error = %v, want UnreachableError{HTTPStatus: %d}", status, err, status)
		}
	}
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	t.Parallel()

	elsewhere := newApp(t, http.StatusOK, `{"jsonrpc":"2.0","id":"call_8f2k1","result":{}}`)
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL, status)
		}))
		to := domain.Transport{Kind: domain.TransportHTTP, URL: redirect.URL}
		_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), to, call())
		redirect.Close()

		var unreachable *domain.UnreachableError
		if !errors.As(err, &unreachable) || unreachable.HTTPStatus != status {
			t.Errorf("redirect %d: error = %v, want UnreachableError{HTTPStatus: %d}", status, err, status)
		}
	}
	if n := elsewhere.hits.Load(); n != 0 {
		t.Errorf("the redirect's target got %d requests, want none", n)
	}
}

func TestResponseSizeLimit(t *testing.T) {
	t.Parallel()

	// A result string that makes the whole body exactly 1 MiB.
	frame := `{"jsonrpc":"2.0","id":"call_8f2k1","result":""}`
	exact := strings.Replace(frame, `""`, `"`+strings.Repeat("a", jsonrpc.MaxResponseBytes-len(frame))+`"`, 1)
	a := newApp(t, http.StatusOK, exact)
	if _, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), a.transport(), call()); err != nil {
		t.Errorf("a 1 MiB response: %v", err)
	}

	over := strings.Replace(exact, `"a`, `"aa`, 1)
	b := newApp(t, http.StatusOK, over)
	_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), b.transport(), call())
	var bad *domain.BadResponseError
	if !errors.As(err, &bad) || bad.Body != nil || !strings.Contains(bad.Reason, "1 MiB") {
		t.Errorf("a response of 1 MiB and a byte: error = %v, want a BadResponseError over 1 MiB without its body", err)
	}
}

func TestDeadline(t *testing.T) {
	t.Parallel()

	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(slow.Close)
	t.Cleanup(func() { close(release) })

	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := jsonrpc.New(jsonrpc.Options{Key: hubKey}).Send(ctx, domain.Transport{Kind: domain.TransportHTTP, URL: slow.URL}, call())

	if err == nil || ctx.Err() == nil {
		t.Errorf("Send = %v with ctx error %v, want an error once the deadline passed", err, ctx.Err())
	}
	if waited := time.Since(start); waited > 5*time.Second {
		t.Errorf("Send waited %s past a 50 ms deadline", waited)
	}
}

func TestConnectionFailureIsUnreachable(t *testing.T) {
	t.Parallel()

	a := newApp(t, http.StatusOK, `{}`)
	to := a.transport()
	a.Close()
	_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), to, call())
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) || unreachable.HTTPStatus != 0 || unreachable.Err == nil {
		t.Errorf("Send to a closed server: error = %v, want UnreachableError without a status", err)
	}
}

func TestWhichURLs(t *testing.T) {
	t.Parallel()

	refused := func(t *testing.T, c *jsonrpc.Caller, url string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		_, err := c.Send(ctx, domain.Transport{Kind: domain.TransportHTTP, URL: url}, call())
		if !errors.Is(err, domain.ErrURLNotAllowed) {
			t.Errorf("Send to %s: error = %v, want ErrURLNotAllowed", url, err)
		}
	}
	// tried sends to an address nothing answers on (TEST-NET-1) and
	// requires that the URL was not refused.
	tried := func(t *testing.T, c *jsonrpc.Caller, url string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
		defer cancel()
		_, err := c.Send(ctx, domain.Transport{Kind: domain.TransportHTTP, URL: url}, call())
		if errors.Is(err, domain.ErrURLNotAllowed) {
			t.Errorf("Send to %s was refused: %v", url, err)
		}
	}
	strict := jsonrpc.New(jsonrpc.Options{Key: hubKey})
	lax := jsonrpc.New(jsonrpc.Options{AllowHTTP: true, Key: hubKey})

	t.Run("http:// to another host needs AllowHTTP", func(t *testing.T) {
		t.Parallel()
		refused(t, strict, "http://192.0.2.1/koopla")
		refused(t, strict, "http://invoicer.acme.internal/koopla")
		tried(t, lax, "http://192.0.2.1/koopla")
		tried(t, strict, "https://192.0.2.1/koopla")
	})
	t.Run("http:// to loopback works without AllowHTTP", func(t *testing.T) {
		t.Parallel()
		a := newApp(t, http.StatusOK, `{"jsonrpc":"2.0","id":"call_8f2k1","result":{}}`)
		port := a.URL[strings.LastIndex(a.URL, ":"):]
		for _, url := range []string{a.URL, "http://localhost" + port} {
			if _, err := send(t, strict, domain.Transport{Kind: domain.TransportHTTP, URL: url}, call()); err != nil {
				t.Errorf("Send to %s: %v", url, err)
			}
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
		metadata := jsonrpc.NewWithResolver(jsonrpc.Options{AllowHTTP: true, Key: hubKey}, fakeResolver(netip.MustParseAddr("169.254.169.254")))
		refused(t, metadata, "https://metadata.example.test/koopla")
		refused(t, metadata, "http://metadata.example.test/koopla")
	})
	t.Run("a .localhost name that resolves elsewhere is refused when dialing", func(t *testing.T) {
		t.Parallel()
		elsewhere := jsonrpc.NewWithResolver(jsonrpc.Options{Key: hubKey}, fakeResolver(netip.MustParseAddr("192.0.2.1")))
		refused(t, elsewhere, "http://app.localhost/koopla")
	})
	t.Run("other schemes", func(t *testing.T) {
		t.Parallel()
		refused(t, lax, "ftp://192.0.2.1/koopla")
	})
}

func TestSendNeedsAnHTTPApp(t *testing.T) {
	t.Parallel()

	_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), domain.Transport{Kind: domain.TransportWebSocket}, call())
	if err == nil || errors.Is(err, domain.ErrURLNotAllowed) {
		t.Errorf("Send to a websocket app: error = %v, want an internal error", err)
	}
}

func TestSendRefusesARequestThatBreaksTheSchema(t *testing.T) {
	t.Parallel()

	a := newApp(t, http.StatusOK, `{}`)
	req := call()
	req.Meta.Attempt = 0
	_, err := send(t, jsonrpc.New(jsonrpc.Options{Key: hubKey}), a.transport(), req)
	var bad *domain.BadResponseError
	var unreachable *domain.UnreachableError
	if err == nil || errors.As(err, &bad) || errors.As(err, &unreachable) {
		t.Errorf("Send of attempt 0: error = %v, want an internal error", err)
	}
	if n := a.hits.Load(); n != 0 {
		t.Errorf("the app got %d requests, want none", n)
	}
}
