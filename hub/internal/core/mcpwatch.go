package core

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// MCPWatchInterval is how often MCPWatch syncs every MCP app it watches: the
// presence an SDK's heartbeat gives an http app, and the net under
// notifications that never come (ADR-0025 §4).
const MCPWatchInterval = 30 * time.Second

// mcpSyncSlots is how many syncs MCPWatch runs at once.
const mcpSyncSlots = 4

// MCPWatch runs MCP apps' syncs beside the dispatcher (ADR-0025 §4): every
// interval for every app it watches, and at once for an app Trigger names,
// which cmd wires to transport/mcp's change reports. It runs at most 4
// syncs at a time and one per app: a trigger during an app's sync runs one
// more after it, however many came. A failed sync is logged once per app,
// until one succeeds again.
type MCPWatch struct {
	mcp   *MCP
	log   *slog.Logger
	slots chan struct{}
	// wake tells Run that Trigger asked for a sync.
	wake chan struct{}

	mu sync.Mutex
	// pending holds the apps asked for whose sync hasn't started.
	pending map[domain.AppID]bool
	// running holds each app with a sync running, and whether another was
	// asked for since it started.
	running map[domain.AppID]bool
	// failing holds the apps whose last sync failed.
	failing map[domain.AppID]bool
}

// NewMCPWatch returns a watch that syncs through mcp and logs to log.
func NewMCPWatch(mcp *MCP, log *slog.Logger) *MCPWatch {
	return &MCPWatch{
		mcp: mcp, log: log, slots: make(chan struct{}, mcpSyncSlots), wake: make(chan struct{}, 1),
		pending: map[domain.AppID]bool{}, running: map[domain.AppID]bool{}, failing: map[domain.AppID]bool{},
	}
}

// Run syncs every watched app now and then every interval, and the apps
// Trigger names, until ctx ends. It returns once the syncs it started have
// ended.
func (w *MCPWatch) Run(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	w.run(ctx, ticker.C)
}

func (w *MCPWatch) run(ctx context.Context, tick <-chan time.Time) {
	var syncs sync.WaitGroup
	defer syncs.Wait()
	w.round(ctx)
	for {
		w.start(ctx, &syncs)
		select {
		case <-ctx.Done():
			return
		case <-tick:
			w.round(ctx)
		case <-w.wake:
		}
	}
}

// round asks for a sync of every app the watch watches now.
func (w *MCPWatch) round(ctx context.Context) {
	apps, err := w.mcp.watched(ctx)
	if err != nil {
		if ctx.Err() == nil {
			w.log.Error("the hub could not read which MCP apps to sync", "error", err)
		}
		return
	}
	for _, app := range apps {
		w.Trigger(app)
	}
}

// Trigger asks for a sync of app: now, or once more after its running
// sync. It never blocks. A trigger before Run starts runs once it does.
func (w *MCPWatch) Trigger(app domain.AppID) {
	w.mu.Lock()
	if _, ok := w.running[app]; ok {
		w.running[app] = true
	} else {
		w.pending[app] = true
	}
	w.mu.Unlock()
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

// start starts the pending syncs.
func (w *MCPWatch) start(ctx context.Context, syncs *sync.WaitGroup) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for app := range w.pending {
		delete(w.pending, app)
		w.running[app] = false
		syncs.Go(func() { w.syncAll(ctx, app) })
	}
}

// syncAll syncs app until no trigger came during its last sync.
func (w *MCPWatch) syncAll(ctx context.Context, app domain.AppID) {
	for {
		w.sync(ctx, app)
		w.mu.Lock()
		again := w.running[app] && ctx.Err() == nil
		if again {
			w.running[app] = false
		} else {
			delete(w.running, app)
		}
		w.mu.Unlock()
		if !again {
			return
		}
	}
}

// sync runs one sync of app in a free slot, and logs how it went.
func (w *MCPWatch) sync(ctx context.Context, app domain.AppID) {
	select {
	case w.slots <- struct{}{}:
	case <-ctx.Done():
		return
	}
	_, err := w.mcp.Sync(ctx, operator, app)
	<-w.slots

	w.mu.Lock()
	defer w.mu.Unlock()
	switch {
	case err == nil:
		if w.failing[app] {
			delete(w.failing, app)
			w.log.Info("an MCP app's tools are synced again", "app", app)
		}
	case ctx.Err() != nil, notRunning(err):
	case !w.failing[app]:
		w.failing[app] = true
		w.log.Warn("the hub could not sync an MCP app's tools", "app", app, "error", err)
	}
}

// notRunning reports a stdio server between starts, as when the hub has
// just started it. The adapter explains that, logging each exit it didn't
// ask for, and triggers a sync when the server connects.
func notRunning(err error) bool {
	var unreachable *domain.MCPUnreachableError
	return errors.As(err, &unreachable) && unreachable.Reason == domain.MCPNotRunning
}
