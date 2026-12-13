package domain

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/koopla-dev/koopla/spec/mcptools"
)

// MCP servers join the hub as apps whose tools are their actions
// (ADR-0025). core names spec/mcptools' types through these aliases, since
// only domain imports spec.

// MCPTool is one entry of an MCP server's tools/list result.
type MCPTool = mcptools.Tool

// MCPTranslation is what a tool list becomes: actions, schemas, the tool
// each action calls, and the tools that are not actions.
type MCPTranslation = mcptools.Translation

// MCPSkip is a tool that is not an action, and why.
type MCPSkip = mcptools.Skip

// MCPSkipCode says why a tool is not an action.
type MCPSkipCode = mcptools.Code

// MCPRelaxed is a pattern dropped from a kept tool (ADR-0025 §3.3).
type MCPRelaxed = mcptools.Relaxed

// ParseMCPTools reads the tools member of a tools/list result, as MCP
// writes it. An error wraps mcptools.ErrNotToolList.
func ParseMCPTools(data []byte) ([]MCPTool, error) { return mcptools.ParseTools(data) }

// TranslateMCPTools turns a tool list into actions and schemas. It is pure:
// the same list, in any order, gives the same translation.
func TranslateMCPTools(tools []MCPTool) MCPTranslation { return mcptools.Translate(tools) }

// Stdio reports whether the hub runs the app's MCP server itself: an mcp
// app with no url, which the hub's MCP config declares (ADR-0025 §2).
func (t Transport) Stdio() bool { return t.Kind == TransportMCP && t.URL == "" }

// MCPServer is one entry of the hub's MCP config: a stdio MCP server the hub
// runs as the app App (ADR-0025 §2). Only the operator writes it, in a file
// the hub reads at start.
type MCPServer struct {
	App AppID
	// Command runs directly, with no shell.
	Command string
	Args    []string
	// Env is added to the few variables the hub passes on from its own
	// environment.
	Env map[string]string
	// Cwd is the folder the command runs in: absolute, and the config
	// file's own folder unless the entry names one.
	Cwd string
}

// Check reports an entry the hub refuses, as an *MCPConfigError naming it:
// a key that isn't an app id, no command, a cwd that isn't absolute, or an
// env entry no process can hold.
func (s MCPServer) Check() error {
	bad := func(reason string) error { return &MCPConfigError{Entry: string(s.App), Reason: reason} }
	switch {
	case !s.App.Valid():
		return bad("the key is not an app id: lowercase letters, digits and hyphens, starting with a letter, at most 63 characters")
	case s.Command == "":
		return bad(`"command" is required`)
	case !filepath.IsAbs(s.Cwd):
		return bad(fmt.Sprintf(`"cwd" %q is not an absolute path`, s.Cwd))
	}
	for name, value := range s.Env {
		if name == "" || strings.ContainsAny(name, "=\x00") || strings.ContainsRune(value, 0) {
			return bad(fmt.Sprintf(`"env" has an entry no process can hold: %q`, name))
		}
	}
	return nil
}

// MCPConfigError reports an MCP config the hub refuses to start with. Entry
// is the key of the entry at fault, or empty when the file as a whole is.
type MCPConfigError struct {
	Entry  string
	Reason string
}

func (e *MCPConfigError) Error() string {
	if e.Entry == "" {
		return "MCP config: " + e.Reason
	}
	return fmt.Sprintf("MCP config: entry %q: %s", e.Entry, e.Reason)
}

// MCPUnreachableReason says why the hub couldn't list an MCP server's tools
// (ADR-0025 §7, mcp_unreachable's detail).
type MCPUnreachableReason string

// The reasons a tool list fails.
const (
	// MCPNoConnection means the hub couldn't connect, or the connection
	// broke before the server answered.
	MCPNoConnection MCPUnreachableReason = "no_connection"
	// MCPTLS means the TLS handshake failed.
	MCPTLS MCPUnreachableReason = "tls"
	// MCPTimeout means the list took longer than the hub waits.
	MCPTimeout MCPUnreachableReason = "timeout"
	// MCPHTTPStatus means the server answered with an HTTP status other
	// than 2xx, 401 and 403.
	MCPHTTPStatus MCPUnreachableReason = "http_status"
	// MCPNeedsAuthorization means the server answered 401 or 403 to a
	// request that carried no bearer token (ADR-0030 §6).
	MCPNeedsAuthorization MCPUnreachableReason = "authorization"
	// MCPAuthorizationRefused means the server answered 401 or 403 to the
	// bearer token the hub sent.
	MCPAuthorizationRefused MCPUnreachableReason = "authorization_refused"
	// MCPNotServer means the address answered, but not as an MCP server
	// with tools.
	MCPNotServer MCPUnreachableReason = "not_mcp"
	// MCPEgressRefused means the hub doesn't connect to the address. The
	// error then also matches ErrURLNotAllowed.
	MCPEgressRefused MCPUnreachableReason = "egress"
	// MCPNotRunning means the stdio server the hub runs for the app isn't
	// running, as between restarts.
	MCPNotRunning MCPUnreachableReason = "not_running"
	// MCPListTooLong means the list has more pages or tools than the hub
	// reads.
	MCPListTooLong MCPUnreachableReason = "too_long"
)

// MCPUnreachableError reports a tools/list that failed. Nothing is published
// from it: a server that can't be listed hasn't lost its tools (ADR-0025
// §4).
type MCPUnreachableError struct {
	Reason MCPUnreachableReason
	// HTTPStatus is the server's status for MCPHTTPStatus,
	// MCPNeedsAuthorization and MCPAuthorizationRefused, and 0 otherwise.
	HTTPStatus int
	// Challenge is what a 401's WWW-Authenticate Bearer challenge said,
	// for MCPNeedsAuthorization and MCPAuthorizationRefused (ADR-0034 §4).
	Challenge AuthChallenge
	// AuthorizationServer is the issuer of the authorization server the
	// hub can sign in to, for MCPNeedsAuthorization when a pairing's
	// discovery found a usable one (ADR-0034 §6); "" otherwise.
	AuthorizationServer string
	// Err is the underlying error, when there was one.
	Err error
}

func (e *MCPUnreachableError) Error() string {
	var msg string
	switch e.Reason {
	case MCPNoConnection:
		msg = "the hub could not connect to the MCP server"
	case MCPTLS:
		msg = "the TLS handshake with the MCP server failed"
	case MCPTimeout:
		msg = "the MCP server did not list its tools in time"
	case MCPHTTPStatus:
		msg = fmt.Sprintf("the MCP server answered with HTTP status %d", e.HTTPStatus)
	case MCPNeedsAuthorization:
		msg = fmt.Sprintf("the MCP server needs a bearer token (HTTP status %d)", e.HTTPStatus)
	case MCPAuthorizationRefused:
		msg = fmt.Sprintf("the MCP server refused the bearer token (HTTP status %d)", e.HTTPStatus)
	case MCPNotServer:
		msg = "the address answered, but not as an MCP server with tools"
	case MCPEgressRefused:
		msg = "the hub does not connect to this address"
	case MCPNotRunning:
		msg = "the MCP server the hub runs for this app is not running"
	case MCPListTooLong:
		msg = "the tool list is longer than the hub reads"
	default:
		msg = "the MCP server's tools could not be listed"
	}
	if e.Err != nil {
		msg += ": " + e.Err.Error()
	}
	return msg
}

func (e *MCPUnreachableError) Unwrap() error { return e.Err }

// Unauthorized reports whether the server refused the list's credential, or
// asked for one, with HTTP status 401 (ADR-0034 §9).
func (e *MCPUnreachableError) Unauthorized() bool {
	return (e.Reason == MCPNeedsAuthorization || e.Reason == MCPAuthorizationRefused) && e.HTTPStatus == httpUnauthorized
}
