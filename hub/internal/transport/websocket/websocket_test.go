package websocket_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	ws "github.com/koopla-dev/koopla/hub/internal/transport/websocket"
)

var notifier = domain.Principal{Kind: domain.PrincipalApp, App: "notifier", Scopes: []domain.Scope{domain.ScopeActionsServe}}

// fakeSessions records what the adapter reports.
type fakeSessions struct {
	mu       sync.Mutex
	opened   int
	seen     int
	closed   []time.Time
	openErr  error
	closedCh chan struct{}
}

func newFakeSessions() *fakeSessions { return &fakeSessions{closedCh: make(chan struct{}, 16)} }

func (f *fakeSessions) Opened(context.Context, domain.Principal, domain.AppID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.openErr != nil {
		return f.openErr
	}
	f.opened++
	return nil
}

func (f *fakeSessions) Seen(context.Context, domain.Principal, domain.AppID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seen++
	return nil
}

func (f *fakeSessions) Closed(_ context.Context, _ domain.Principal, _ domain.AppID, lastFrame time.Time) error {
	f.mu.Lock()
	f.closed = append(f.closed, lastFrame)
	f.mu.Unlock()
	f.closedCh <- struct{}{}
	return nil
}

func (f *fakeSessions) counts() (opened, seen, closed int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.opened, f.seen, len(f.closed)
}

// testHub serves the adapter's sessions as httpapi would, after admission.
type testHub struct {
	adapter  *ws.Adapter
	sessions *fakeSessions
	server   *httptest.Server
	mu       sync.Mutex
	recheck  error
}

func newTestHub(t *testing.T, opts ws.Options) *testHub {
	t.Helper()
	h := &testHub{sessions: newFakeSessions()}
	opts.Sessions = h.sessions
	opts.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	h.adapter = ws.New(opts)
	h.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.adapter.ServeSocket(w, r, notifier, "notifier", func(context.Context) error {
			h.mu.Lock()
			defer h.mu.Unlock()
			return h.recheck
		})
	}))
	t.Cleanup(func() {
		_ = h.adapter.Close()
		h.server.Close()
	})
	return h
}

func (h *testHub) failRecheck(err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.recheck = err
}

// app is a Go client: a test app on one session.
type app struct {
	conn   *websocket.Conn
	frames chan []byte
	closed chan websocket.StatusCode
}

func (h *testHub) dial(t *testing.T, subprotocols ...string) *app {
	t.Helper()
	if subprotocols == nil {
		subprotocols = []string{ws.Subprotocol}
	}
	conn, resp, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(h.server.URL, "http"),
		&websocket.DialOptions{Subprotocols: subprotocols})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close() // the library has read it; closing it is the linter's rule
	}
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	conn.SetReadLimit(4 << 20)
	a := &app{conn: conn, frames: make(chan []byte, 16), closed: make(chan websocket.StatusCode, 1)}
	go func() {
		for {
			_, data, err := conn.Read(context.Background())
			if err != nil {
				a.closed <- websocket.CloseStatus(err)
				return
			}
			a.frames <- data
		}
	}()
	t.Cleanup(func() { _ = conn.CloseNow() })
	return a
}

// waitOpen waits until the hub has recorded n sessions opened.
func (h *testHub) waitOpen(t *testing.T, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if opened, _, _ := h.sessions.counts(); opened >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the hub didn't open %d sessions", n)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (a *app) send(t *testing.T, msg string) {
	t.Helper()
	if err := a.conn.Write(t.Context(), websocket.MessageText, []byte(msg)); err != nil {
		t.Fatalf("Write: %v", err)
	}
}

func (a *app) next(t *testing.T) []byte {
	t.Helper()
	select {
	case f := <-a.frames:
		return f
	case <-time.After(5 * time.Second):
		t.Fatal("no frame from the hub")
		return nil
	}
}

func (a *app) closedWith(t *testing.T, want websocket.StatusCode) {
	t.Helper()
	select {
	case got := <-a.closed:
		if got != want {
			t.Errorf("closed with %d, want %d", got, want)
		}
	case <-time.After(5 * time.Second):
		t.Errorf("not closed, want %d", want)
	}
}

func call(id string) domain.CallRequest {
	return domain.CallRequest{
		ID: domain.CallID(id), App: "notifier", Action: "show_notification",
		Params: []byte(`{"title":"Paid","body":"ord_1"}`),
		Meta:   domain.CallMeta{Rule: "notify-on-order", Event: "evt_01J8Z3", Attempt: 1},
	}
}

// desktop is a websocket app's endpoint. Its bearer token is one the
// adapter must never send (ADR-0030 §6).
var desktop = domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportWebSocket}, Bearer: bearerSentinel}

const bearerSentinel = "ws-sentinel-bearer-61c2"

type sent struct {
	answer domain.Answer
	err    error
}

// sendAsync sends a call and returns where its outcome arrives.
func (h *testHub) sendAsync(ctx context.Context, req domain.CallRequest) <-chan sent {
	out := make(chan sent, 1)
	go func() {
		a, err := h.adapter.Send(ctx, desktop, req)
		out <- sent{a, err}
	}()
	return out
}

func outcome(t *testing.T, ch <-chan sent) sent {
	t.Helper()
	select {
	case s := <-ch:
		return s
	case <-time.After(5 * time.Second):
		t.Fatal("Send didn't return")
		return sent{}
	}
}

// requestID reads the id of a call the hub sent.
func requestID(t *testing.T, frame []byte) string {
	t.Helper()
	var r struct {
		ID     string `json:"id"`
		Method string `json:"method"`
	}
	if err := json.Unmarshal(frame, &r); err != nil || r.Method != "show_notification" {
		t.Fatalf("the hub sent %s, want a call", frame)
	}
	return r.ID
}

func TestNoSubprotocolIsClosedWith1002(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t, "something.else")
	a.closedWith(t, ws.CloseNoSubprotocol)
	if opened, _, _ := h.sessions.counts(); opened != 0 {
		t.Errorf("opened %d sessions, want none", opened)
	}
}

func TestSendWithNoSessionIsUnreachable(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	_, err := h.adapter.Send(t.Context(), desktop, call("call_1"))
	var unreachable *domain.UnreachableError
	if !errors.As(err, &unreachable) {
		t.Errorf("Send = %v, want a *domain.UnreachableError", err)
	}
	if _, err := h.adapter.Send(t.Context(), domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportHTTP, URL: "https://x.example"}}, call("call_1")); err == nil || errors.As(err, &unreachable) {
		t.Errorf("Send to an http app = %v, want an internal error", err)
	}
}

func TestCallIsAnsweredByID(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	first := h.sendAsync(t.Context(), call("call_1"))
	frame := a.next(t)
	if strings.Contains(string(frame), bearerSentinel) {
		t.Errorf("the call holds the endpoint's bearer token: %s", frame)
	}
	id1 := requestID(t, frame)
	second := h.sendAsync(t.Context(), call("call_2"))
	id2 := requestID(t, a.next(t))
	// Answers may come in any order.
	a.send(t, `{"jsonrpc":"2.0","id":"`+id2+`","result":{"shown":true}}`)
	a.send(t, `{"jsonrpc":"2.0","id":"`+id1+`","error":{"code":-32603,"message":"no display"}}`)

	got := outcome(t, second)
	if got.err != nil || string(got.answer.Result) != `{"shown":true}` || got.answer.HTTPStatus != 0 {
		t.Errorf("second call = %+v, %v; want its result with status 0", got.answer, got.err)
	}
	got = outcome(t, first)
	if got.err != nil || got.answer.Error == nil || got.answer.Error.Code != -32603 {
		t.Errorf("first call = %+v, %v; want its error", got.answer, got.err)
	}
}

// TestNullIDAnswersTheOnlyCall: a response with no string id answers the
// only call in flight, and is dropped when there are two.
func TestNullIDAnswersTheOnlyCall(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	one := h.sendAsync(t.Context(), call("call_1"))
	a.next(t)
	a.send(t, `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"the request is not valid JSON"}}`)
	if got := outcome(t, one); got.err != nil || got.answer.Error == nil || got.answer.Error.Code != -32700 {
		t.Errorf("the only call = %+v, %v; want the -32700", got.answer, got.err)
	}

	// The callers give up by cancelling once both calls are on the wire, not
	// by a deadline that a slow machine could pass before they are sent.
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	two, three := h.sendAsync(ctx, call("call_2")), h.sendAsync(ctx, call("call_3"))
	a.next(t)
	a.next(t)
	a.send(t, `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"the request is not valid JSON"}}`)
	// The hub reads frames in order: once it answers this ping, it has
	// handled the null id, and any answer it gave would have arrived.
	a.send(t, `{"jsonrpc":"2.0","id":"p","method":"ping"}`)
	a.next(t)
	for _, ch := range []<-chan sent{two, three} {
		select {
		case got := <-ch:
			t.Fatalf("with two in flight, a call ended before the callers gave up: %+v, %v", got.answer, got.err)
		default:
		}
	}
	cancel()
	for _, ch := range []<-chan sent{two, three} {
		if got := outcome(t, ch); !errors.Is(got.err, context.Canceled) {
			t.Errorf("with two in flight = %+v, %v; want the cancel: the frame is dropped", got.answer, got.err)
		}
	}
}

func TestBadResponseIsChecked(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	one := h.sendAsync(t.Context(), call("call_1"))
	id := requestID(t, a.next(t))
	a.send(t, `{"jsonrpc":"2.0","id":"`+id+`","result":{},"error":{"code":1,"message":"m"}}`)
	var bad *domain.BadResponseError
	if got := outcome(t, one); !errors.As(got.err, &bad) || bad.HTTPStatus != 0 {
		t.Errorf("Send = %v, want a *domain.BadResponseError with status 0", got.err)
	}
}

func TestLateAnswerIsDropped(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	// The caller gives up by cancelling once the call is on the wire. A
	// deadline would race the write: on a slow machine it could pass first,
	// and no frame would ever arrive.
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	late := h.sendAsync(ctx, call("call_1"))
	id := requestID(t, a.next(t))
	cancel()
	if got := outcome(t, late); !errors.Is(got.err, context.Canceled) {
		t.Fatalf("Send = %v, want the cancel", got.err)
	}
	a.send(t, `{"jsonrpc":"2.0","id":"`+id+`","result":{}}`)

	// The session goes on: a ping is still answered.
	a.send(t, `{"jsonrpc":"2.0","id":"p1","method":"ping"}`)
	if got := string(a.next(t)); got != `{"jsonrpc":"2.0","id":"p1","result":{}}` {
		t.Errorf("after a late answer, the hub sent %s, want the pong", got)
	}
}

func TestPingAndOtherRequests(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	a.send(t, `{"jsonrpc":"2.0","id":"ping-7","method":"ping"}`)
	if got := string(a.next(t)); got != `{"jsonrpc":"2.0","id":"ping-7","result":{}}` {
		t.Errorf("ping answered with %s", got)
	}
	a.send(t, `{"jsonrpc":"2.0","id":"x","method":"tools/list"}`)
	var reply struct {
		ID    string `json:"id"`
		Error struct {
			Code int `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(a.next(t), &reply); err != nil || reply.ID != "x" || reply.Error.Code != -32601 {
		t.Errorf("another method answered with %+v, %v; want -32601", reply, err)
	}
}

func TestBinaryFrameIsClosedWith1003(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)
	if err := a.conn.Write(t.Context(), websocket.MessageBinary, []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	a.closedWith(t, ws.CloseBinary)
}

func TestFrameOver1MiBIsClosedWith1009(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)
	big := `{"jsonrpc":"2.0","id":"p","method":"ping","x":"` + strings.Repeat("a", 1<<20) + `"}`
	_ = a.conn.Write(t.Context(), websocket.MessageText, []byte(big))
	a.closedWith(t, ws.CloseTooBig)
}

func TestSilenceIsClosedWith4008(t *testing.T) {
	t.Parallel()
	const silence = 600 * time.Millisecond
	clock := newFakeClock()
	h := newTestHub(t, ws.Options{Silence: silence, Clock: clock})
	a := h.dial(t)
	h.waitOpen(t, 1)
	clock.waitArmed(t, 2) // the recheck ticker and the silence timer

	// A frame at 400ms starts the count again, so the timer that fires at
	// 600ms finds the session quiet for only 200ms and sets itself again.
	clock.Advance(400 * time.Millisecond)
	a.send(t, `{"jsonrpc":"2.0","id":"p","method":"ping"}`)
	a.next(t)
	clock.Advance(200 * time.Millisecond)
	clock.waitArmed(t, 1)
	select {
	case code := <-a.closed:
		t.Fatalf("closed with %d while a frame was less than Silence old", code)
	default:
	}

	// No frame since 400ms: the timer set for 1000ms finds Silence passed.
	clock.Advance(400 * time.Millisecond)
	a.closedWith(t, ws.CloseSilent)
	select {
	case <-h.sessions.closedCh:
	case <-time.After(5 * time.Second):
		t.Error("Closed didn't run")
	}
}

func TestRecheckFailures(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		err  error
		want websocket.StatusCode
	}{
		{domain.ErrUnauthenticated, ws.CloseUnauthenticated},
		{&domain.ForbiddenError{Scope: domain.ScopeActionsServe}, ws.CloseForbidden},
		{&domain.NotWebSocketError{App: "notifier", Kind: domain.TransportHTTP}, ws.CloseForbidden},
	} {
		h := newTestHub(t, ws.Options{Recheck: 50 * time.Millisecond})
		a := h.dial(t)
		h.waitOpen(t, 1)
		h.failRecheck(tt.err)
		a.closedWith(t, tt.want)
	}
}

func TestOpenedFailureCloses(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		err  error
		want websocket.StatusCode
	}{
		{&domain.NotWebSocketError{App: "notifier", Kind: domain.TransportHTTP}, ws.CloseForbidden},
		{errors.New("disk I/O error"), ws.CloseStoreFailed},
	} {
		h := newTestHub(t, ws.Options{})
		h.sessions.openErr = tt.err
		a := h.dial(t)
		a.closedWith(t, tt.want)
		if _, _, closed := h.sessions.counts(); closed != 0 {
			t.Errorf("Closed ran %d times for a session that never opened", closed)
		}
	}
}

// TestNewestSessionTakesCalls: a ninth session closes the oldest with 4009,
// and the newest takes each call.
func TestNewestSessionTakesCalls(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	var apps []*app
	for i := range ws.DefaultMaxSessions + 1 {
		apps = append(apps, h.dial(t))
		h.waitOpen(t, i+1)
	}
	apps[0].closedWith(t, ws.CloseReplaced)

	newest := apps[len(apps)-1]
	got := h.sendAsync(t.Context(), call("call_1"))
	id := requestID(t, newest.next(t))
	newest.send(t, `{"jsonrpc":"2.0","id":"`+id+`","result":{}}`)
	if s := outcome(t, got); s.err != nil {
		t.Errorf("Send = %v", s.err)
	}
	if _, _, closed := h.sessions.counts(); closed != 0 {
		t.Errorf("Closed ran with sessions still open")
	}
}

func TestSessionClosedMidCall(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a := h.dial(t)
	h.waitOpen(t, 1)

	got := h.sendAsync(t.Context(), call("call_1"))
	a.next(t)
	_ = a.conn.Close(websocket.StatusNormalClosure, "quit")
	if s := outcome(t, got); !errors.Is(s.err, domain.ErrSessionClosed) {
		t.Errorf("Send = %v, want domain.ErrSessionClosed", s.err)
	}
	select {
	case <-h.sessions.closedCh:
	case <-time.After(5 * time.Second):
		t.Error("Closed didn't run after the app's last session closed")
	}
}

func TestCloseSends1001AndRunsClosed(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{})
	a, b := h.dial(t), h.dial(t)
	h.waitOpen(t, 2)

	if err := h.adapter.Close(); err != nil {
		t.Fatal(err)
	}
	a.closedWith(t, ws.CloseGoingAway)
	b.closedWith(t, ws.CloseGoingAway)
	if _, _, closed := h.sessions.counts(); closed != 1 {
		t.Errorf("Closed ran %d times, want once, for the app's last session", closed)
	}
}

func TestContactIsSeenAtMostEverySeenEvery(t *testing.T) {
	t.Parallel()
	h := newTestHub(t, ws.Options{SeenEvery: time.Hour})
	a := h.dial(t)
	h.waitOpen(t, 1)
	for range 3 {
		a.send(t, `{"jsonrpc":"2.0","id":"p","method":"ping"}`)
		a.next(t)
	}
	if _, seen, _ := h.sessions.counts(); seen != 0 {
		t.Errorf("Seen ran %d times within SeenEvery of the open, want none", seen)
	}

	h2 := newTestHub(t, ws.Options{SeenEvery: time.Nanosecond})
	b := h2.dial(t)
	h2.waitOpen(t, 1)
	b.send(t, `{"jsonrpc":"2.0","id":"p","method":"ping"}`)
	b.next(t)
	if _, seen, _ := h2.sessions.counts(); seen != 1 {
		t.Errorf("Seen ran %d times, want once per frame past SeenEvery", seen)
	}
}
