// Package mcp reaches the MCP servers behind mcp apps, on the official MCP
// Go SDK (ADR-0025 §2, §6). It implements core.Caller for the mcp transport
// kind and core.MCPServers, and is the only package that imports the SDK
// (depguard).
//
// A paired server is reached over streamable HTTP at its manifest's url,
// through transport/egress, with one SDK session per app made on first need
// and made again after the connection fails. A stdio server is a program the
// operator declares in the hub's MCP config: Run starts one long-lived child
// per entry, restarts it when it exits, and stops it when the hub stops.
//
// It speaks only the protocol. Which tools become which actions is
// spec/mcptools' job, reached through domain, and whether the arguments and
// the result match the manifest is core's.
package mcp

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
)

// The bounds of ADR-0025 §2 and §4.
const (
	// listTimeout bounds one tools/list, every page included.
	listTimeout = 10 * time.Second
	// maxPages and maxTools bound how much of a tool list the hub reads.
	maxPages = 20
	maxTools = 1000
	// connectTimeout bounds a stdio server's handshake after it starts.
	connectTimeout = 10 * time.Second
	// debounce is how long the adapter waits after the last
	// tools/list_changed before it reports the change.
	debounce = time.Second
	// stopGrace is how long a stdio server has to exit after its stdin
	// closes, and again after SIGTERM, before the next step.
	stopGrace = 5 * time.Second
	// The restart backoff: 1 s, doubled up to 60 s, and back to 1 s once a
	// process has run for 60 s.
	minRestartDelay = time.Second
	maxRestartDelay = 60 * time.Second
	resetAfter      = 60 * time.Second
)

// Options configure an Adapter.
type Options struct {
	// Version is the hub's version, sent as the MCP client's version and
	// as "User-Agent: koopla-hub/<Version>".
	Version string
	// Egress sends the HTTP requests and decides which URLs the hub may
	// reach, as for http apps. Nil means egress.New with no options.
	Egress *egress.Client
	// Servers are the stdio servers the hub's MCP config declares, as
	// ReadConfig returns them. Run starts them.
	Servers []domain.MCPServer
	// OnChange is told each app whose tools may have changed: after a
	// tools/list_changed (debounced), when a stdio server has started and
	// connected, when an HTTP server answers again after a failure, and when
	// a call names an action the latest list lacks (ADR-0025 §4). It must
	// not block. Nil means nobody is told.
	OnChange func(domain.AppID)
	// Log gets the adapter's own lines and the stdio servers' stderr. Nil
	// means slog.Default().
	Log *slog.Logger
}

// timing is the adapter's clock, which tests replace.
type timing struct {
	now       func() time.Time
	sleep     func(ctx context.Context, d time.Duration) error
	stopGrace time.Duration
	debounce  time.Duration
}

// Adapter reaches MCP servers. It is safe for concurrent use.
type Adapter struct {
	version  string
	http     *http.Client
	log      *slog.Logger
	onChange func(domain.AppID)
	timing   timing
	servers  map[domain.AppID]*stdioServer
	running  atomic.Bool

	mu      sync.Mutex
	closed  bool
	remotes map[domain.AppID]*remote
	lists   map[domain.AppID]listing
	timers  map[domain.AppID]*time.Timer
}

// ErrClosed is returned for a request to an HTTP server after Close.
var ErrClosed = errors.New("mcp: the adapter is closed")

// New returns an Adapter. It fails with a *domain.MCPConfigError when a
// server breaks domain.MCPServer's rules or two declare the same app.
func New(opts Options) (*Adapter, error) {
	out := opts.Egress
	if out == nil {
		out = egress.New(egress.Options{})
	}
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	a := &Adapter{
		version:  opts.Version,
		http:     httpClient(out, "koopla-hub/"+opts.Version),
		log:      log,
		onChange: opts.OnChange,
		timing: timing{
			now:       time.Now,
			sleep:     sleep,
			stopGrace: stopGrace,
			debounce:  debounce,
		},
		servers: map[domain.AppID]*stdioServer{},
		remotes: map[domain.AppID]*remote{},
		lists:   map[domain.AppID]listing{},
		timers:  map[domain.AppID]*time.Timer{},
	}
	for _, s := range opts.Servers {
		if err := s.Check(); err != nil {
			return nil, err
		}
		if _, dup := a.servers[s.App]; dup {
			return nil, &domain.MCPConfigError{Entry: string(s.App), Reason: "declared twice"}
		}
		a.servers[s.App] = &stdioServer{conf: s, a: a}
	}
	return a, nil
}

// Runs reports whether the hub's MCP config declares app. It implements
// core.MCPServers.
func (a *Adapter) Runs(app domain.AppID) bool {
	_, ok := a.servers[app]
	return ok
}

// Configured lists the app ids the hub's MCP config declares, sorted. It
// implements core.MCPServers.
func (a *Adapter) Configured() []domain.AppID {
	return slices.Sorted(maps.Keys(a.servers))
}

// Close ends every HTTP session, ending a legacy session on its server,
// and stops reporting changes. Stdio servers stop when Run's context ends.
// Requests to HTTP servers after Close fail.
func (a *Adapter) Close() error {
	a.mu.Lock()
	a.closed = true
	remotes := slices.Collect(maps.Values(a.remotes))
	clear(a.remotes)
	for _, t := range a.timers {
		t.Stop()
	}
	clear(a.timers)
	a.mu.Unlock()

	var errs []error
	for _, r := range remotes {
		errs = append(errs, r.close())
	}
	return errors.Join(errs...)
}

// changed reports app to OnChange at once.
func (a *Adapter) changed(app domain.AppID) {
	if a.onChange != nil {
		a.onChange(app)
	}
}

// listChanged reports app to OnChange once no tools/list_changed has come
// for the debounce time, so a burst becomes one sync.
func (a *Adapter) listChanged(app domain.AppID) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return
	}
	if t, ok := a.timers[app]; ok {
		t.Reset(a.timing.debounce)
		return
	}
	a.timers[app] = time.AfterFunc(a.timing.debounce, func() {
		a.mu.Lock()
		delete(a.timers, app)
		closed := a.closed
		a.mu.Unlock()
		if !closed {
			a.changed(app)
		}
	})
}

// sleep waits for d, or until ctx ends.
func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
