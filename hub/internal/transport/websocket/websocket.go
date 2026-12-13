// Package websocket sends the hub's calls to "websocket" apps over the
// sessions they open to the hub, as spec README §7 "Over WebSocket"
// describes (ADR-0031). It implements core.Caller for websocket apps, and
// runs the sessions that transport/httpapi hands it once it has
// authenticated and admitted them.
//
// It checks only the protocol, with transport/callmsg, the messages it
// shares with transport/jsonrpc. Whether the params and the result match
// the app's manifest is core's job.
//
// It is the only package that imports github.com/coder/websocket.
package websocket

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/callmsg"
)

// Subprotocol is the WebSocket subprotocol of spec 0.1's binding.
const Subprotocol = "koopla.v1"

// The close codes the hub sends (spec README §7, ADR-0031 §2).
const (
	CloseGoingAway       = websocket.StatusGoingAway       // 1001: the hub is stopping
	CloseNoSubprotocol   = websocket.StatusProtocolError   // 1002: no koopla.v1
	CloseBinary          = websocket.StatusUnsupportedData // 1003: a binary frame
	CloseTooBig          = websocket.StatusMessageTooBig   // 1009: a frame over 1 MiB
	CloseStoreFailed     = websocket.StatusInternalError   // 1011: the session couldn't be recorded
	CloseUnauthenticated = websocket.StatusCode(4001)      // the token no longer authenticates
	CloseForbidden       = websocket.StatusCode(4003)      // the session is no longer allowed
	CloseSilent          = websocket.StatusCode(4008)      // no frame for Silence
	CloseReplaced        = websocket.StatusCode(4009)      // the app opened more than MaxSessions
)

// The limits of ADR-0031 §2 and §3.
const (
	DefaultSilence     = 60 * time.Second
	DefaultRecheck     = 5 * time.Second
	DefaultSeenEvery   = 25 * time.Second
	DefaultMaxSessions = 8
)

// Sessions is what the adapter records about sessions: the core.Sessions
// methods it calls. Each takes the principal the session was admitted as.
type Sessions interface {
	Opened(ctx context.Context, who domain.Principal, app domain.AppID) error
	Seen(ctx context.Context, who domain.Principal, app domain.AppID) error
	Closed(ctx context.Context, who domain.Principal, app domain.AppID, lastFrame time.Time) error
}

// Options configure an Adapter. The zero limits are the defaults.
type Options struct {
	Sessions Sessions
	// Now is the clock contact is recorded at. Nil means time.Now.
	Now func() time.Time
	// Clock times the sessions: their silence and their recheck. Nil means
	// the system clock.
	Clock Clock
	// Log gets one Info line per session opened or closed, and one Warn
	// line per frame dropped. Nil means slog.Default.
	Log *slog.Logger
	// Silence is how long a session may go without a frame from the app
	// before the hub closes it with 4008.
	Silence time.Duration
	// Recheck is how often a session's credential is checked again.
	Recheck time.Duration
	// SeenEvery is the least time between two Seen writes for one app.
	SeenEvery time.Duration
	// MaxSessions is how many sessions an app may have open.
	MaxSessions int
}

// Adapter runs websocket apps' sessions and sends their calls. It is safe
// for concurrent use.
type Adapter struct {
	sessions  Sessions
	now       func() time.Time
	clock     Clock
	log       *slog.Logger
	silence   time.Duration
	recheck   time.Duration
	seenEvery time.Duration
	max       int

	ids     atomic.Int64
	running sync.WaitGroup

	mu      sync.Mutex
	closing bool
	apps    map[domain.AppID]*appSessions
}

// New returns an Adapter.
func New(opts Options) *Adapter {
	a := &Adapter{
		sessions:  opts.Sessions,
		now:       opts.Now,
		clock:     opts.Clock,
		log:       opts.Log,
		silence:   opts.Silence,
		recheck:   opts.Recheck,
		seenEvery: opts.SeenEvery,
		max:       opts.MaxSessions,
		apps:      map[domain.AppID]*appSessions{},
	}
	if a.now == nil {
		a.now = time.Now
	}
	if a.clock == nil {
		a.clock = systemClock{}
	}
	if a.log == nil {
		a.log = slog.Default()
	}
	if a.silence <= 0 {
		a.silence = DefaultSilence
	}
	if a.recheck <= 0 {
		a.recheck = DefaultRecheck
	}
	if a.seenEvery <= 0 {
		a.seenEvery = DefaultSeenEvery
	}
	if a.max <= 0 {
		a.max = DefaultMaxSessions
	}
	return a
}

// appSessions are one app's open sessions, oldest first. Its lock is held
// around adding or removing a session and the Opened or Closed that goes
// with it, so an app's writes commit in the order its sessions opened and
// closed (ADR-0031 §3).
type appSessions struct {
	mu       sync.Mutex
	open     []*session
	seenMu   sync.Mutex
	lastSeen time.Time // when Seen or Opened last wrote contact
}

func (a *Adapter) app(id domain.AppID) *appSessions {
	a.mu.Lock()
	defer a.mu.Unlock()
	s, ok := a.apps[id]
	if !ok {
		s = &appSessions{}
		a.apps[id] = s
	}
	return s
}

// newest returns the app's newest open session, which takes each new call,
// or nil.
func (a *Adapter) newest(id domain.AppID) *session {
	a.mu.Lock()
	as, ok := a.apps[id]
	a.mu.Unlock()
	if !ok {
		return nil
	}
	as.mu.Lock()
	defer as.mu.Unlock()
	for i := len(as.open) - 1; i >= 0; i-- {
		if !as.open[i].isClosing() {
			return as.open[i]
		}
	}
	return nil
}

// errNoSession is why a call to an app with no open session isn't sent.
var errNoSession = errors.New("the app has no open WebSocket session")

// Send writes one attempt of a call on the app's newest session and waits
// for its answer. It implements core.Caller (ADR-0031 §6):
//
//   - an Answer, with HTTPStatus 0, when the app answered on the session
//   - a *domain.BadResponseError when what it answered isn't a response to
//     the call
//   - a *domain.UnreachableError when the app has no session, or the write
//     failed: nothing was sent
//   - an error wrapping domain.ErrSessionClosed when the session closed
//     after the call was written
//   - ctx's error when ctx ended first
//
// A request the hub builds that breaks call.schema.json is a bug in the hub,
// and comes back as a plain error. endpoint's bearer token is never sent:
// only an MCP server is given one (ADR-0030 §6).
func (a *Adapter) Send(ctx context.Context, endpoint domain.Endpoint, req domain.CallRequest) (domain.Answer, error) {
	to := endpoint.Transport
	if to.Kind != domain.TransportWebSocket {
		return domain.Answer{}, fmt.Errorf("websocket: the transport %q is not websocket", to.Kind)
	}
	body, err := callmsg.Request(req)
	if err != nil {
		return domain.Answer{}, err
	}
	s := a.newest(req.App)
	if s == nil {
		return domain.Answer{}, &domain.UnreachableError{Err: errNoSession}
	}
	answers, ok := s.register(req.ID)
	if !ok {
		return domain.Answer{}, &domain.UnreachableError{
			Err: fmt.Errorf("session %s is closing, or has call %s in flight", s.id, req.ID),
		}
	}
	defer s.unregister(req.ID)

	if err := s.conn.Write(ctx, websocket.MessageText, body); err != nil {
		if ctx.Err() != nil {
			return domain.Answer{}, fmt.Errorf("websocket: write call %s: %w", req.ID, err)
		}
		return domain.Answer{}, &domain.UnreachableError{Err: err}
	}
	select {
	case raw := <-answers:
		return callmsg.Answer(req.ID, 0, raw)
	case <-ctx.Done():
		return domain.Answer{}, fmt.Errorf("websocket: wait for call %s: %w", req.ID, context.Cause(ctx))
	case <-s.done:
		// An answer that came in as the session closed still counts.
		select {
		case raw := <-answers:
			return callmsg.Answer(req.ID, 0, raw)
		default:
			return domain.Answer{}, fmt.Errorf("websocket: session %s: %w", s.id, domain.ErrSessionClosed)
		}
	}
}

// ServeSocket upgrades an authenticated, admitted request for app to a
// session, and runs it until it closes. who is the principal it was
// admitted as. recheck authenticates the request's credential again and
// admits it again; the session runs it every Recheck, and closes with 4001
// when it fails with domain.ErrUnauthenticated, or 4003 when admission
// fails (ADR-0031 §3).
//
// It answers the upgrade itself, so the caller writes nothing after it.
func (a *Adapter) ServeSocket(w http.ResponseWriter, r *http.Request, who domain.Principal, app domain.AppID,
	recheck func(context.Context) error,
) {
	a.mu.Lock()
	if a.closing {
		a.mu.Unlock()
		http.Error(w, "the hub is stopping", http.StatusServiceUnavailable)
		return
	}
	a.running.Add(1)
	a.mu.Unlock()
	defer a.running.Done()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{Subprotocol}})
	if err != nil {
		a.log.Warn("a WebSocket upgrade failed", "app", app, "error", err)
		return
	}
	id := "ws_" + strconv.FormatInt(a.ids.Add(1), 10)
	if conn.Subprotocol() != Subprotocol {
		a.log.Info("a WebSocket session was refused", "app", app, "session", id, "code", int(CloseNoSubprotocol))
		_ = conn.Close(CloseNoSubprotocol, "offer the koopla.v1 subprotocol")
		return
	}
	conn.SetReadLimit(callmsg.MaxBytes)

	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	defer cancel()
	s := &session{
		id: id, app: app, who: who, conn: conn,
		calls: map[domain.CallID]chan []byte{}, done: make(chan struct{}), closed: make(chan struct{}),
		opened: a.clock.Now(),
	}
	s.lastFrame.Store(a.now().UnixMilli())
	if err := a.open(ctx, s); err != nil {
		code, reason := admissionClose(err)
		if code == 0 {
			code, reason = CloseStoreFailed, "the hub failed to record the session"
		}
		a.log.Warn("a WebSocket session could not open", "app", app, "session", id, "code", int(code), "error", err)
		_ = conn.Close(code, reason)
		return
	}
	a.log.Info("a WebSocket session opened", "app", app, "session", id)

	a.run(ctx, s, recheck)
	<-s.closed
	close(s.done)
	a.remove(ctx, s)
	a.log.Info("a WebSocket session closed", "app", app, "session", id, "code", int(s.closeCode()))
}

// Close closes every session with 1001 and waits until each has ended and
// its app's Closed has run. New sessions are refused from the start. cmd
// calls it after the dispatcher has drained, before the store closes.
func (a *Adapter) Close() error {
	a.mu.Lock()
	a.closing = true
	var all []*session
	for _, as := range a.apps {
		as.mu.Lock()
		all = append(all, as.open...)
		as.mu.Unlock()
	}
	a.mu.Unlock()
	for _, s := range all {
		s.close(CloseGoingAway, "the hub is stopping")
	}
	a.running.Wait()
	return nil
}

// open runs Opened and adds the session, under the app's lock. Past
// MaxSessions it closes the oldest with 4009.
func (a *Adapter) open(ctx context.Context, s *session) error {
	as := a.app(s.app)
	as.mu.Lock()
	defer as.mu.Unlock()
	if err := a.sessions.Opened(ctx, s.who, s.app); err != nil {
		return err
	}
	as.seenMu.Lock()
	as.lastSeen = a.now()
	as.seenMu.Unlock()
	as.open = append(as.open, s)
	var live []*session
	for _, o := range as.open {
		if !o.isClosing() {
			live = append(live, o)
		}
	}
	if len(live) > a.max {
		live[0].close(CloseReplaced, "the app opened a newer session")
	}
	return nil
}

// remove takes the session out, and runs Closed when it was the app's last.
func (a *Adapter) remove(ctx context.Context, s *session) {
	as := a.app(s.app)
	as.mu.Lock()
	defer as.mu.Unlock()
	for i, o := range as.open {
		if o == s {
			as.open = append(as.open[:i], as.open[i+1:]...)
			break
		}
	}
	if len(as.open) > 0 {
		return
	}
	if err := a.sessions.Closed(ctx, s.who, s.app, time.UnixMilli(s.lastFrame.Load())); err != nil {
		a.log.Warn("the hub failed to record that a WebSocket session closed", "app", s.app, "session", s.id, "error", err)
	}
}

// run reads the session's frames, closes it after Silence without one, and
// checks its credential every Recheck, until it closes.
func (a *Adapter) run(ctx context.Context, s *session, recheck func(context.Context) error) {
	var timers sync.WaitGroup
	stop := make(chan struct{})
	timers.Go(func() { a.watch(ctx, s, recheck, stop) })
	defer timers.Wait()
	defer close(stop)

	for {
		typ, data, err := s.conn.Read(ctx)
		if err != nil {
			if code := websocket.CloseStatus(err); code != -1 {
				s.closedWith(code)
			} else {
				s.closedWith(websocket.StatusAbnormalClosure)
			}
			s.close(0, "")
			return
		}
		s.lastFrame.Store(a.now().UnixMilli())
		s.heard.Store(int64(a.clock.Now().Sub(s.opened)))
		a.seen(ctx, s)
		if typ != websocket.MessageText {
			s.close(CloseBinary, "send JSON-RPC messages as text frames")
			continue
		}
		a.frame(ctx, s, data)
	}
}

// watch closes the session after Silence without a frame, and when its
// credential no longer passes, until stop.
func (a *Adapter) watch(ctx context.Context, s *session, recheck func(context.Context) error, stop <-chan struct{}) {
	check := a.clock.NewTicker(a.recheck)
	defer check.Stop()
	silence := a.clock.NewTimer(a.silence)
	defer silence.Stop()
	for {
		select {
		case <-stop:
			return
		case <-silence.C():
			quiet := a.clock.Now().Sub(s.opened) - time.Duration(s.heard.Load())
			if quiet < a.silence {
				silence.Reset(a.silence - quiet)
				continue
			}
			s.close(CloseSilent, "no frame for "+a.silence.String())
		case <-check.C():
			if err := recheck(ctx); err != nil {
				code, reason := admissionClose(err)
				if code == 0 {
					a.log.Warn("the hub failed to check a WebSocket session again", "app", s.app, "session", s.id, "error", err)
					continue
				}
				s.close(code, reason)
			}
		}
	}
}

// admissionClose maps an authentication or admission failure to its close
// code, and returns 0 for any other error: the hub's own.
func admissionClose(err error) (websocket.StatusCode, string) {
	var (
		forbidden    *domain.ForbiddenError
		notFound     *domain.NotFoundError
		notWebSocket *domain.NotWebSocketError
	)
	switch {
	case errors.Is(err, domain.ErrUnauthenticated):
		return CloseUnauthenticated, "the token no longer authenticates"
	case errors.As(err, &forbidden), errors.As(err, &notFound), errors.As(err, &notWebSocket):
		return CloseForbidden, "the session is no longer allowed"
	default:
		return 0, ""
	}
}

// seen records contact for the session's app, at most once every
// SeenEvery.
func (a *Adapter) seen(ctx context.Context, s *session) {
	as := a.app(s.app)
	now := a.now()
	as.seenMu.Lock()
	due := now.Sub(as.lastSeen) >= a.seenEvery
	if due {
		as.lastSeen = now
	}
	as.seenMu.Unlock()
	if !due {
		return
	}
	if err := a.sessions.Seen(ctx, s.who, s.app); err != nil {
		a.log.Warn("the hub failed to record contact on a WebSocket session", "app", s.app, "session", s.id, "error", err)
	}
}

// frame is the part of a message the adapter reads to route it.
type frame struct {
	ID     json.RawMessage `json:"id"`
	Method json.RawMessage `json:"method"`
}

// pong is the hub's answer to an app's ping, with the ping's id.
const pong = `{"jsonrpc":"2.0","id":%s,"result":{}}`

// methodNotFound is the hub's answer to any other request from the app.
const methodNotFound = `{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"the hub takes only ping from an app"}}`

// frame handles one text frame: a request from the app, which is a ping,
// or a response to a call in flight (ADR-0031 §2).
func (a *Adapter) frame(ctx context.Context, s *session, data []byte) {
	var f frame
	readable := json.Unmarshal(data, &f) == nil
	if readable && f.Method != nil {
		a.request(ctx, s, f)
		return
	}
	// A null id decodes into a string without an error, so look for the
	// quote first.
	var id string
	if raw := bytes.TrimSpace(f.ID); readable && len(raw) > 0 && raw[0] == '"' && json.Unmarshal(raw, &id) == nil {
		if !s.answer(domain.CallID(id), data) {
			a.log.Warn("dropped a WebSocket response", "app", s.app, "session", s.id, "reason", "no call in flight has its id")
		}
		return
	}
	if !s.answerOnly(data) {
		a.log.Warn("dropped a WebSocket response", "app", s.app, "session", s.id,
			"reason", "it has no string id, and the session hasn't exactly one call in flight")
	}
}

// request answers a request from the app: ping with an empty result, and
// anything else with -32601. A notification, with no id, gets no answer.
func (a *Adapter) request(ctx context.Context, s *session, f frame) {
	id := bytes.TrimSpace(f.ID)
	if len(id) == 0 {
		a.log.Warn("dropped a WebSocket request", "app", s.app, "session", s.id, "reason", "it has no id")
		return
	}
	var method string
	reply := fmt.Appendf(nil, methodNotFound, id)
	if json.Unmarshal(f.Method, &method) == nil && method == "ping" && id[0] == '"' {
		reply = fmt.Appendf(nil, pong, id)
	}
	if err := s.conn.Write(ctx, websocket.MessageText, reply); err != nil {
		s.close(0, "")
	}
}

// session is one open, admitted WebSocket (ADR-0031 §3).
type session struct {
	id   string
	app  domain.AppID
	who  domain.Principal
	conn *websocket.Conn

	// lastFrame is when the app last sent a frame, in Unix ms of the hub's
	// clock, for presence. heard is the same moment on the monotonic clock,
	// in ns since the session opened, for the silence timer.
	lastFrame atomic.Int64
	opened    time.Time
	heard     atomic.Int64

	mu      sync.Mutex
	calls   map[domain.CallID]chan []byte // the calls in flight
	closing bool
	code    websocket.StatusCode
	once    sync.Once
	closed  chan struct{} // closed once the hub's close handshake ended
	// done is closed once the session has stopped reading: calls in flight
	// on it have ended.
	done chan struct{}
}

// register adds a call in flight, and returns where its answer arrives.
func (s *session) register(id domain.CallID) (<-chan []byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closing {
		return nil, false
	}
	if _, dup := s.calls[id]; dup {
		return nil, false
	}
	ch := make(chan []byte, 1)
	s.calls[id] = ch
	return ch, true
}

func (s *session) unregister(id domain.CallID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.calls, id)
}

// answer hands data to the call in flight with id, and reports whether
// there was one.
func (s *session) answer(id domain.CallID, data []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch, ok := s.calls[id]
	if !ok {
		return false
	}
	delete(s.calls, id)
	ch <- data
	return true
}

// answerOnly hands data to the only call in flight, and reports whether
// there was exactly one.
func (s *session) answerOnly(data []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.calls) != 1 {
		return false
	}
	for id, ch := range s.calls {
		delete(s.calls, id)
		ch <- data
	}
	return true
}

func (s *session) isClosing() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closing
}

// closedWith records the code the session closed with, unless the hub
// already chose one.
func (s *session) closedWith(code websocket.StatusCode) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.code == 0 {
		s.code = code
	}
}

func (s *session) closeCode() websocket.StatusCode {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.code
}

// close starts closing the session once: with code and reason, or at once
// when code is 0. The read loop then ends.
func (s *session) close(code websocket.StatusCode, reason string) {
	s.once.Do(func() {
		s.mu.Lock()
		s.closing = true
		if code != 0 && s.code == 0 {
			s.code = code
		}
		s.mu.Unlock()
		go func() {
			defer close(s.closed)
			if code == 0 {
				_ = s.conn.CloseNow()
				return
			}
			_ = s.conn.Close(code, reason)
		}()
	})
}
