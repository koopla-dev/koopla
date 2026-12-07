package domain

import (
	"fmt"
)

// MCPDraft is the manifest an MCP server's tool list makes (ADR-0025 §3.5),
// before the hub picks its version: the publish step does, inside its
// Update, with NextVersion (§5).
type MCPDraft struct {
	// Manifest is checked and canonical, at the placeholder version
	// 1.0.0.
	Manifest    Manifest
	Translation MCPTranslation
	// Tools counts the server's tools, kept or skipped.
	Tools int
}

// NewMCPDraft translates the tools of app's MCP server and builds its
// manifest, with an mcp transport at url, or none for a stdio server when
// url is "". It is pure. It fails with an *InvalidManifestError when app or
// url break the spec; the tools alone never make an invalid manifest, since
// the translation skips what the checker refuses.
func NewMCPDraft(app AppID, url string, tools []MCPTool) (MCPDraft, error) {
	tr := TranslateMCPTools(tools)
	doc, err := tr.Manifest(string(app), "1.0.0", url)
	if err != nil {
		return MCPDraft{}, err
	}
	m, err := ParseManifest(doc)
	if err != nil {
		return MCPDraft{}, err
	}
	return MCPDraft{Manifest: m, Translation: tr, Tools: len(tools)}, nil
}

// MCPSyncOutcome says what a sync of an MCP app did.
type MCPSyncOutcome string

// The outcomes of a sync.
const (
	// MCPPublished means the tools gave another manifest, which the sync
	// stored as a new version and made current.
	MCPPublished MCPSyncOutcome = "published"
	// MCPUnchanged means the tools give the current manifest: nothing was
	// stored, and the app was only seen.
	MCPUnchanged MCPSyncOutcome = "unchanged"
)

// MCPSync is what a sync of an MCP app's tools did (ADR-0025 §4, §8):
// hub-api.schema.json's McpSync.
type MCPSync struct {
	App     AppID
	Outcome MCPSyncOutcome
	// Version is the app's current version after the sync.
	Version Version
	// Previous is the version current before it: Version itself when
	// unchanged, and nil when the sync published the app's first version.
	Previous *Version
	// Tools counts the server's tools, kept or skipped.
	Tools   int
	Skipped []MCPSkip
	Relaxed []MCPRelaxed
	// Rules are the active rules that use the app, with those the
	// published version paused. None is paused when unchanged.
	Rules AppRules
}

// NotMCPError reports a sync of an app whose current manifest isn't mcp.
type NotMCPError struct {
	App  AppID
	Kind TransportKind
}

func (e *NotMCPError) Error() string {
	return fmt.Sprintf("app %q is not an MCP app: its transport is %s", e.App, e.Kind)
}

// AppManagedError reports a pairing of an app the hub's MCP config
// declares: the operator runs it, and its transport is the config's
// (ADR-0025 §7).
type AppManagedError struct {
	App AppID
}

func (e *AppManagedError) Error() string {
	return fmt.Sprintf("app %q is an MCP server the hub's operator runs from its MCP config", e.App)
}
