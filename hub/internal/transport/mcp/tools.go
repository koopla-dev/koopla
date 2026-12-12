package mcp

import (
	"context"
	"encoding/json"
	"fmt"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// listing is what the adapter keeps of an app's latest tool list: the tool
// each action calls, and which tools have an output schema (ADR-0025 §6).
type listing struct {
	tools  map[string]string // action name → tool name
	output map[string]bool   // tool name → it has an outputSchema
}

// ListTools lists every tool of app's server: at to's url for a paired app,
// presenting to's bearer token when it has one, or the stdio server the hub
// runs for app when to.Transport.Stdio(). It implements core.MCPServers.
// The list becomes the one calls find their tools in.
//
// A list takes at most 10 seconds, 20 pages and 1,000 tools (ADR-0025 §4).
// The SDK keeps a list a 2026-07-28 server marks with ttlMs until that time
// passes or the server says the list changed.
func (a *Adapter) ListTools(ctx context.Context, app domain.AppID, to domain.Endpoint) ([]domain.MCPTool, error) {
	if to.Transport.Stdio() {
		s, ok := a.servers[app]
		if !ok {
			return nil, notServing(app)
		}
		return a.listStdio(ctx, app, s)
	}
	session, err := a.remoteSession(ctx, app, to)
	if err != nil {
		return nil, err
	}
	listCtx, cancel := context.WithTimeoutCause(ctx, listTimeout, errListTimeout)
	defer cancel()
	listCtx, ex := withExchange(listCtx)
	tools, err := a.list(listCtx, app, session)
	_, answered := ex.result()
	a.reached(app, session, err == nil || answered, err)
	if err != nil {
		return nil, listFailure(ctx, listCtx, err, ex, listOf(to))
	}
	return tools, nil
}

func (a *Adapter) listStdio(ctx context.Context, app domain.AppID, s *stdioServer) ([]domain.MCPTool, error) {
	session := s.current()
	if session == nil {
		return nil, &domain.MCPUnreachableError{Reason: domain.MCPNotRunning}
	}
	listCtx, cancel := context.WithTimeoutCause(ctx, listTimeout, errListTimeout)
	defer cancel()
	tools, err := a.list(listCtx, app, session)
	if err != nil {
		return nil, listFailure(ctx, listCtx, err, nil, listStdio)
	}
	return tools, nil
}

// list reads every page of the session's tool list, and keeps it as app's
// latest.
func (a *Adapter) list(ctx context.Context, app domain.AppID, session *sdk.ClientSession) ([]domain.MCPTool, error) {
	// Not nil: a server with no tools lists [], not null.
	all := []*sdk.Tool{}
	params := &sdk.ListToolsParams{}
	for page := 1; ; page++ {
		res, err := session.ListTools(ctx, params)
		if err != nil {
			return nil, err
		}
		all = append(all, res.Tools...)
		switch {
		case len(all) > maxTools:
			return nil, &listTooLongError{reason: fmt.Sprintf("more than %d tools", maxTools)}
		case res.NextCursor == "":
			return a.keep(app, all)
		case page == maxPages:
			return nil, &listTooLongError{reason: fmt.Sprintf("more than %d pages", maxPages)}
		}
		params = &sdk.ListToolsParams{Cursor: res.NextCursor}
	}
}

// keep reads the SDK's tools as spec/mcptools does, and keeps what calls
// need of their translation.
func (a *Adapter) keep(app domain.AppID, sdkTools []*sdk.Tool) ([]domain.MCPTool, error) {
	data, err := json.Marshal(sdkTools)
	if err != nil {
		return nil, fmt.Errorf("mcp: encode the tool list: %w", err)
	}
	tools, err := domain.ParseMCPTools(data)
	if err != nil {
		return nil, err
	}
	l := listing{tools: domain.TranslateMCPTools(tools).Tools, output: map[string]bool{}}
	for _, t := range tools {
		l.output[t.Name] = t.OutputSchema != nil
	}
	a.mu.Lock()
	a.lists[app] = l
	a.mu.Unlock()
	return tools, nil
}

// latest returns app's latest tool list, if the adapter has listed it.
func (a *Adapter) latest(app domain.AppID) (listing, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	l, ok := a.lists[app]
	return l, ok
}

func notServing(app domain.AppID) error {
	return fmt.Errorf("mcp: the hub's MCP config doesn't declare %q: %w", app, domain.ErrNotServing)
}
