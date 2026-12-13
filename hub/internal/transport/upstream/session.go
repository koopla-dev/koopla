package upstream

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/callmsg"
)

// subprotocol is the WebSocket subprotocol of spec 0.1's binding.
const subprotocol = "koopla.v1"

// The close codes a team hub sends that the session tells apart
// (ADR-0031 §2).
const (
	closeUnauthenticated = websocket.StatusCode(4001)
	closeForbidden       = websocket.StatusCode(4003)
)

// Open opens a session for the linked app app on the team hub, as a
// websocket app does: GET /api/v1/apps/{app}/socket with the link's token
// and the koopla.v1 subprotocol. Each call frame goes to relay, which runs
// to its end even after the session closes; its answer then is dropped
// with a Warn line.
func (c *Client) Open(ctx context.Context, hub string, secret domain.Secret, app domain.AppID, relay core.Relay) (core.UpstreamSession, error) {
	u, err := url.Parse(hub + "/api/v1/apps/" + url.PathEscape(string(app)) + "/socket")
	if err != nil {
		return nil, err
	}
	client, err := c.egress.For(u)
	if err != nil {
		return nil, unreachable(hub, err)
	}
	dialCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	conn, resp, err := websocket.Dial(dialCtx, u.String(), &websocket.DialOptions{
		HTTPClient:   client,
		HTTPHeader:   http.Header{"Authorization": {"Bearer " + secret.Reveal()}, "User-Agent": {c.userAgent}},
		Subprotocols: []string{subprotocol},
	})
	if resp != nil && resp.Body != nil {
		// Empty after an upgrade; at most the start of any other answer.
		defer func() { _ = resp.Body.Close() }()
	}
	if err != nil {
		if resp != nil && resp.StatusCode != http.StatusSwitchingProtocols {
			var raw []byte
			if resp.Body != nil {
				raw, _ = io.ReadAll(resp.Body)
			}
			return nil, answered(hub, resp.StatusCode, resp.Header, raw)
		}
		return nil, unreachable(hub, err)
	}
	if conn.Subprotocol() != subprotocol {
		_ = conn.Close(websocket.StatusProtocolError, "koopla.v1 only")
		return nil, &domain.UpstreamUnreachableError{
			Cause: domain.UpstreamError{Code: domain.UpstreamRefused, Detail: domain.UpstreamHost(hub) + " didn't take the koopla.v1 subprotocol"},
			Err:   errors.New("upstream: no subprotocol"),
		}
	}
	conn.SetReadLimit(callmsg.MaxBytes)
	local := app
	if _, name, ok := domain.LinkOf(app); ok {
		local = name
	}
	s := &session{
		client: c, conn: conn, hub: hub, app: app, local: local, relay: relay,
		done: make(chan struct{}), pongs: make(chan string, 1),
	}
	go s.run(context.WithoutCancel(ctx))
	return s, nil
}

// session is one open session. Its reader takes call frames and pongs, and
// its pinger drops it when a pong is late.
type session struct {
	client *Client
	conn   *websocket.Conn
	hub    string
	app    domain.AppID
	// local is the app's id on this hub, which the words name.
	local domain.AppID
	relay core.Relay

	done  chan struct{}
	pongs chan string
	pings atomic.Int64
	calls sync.WaitGroup

	mu      sync.Mutex
	err     error
	closing bool
}

func (s *session) Done() <-chan struct{} { return s.done }

func (s *session) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

// Close waits for the relayed calls, up to ctx, then closes with 1000.
func (s *session) Close(ctx context.Context) {
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()
	answered := make(chan struct{})
	go func() {
		s.calls.Wait()
		close(answered)
	}()
	select {
	case <-answered:
	case <-ctx.Done():
	case <-s.done:
	}
	_ = s.conn.Close(websocket.StatusNormalClosure, "the app is offline on its hub")
	<-s.done
}

// run reads frames and pings until the session ends, then records why.
// Only Close and the team hub end it: ctx carries no deadline.
func (s *session) run(ctx context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	late := make(chan struct{})
	go s.ping(ctx, late)
	reads := make(chan error, 1)
	go func() { reads <- s.read(ctx) }()
	var err error
	select {
	case err = <-reads:
	case <-late:
		_ = s.conn.Close(websocket.StatusGoingAway, "no pong")
		err = &domain.UpstreamUnreachableError{
			Cause: domain.UpstreamError{Code: domain.UpstreamSessionUnanswered, Detail: "The session for " + string(s.local) + " stopped answering"},
			Err:   errors.Join(errors.New("upstream: no pong"), <-reads),
		}
	}
	s.mu.Lock()
	if s.closing {
		err = nil
	} else {
		err = s.closeError(err)
	}
	s.err = err
	s.mu.Unlock()
	close(s.done)
}

// closeError says why the team hub's side ended the session.
func (s *session) closeError(err error) error {
	var unreached *domain.UpstreamUnreachableError
	if errors.As(err, &unreached) {
		return err
	}
	host := domain.UpstreamHost(s.hub)
	code := websocket.CloseStatus(err)
	if code == closeUnauthenticated {
		return &domain.UpstreamProblemError{Hub: s.hub, Status: http.StatusUnauthorized, Code: "unauthenticated", Detail: "the link's token no longer authenticates"}
	}
	if code == closeForbidden {
		return &domain.UpstreamProblemError{Hub: s.hub, Status: http.StatusForbidden, Code: "forbidden", Detail: "the session is no longer allowed"}
	}
	if code == websocket.StatusGoingAway {
		return &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{Code: domain.UpstreamRestarting, Detail: host + " is restarting"}, Err: err}
	}
	return &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{Code: domain.UpstreamUnreachable, Detail: "Can't reach " + host + ": the connection dropped"}, Err: err}
}

// ping sends a ping every PingEvery, and signals late when its pong doesn't
// come within PongWithin.
func (s *session) ping(ctx context.Context, late chan<- struct{}) {
	ticker := time.NewTicker(s.client.pingEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		id := fmt.Sprintf("ping-%d", s.pings.Add(1))
		if s.write(ctx, fmt.Appendf(nil, `{"jsonrpc":"2.0","id":%q,"method":"ping"}`, id)) != nil {
			return
		}
		wait := time.NewTimer(s.client.pongWithin)
		select {
		case <-ctx.Done():
			wait.Stop()
			return
		case got := <-s.pongs:
			wait.Stop()
			if got != id {
				continue
			}
		case <-wait.C:
			close(late)
			return
		}
	}
}

// frame is the part of a message from the team hub the session reads.
type frame struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Meta   struct {
		Rule    string `json:"rule"`
		Event   string `json:"event"`
		Attempt int    `json:"attempt"`
	} `json:"meta"`
}

// read takes frames until the connection ends.
func (s *session) read(ctx context.Context) error {
	for {
		kind, data, err := s.conn.Read(ctx)
		if err != nil {
			return err
		}
		var f frame
		if kind != websocket.MessageText || json.Unmarshal(data, &f) != nil {
			s.client.log.Warn("the team hub sent a frame the local hub can't read", "app", s.app)
			continue
		}
		var id string
		if json.Unmarshal(f.ID, &id) != nil {
			continue
		}
		if f.Method == "" {
			// A pong.
			select {
			case s.pongs <- id:
			default:
			}
			continue
		}
		req := domain.CallRequest{
			ID: domain.CallID(id), Action: f.Method, Params: f.Params,
			Meta: domain.CallMeta{Rule: f.Meta.Rule, Event: f.Meta.Event, Attempt: f.Meta.Attempt},
		}
		s.calls.Go(func() { s.answer(req) })
	}
}

// answer relays one call and sends its answer, if any.
func (s *session) answer(req domain.CallRequest) {
	answer, send := s.relay(context.Background(), req)
	if !send {
		return
	}
	if err := s.write(context.Background(), answer); err != nil {
		s.client.log.Warn("the local hub couldn't send a relayed call's answer to the team hub: the session had closed",
			"app", s.app, "call", req.ID, "error", strings.TrimSpace(err.Error()))
	}
}

func (s *session) write(ctx context.Context, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, s.client.timeout)
	defer cancel()
	return s.conn.Write(ctx, websocket.MessageText, data)
}
