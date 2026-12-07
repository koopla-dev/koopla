package core

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// mcpListTimeout bounds one tools/list through the MCPServers port, every
// page included (ADR-0025 §4).
const mcpListTimeout = 10 * time.Second

// errTargetMoved reports a sync whose app changed server between its read
// and its write: another sync or a pairing moved it. Sync starts over once.
var errTargetMoved = errors.New("the MCP app moved to another server during the sync")

// MCP keeps MCP apps' manifests in step with their servers' tools, and
// pairs MCP servers reached over streamable HTTP (ADR-0025 §4, §7). A sync
// publishes as the hub, and a pairing as the app, through the publish step
// Registry.Publish and Access.Pair share, with the version
// domain.NextVersion picks inside its Update. Pairings spend codes as
// Access.Pair does, and count failed attempts with it.
type MCP struct {
	access  *Access
	servers MCPServers
	// listTimeout bounds each tools/list: mcpListTimeout, which tests
	// shorten.
	listTimeout time.Duration
}

// NewMCP returns MCP on access's store, feed, clock, random source and
// hooks, sharing its pairing attempts, and reaching servers through
// servers.
func NewMCP(access *Access, servers MCPServers) *MCP {
	return &MCP{access: access, servers: servers, listTimeout: mcpListTimeout}
}

// Sync lists app's tools and publishes them as a new version when they give
// another manifest than the current one, compared without its version
// (ADR-0025 §4). Either way the app is seen, as a heartbeat sees it: a sync
// that was unreachable wakes the dispatcher after the commit. A published
// version publishes TopicApps, TopicAudit and what its holds changed, as
// Registry.Publish does; an unchanged sync publishes nothing, and the
// Monitor notices presence.
//
// Only the operator syncs, and MCPWatch syncs for the hub. The apps it
// syncs are those whose current manifest is mcp and that may receive calls,
// and those the hub's MCP config declares that the hub doesn't have yet,
// which it publishes as 1.0.0. It fails with a *domain.NotFoundError for
// an app it has no manifest or config for, a *domain.NotMCPError for an app
// whose manifest isn't mcp, an error wrapping domain.ErrNotServing for an
// app that may not receive calls, and a *domain.MCPUnreachableError when
// the tools can't be listed: then nothing is published.
func (m *MCP) Sync(ctx context.Context, who domain.Principal, app domain.AppID) (domain.MCPSync, error) {
	if err := who.RequireOperator(); err != nil {
		return domain.MCPSync{}, err
	}
	out, err := m.sync(ctx, app)
	if errors.Is(err, errTargetMoved) {
		out, err = m.sync(ctx, app)
	}
	return out, err
}

func (m *MCP) sync(ctx context.Context, app domain.AppID) (domain.MCPSync, error) {
	a := m.access
	var url string
	err := a.store.View(ctx, func(tx ReadTx) error {
		var err error
		url, err = m.target(ctx, tx, app, a.now())
		return err
	})
	if err != nil {
		return domain.MCPSync{}, err
	}
	draft, err := m.draft(ctx, app, url)
	if err != nil {
		return domain.MCPSync{}, err
	}
	now := a.now()
	ids, err := newAuditIDs(now, a.read)
	if err != nil {
		return domain.MCPSync{}, err
	}

	var step mcpStep
	var used bool
	err = a.store.Update(ctx, func(tx Tx) error {
		ids.reset()
		moved, err := m.target(ctx, tx, app, now)
		switch {
		case err != nil:
			return err
		case moved != url:
			return errTargetMoved
		}
		if step, err = publishMCP(ctx, tx, a.holds, draft, now, nil, ids); err != nil {
			return err
		}
		used, err = useServeTokens(ctx, tx, app, draft.Manifest.Transport, now)
		return err
	})
	if err != nil {
		return domain.MCPSync{}, err
	}
	step.notify(a.feed, a.hooks)
	if used {
		a.feed.Publish(TopicTokens)
	}
	if step.reachable {
		a.hooks.wake()
	}
	return step.sync, nil
}

// target returns the url app's server is listed at, "" for a stdio one, if
// a sync may list it at now.
func (m *MCP) target(ctx context.Context, tx ReadTx, app domain.AppID, now time.Time) (string, error) {
	current, err := currentManifest(ctx, tx, app)
	switch {
	case err != nil:
		return "", err
	case current == nil && m.servers.Runs(app):
		return "", nil // a configured stdio server's first sync
	case current == nil:
		return "", &domain.NotFoundError{App: app}
	case current.Transport.Kind != domain.TransportMCP:
		return "", &domain.NotMCPError{App: app, Kind: current.Transport.Kind}
	}
	serving, err := m.serving(ctx, tx, current.Manifest, now)
	if err != nil {
		return "", err
	}
	if !serving {
		return "", fmt.Errorf("sync %s: %w", app, domain.ErrNotServing)
	}
	return current.Transport.URL, nil
}

// serving reports whether the app of an mcp manifest may receive calls, and
// so be synced: a paired one with an active actions:serve token, and a
// stdio one while the hub's MCP config declares it (ADR-0025 §2).
func (m *MCP) serving(ctx context.Context, tx ReadTx, current domain.Manifest, now time.Time) (bool, error) {
	if current.Transport.Stdio() {
		return m.servers.Runs(current.App), nil
	}
	tokens, err := tx.AppTokens(ctx, current.App)
	if err != nil {
		return false, err
	}
	return domain.CanReceiveCalls(current.Transport, tokens, now), nil
}

// draft lists the tools of app's server at url, outside any transaction,
// and makes their manifest.
func (m *MCP) draft(ctx context.Context, app domain.AppID, url string) (domain.MCPDraft, error) {
	listCtx, cancel := context.WithTimeout(ctx, m.listTimeout)
	defer cancel()
	tools, err := m.servers.ListTools(listCtx, app, url)
	if err != nil {
		if ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
			err = &domain.MCPUnreachableError{Reason: domain.MCPTimeout, Err: err}
		}
		return domain.MCPDraft{}, err
	}
	return domain.NewMCPDraft(app, url, tools)
}

// watched returns the apps MCPWatch syncs, sorted: every app whose current
// manifest is mcp and that may receive calls, and every app the MCP config
// declares that the hub doesn't have yet (ADR-0025 §4).
func (m *MCP) watched(ctx context.Context) ([]domain.AppID, error) {
	now := m.access.now()
	var out []domain.AppID
	err := m.access.store.View(ctx, func(tx ReadTx) error {
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		known := map[domain.AppID]bool{}
		for _, app := range apps {
			known[app.ID] = true
			current, err := tx.Manifest(ctx, app.ID, app.Current.String())
			if err != nil {
				return err
			}
			if current.Transport.Kind != domain.TransportMCP {
				continue
			}
			serving, err := m.serving(ctx, tx, current.Manifest, now)
			if err != nil {
				return err
			}
			if serving {
				out = append(out, app.ID)
			}
		}
		for _, app := range m.servers.Configured() {
			if !known[app] {
				out = append(out, app)
			}
		}
		return nil
	})
	slices.Sort(out)
	return out, err
}
