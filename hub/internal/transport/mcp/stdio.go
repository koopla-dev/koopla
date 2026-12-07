package mcp

import (
	"context"
	"errors"
	"io"
	"os"
	"runtime"
	"sync"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// stdioServer keeps one configured server running: one child process, and
// one SDK session over its stdin and stdout that every call shares
// (ADR-0025 §2).
type stdioServer struct {
	conf domain.MCPServer
	a    *Adapter

	mu      sync.Mutex
	session *sdk.ClientSession // nil while the server isn't running
}

// ErrAlreadyRunning is returned by a second Run.
var ErrAlreadyRunning = errors.New("mcp: Run was already called")

// Run starts every stdio server the MCP config declares and keeps each
// running: one that exits is started again after 1 s, 2 s, 4 s and so on,
// up to 60 s, and the delay resets once a process has run for 60 s. When
// ctx ends, Run stops them all, each by closing its stdin, then SIGTERM,
// then SIGKILL, 5 s apart, and returns once they have exited. Calls to stdio
// apps are unreachable while Run isn't running them.
func (a *Adapter) Run(ctx context.Context) error {
	if !a.running.CompareAndSwap(false, true) {
		return ErrAlreadyRunning
	}
	var wg sync.WaitGroup
	for _, s := range a.servers {
		wg.Go(func() { s.run(ctx) })
	}
	wg.Wait()
	return nil
}

// current returns the running server's session, or nil.
func (s *stdioServer) current() *sdk.ClientSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.session
}

func (s *stdioServer) set(session *sdk.ClientSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.session = session
}

// run starts the server again each time it exits, until ctx ends.
func (s *stdioServer) run(ctx context.Context) {
	t := s.a.timing
	delay := minRestartDelay
	for {
		started := t.now()
		s.serve(ctx)
		if ctx.Err() != nil {
			return
		}
		if t.now().Sub(started) >= resetAfter {
			delay = minRestartDelay
		}
		s.a.log.Info("restarting an MCP server", "app", s.conf.App, "in", delay)
		if t.sleep(ctx, delay) != nil {
			return
		}
		delay = min(2*delay, maxRestartDelay)
	}
}

// serve runs one process of the server, from its start until it exits or
// ctx ends, and stops it.
func (s *stdioServer) serve(ctx context.Context) {
	a, app := s.a, s.conf.App
	log := a.log.With("app", app)
	c, err := startChild(s.conf, environment(runtime.GOOS, os.LookupEnv, s.conf.Env), log)
	if err != nil {
		log.Warn("an MCP server didn't start", "error", err)
		return
	}

	connectCtx, cancel := context.WithTimeout(ctx, connectTimeout)
	transport := &sdk.IOTransport{Reader: io.NopCloser(c.stdout), Writer: c.stdin}
	session, err := a.client(app).Connect(connectCtx, transport, nil)
	cancel()
	if err != nil {
		c.stop(a.timing.stopGrace)
		if ctx.Err() == nil {
			s.exited(c, "an MCP server didn't connect", err)
		}
		return
	}
	s.set(session)
	a.changed(app)

	ended := make(chan struct{})
	go func() {
		_ = session.Wait()
		close(ended)
	}()
	select {
	case <-ctx.Done():
	case <-c.exited:
	case <-ended:
	}
	s.set(nil)
	// Closing the session closes the server's stdin; its stdout closes
	// once the process has exited.
	_ = session.Close()
	c.stop(a.timing.stopGrace)
	if ctx.Err() == nil {
		s.exited(c, "an MCP server exited", nil)
		return
	}
	log.Debug("an MCP server stopped", "status", c.status())
}

// exited logs a process the hub didn't ask to end, with its exit status
// and the last lines of its stderr, so a crash explains itself.
func (s *stdioServer) exited(c *child, msg string, err error) {
	c.waitStderr(time.Second)
	args := []any{"app", s.conf.App, "status", c.status(), "stderr", c.stderr.tail()}
	if err != nil {
		args = append(args, "error", err)
	}
	s.a.log.Warn(msg, args...)
}
