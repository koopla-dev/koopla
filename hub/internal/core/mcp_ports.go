package core

import (
	"context"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// MCPServers reaches the MCP servers behind mcp apps (ADR-0025 §2):
// paired ones over streamable HTTP at their manifest's url, and the stdio
// ones the hub runs from its MCP config. transport/mcp implements it, beside
// core.Caller for the mcp transport kind.
//
// The adapter reports what should start a sync (ADR-0025 §4) through the
// callback cmd gives it: a tools/list_changed notification, a stdio server
// that has (re)started, an HTTP server that answers again after a failure,
// and a call naming an action its latest list lacks.
type MCPServers interface {
	// ListTools lists every tool of app's server, following every page:
	// the server at url for a paired app, or the stdio server the hub runs
	// for app when url is "". The list also becomes the one the adapter
	// calls tools by.
	//
	// It fails with a *domain.MCPUnreachableError when the server can't be
	// listed, whose Reason is mcp_unreachable's detail; with an error
	// wrapping domain.ErrNotServing when url is "" and the hub doesn't run
	// app; or with ctx's error once ctx has ended.
	ListTools(ctx context.Context, app domain.AppID, url string) ([]domain.MCPTool, error)
	// Runs reports whether the hub's MCP config declares app: the hub runs
	// its stdio server, and it is the operator's, never paired.
	Runs(app domain.AppID) bool
	// Configured lists the app ids the hub's MCP config declares, sorted.
	Configured() []domain.AppID
}
