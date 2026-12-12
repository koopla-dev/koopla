package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// metaKey is the _meta member a call's id, attempt, rule and event go in
// (ADR-0025 §6).
const metaKey = "dev.koopla/call"

// maxMessage bounds an isError answer's message: its first text content,
// cut to 1 KiB.
const maxMessage = 1024

// Send sends one attempt of a call as tools/call and returns its answer
// (ADR-0025 §6). It implements core.Caller for the mcp transport kind: see
// there for what each error means. An app the hub's MCP config doesn't
// declare, reached over stdio, fails with an error wrapping
// domain.ErrNotServing, and nothing is sent.
//
// The tool is the one the adapter's latest list gives the action. An action
// the list lacks is answered -32601 without sending anything, and reported
// to OnChange, since the list moved.
//
// A paired server's call presents to's bearer token. One the server refuses
// with 401 or 403 is unreachable with that status, so ADR-0013 holds the
// call until a list succeeds again (ADR-0030 §6).
func (a *Adapter) Send(ctx context.Context, to domain.Endpoint, req domain.CallRequest) (domain.Answer, error) {
	if to.Transport.Kind != domain.TransportMCP {
		return domain.Answer{}, fmt.Errorf("mcp: the transport %q is not mcp", to.Transport.Kind)
	}
	var stdio *stdioServer
	if to.Transport.Stdio() {
		s, ok := a.servers[req.App]
		if !ok {
			return domain.Answer{}, notServing(req.App)
		}
		stdio = s
	}

	session, err := a.callSession(ctx, req.App, to, stdio)
	if err != nil {
		return domain.Answer{}, err
	}
	tool, structured, ok, err := a.tool(ctx, req.App, to, req.Action)
	if err != nil {
		return domain.Answer{}, err
	}
	if !ok {
		a.changed(req.App)
		return errorAnswer(&jsonrpc.Error{
			Code:    jsonrpc.CodeMethodNotFound,
			Message: fmt.Sprintf("the server's latest tool list has no tool for the action %q", req.Action),
		})
	}

	callCtx, ex := ctx, (*exchange)(nil)
	if stdio == nil {
		callCtx, ex = withExchange(ctx)
	}
	res, err := session.CallTool(callCtx, callParams(tool, req))
	if stdio == nil {
		_, answered := ex.result()
		a.reached(req.App, session, err == nil || answered || serverError(err) != nil, err)
	}
	if err != nil {
		return a.callFailure(ctx, err, ex, stdio != nil)
	}
	return resultAnswer(res, structured)
}

// callSession returns the session a call goes through. Nothing of the call
// is sent before it, so each way it fails is unreachable, a refused URL, or
// ctx's error.
func (a *Adapter) callSession(ctx context.Context, app domain.AppID, to domain.Endpoint, stdio *stdioServer) (*sdk.ClientSession, error) {
	if stdio != nil {
		if session := stdio.current(); session != nil {
			return session, nil
		}
		return nil, &domain.UnreachableError{Err: &domain.MCPUnreachableError{Reason: domain.MCPNotRunning}}
	}
	session, err := a.remoteSession(ctx, app, to)
	return session, notSent(ctx, err)
}

// tool returns the tool action calls, from the adapter's latest list of the
// app's tools, listing them first when it has none, as after a restart.
func (a *Adapter) tool(ctx context.Context, app domain.AppID, to domain.Endpoint, action string) (tool string, structured, ok bool, err error) {
	l, listed := a.latest(app)
	if !listed {
		if _, err := a.ListTools(ctx, app, to); err != nil {
			return "", false, false, notSent(ctx, err)
		}
		l, _ = a.latest(app)
	}
	tool, ok = l.tools[action]
	return tool, l.output[tool], ok, nil
}

// notSent maps a failure before anything of the call was sent: ctx's error
// as it is, and anything else as unreachable. An egress refusal still
// matches domain.ErrURLNotAllowed, so core refuses the call.
func notSent(ctx context.Context, err error) error {
	var unreachable *domain.MCPUnreachableError
	switch {
	case err == nil || ctx.Err() != nil:
		return err
	case errors.As(err, &unreachable):
		return &domain.UnreachableError{HTTPStatus: unreachable.HTTPStatus, Err: err}
	default:
		return &domain.UnreachableError{Err: err}
	}
}

// callParams builds tools/call's params: the tool, the call's params as its
// arguments, and the call in _meta, leaving out an empty rule and event.
func callParams(tool string, req domain.CallRequest) *sdk.CallToolParams {
	call := map[string]any{"id": req.ID, "attempt": req.Meta.Attempt}
	if req.Meta.Rule != "" {
		call["rule"] = req.Meta.Rule
	}
	if req.Meta.Event != "" {
		call["event"] = req.Meta.Event
	}
	return &sdk.CallToolParams{
		Meta:      sdk.Meta{metaKey: call},
		Name:      tool,
		Arguments: json.RawMessage(req.Params),
	}
}

// callFailure maps a tools/call that returned no result (ADR-0025 §6).
func (a *Adapter) callFailure(ctx context.Context, err error, ex *exchange, stdio bool) (domain.Answer, error) {
	status, answered := ex.result()
	switch rpc := serverError(err); {
	case ctx.Err() != nil:
		return domain.Answer{}, err
	case errors.Is(err, domain.ErrURLNotAllowed):
		return domain.Answer{}, fmt.Errorf("mcp: %w", err)
	case rpc != nil:
		return errorAnswer(rpc)
	case status != 0:
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: status, Err: err}
	case stdio && connectionGone(err):
		// The request was written: the tool may have run, or be why the
		// server exited.
		return domain.Answer{}, &domain.BadResponseError{Reason: "the server exited before it answered"}
	case stdio || answered:
		return domain.Answer{}, &domain.BadResponseError{Reason: "the answer can't be read: " + err.Error()}
	default:
		return domain.Answer{}, &domain.UnreachableError{Err: err}
	}
}

// errorAnswer is the Answer for a JSON-RPC error, as it came.
func errorAnswer(rpc *jsonrpc.Error) (domain.Answer, error) {
	body, err := json.Marshal(rpc)
	if err != nil {
		return domain.Answer{}, fmt.Errorf("mcp: encode the error: %w", err)
	}
	var data []byte
	if len(rpc.Data) > 0 {
		data = rpc.Data
	}
	return domain.Answer{Body: body, Error: &domain.AppError{Code: int(rpc.Code), Message: rpc.Message, Data: data}}, nil
}

// resultAnswer is the Answer for a tools/call result. Body is the result.
// A result with isError is an app error: -32603, its first text content as
// the message, and its content as the data. Otherwise Result is its
// structuredContent when the tool has an outputSchema, and
// { "content": [ … ] } when it hasn't, which is what the action's output
// describes (ADR-0025 §3.4).
func resultAnswer(res *sdk.CallToolResult, structured bool) (domain.Answer, error) {
	body, err := json.Marshal(res)
	if err != nil {
		return domain.Answer{}, fmt.Errorf("mcp: encode the result: %w", err)
	}
	content := res.Content
	if content == nil {
		content = []sdk.Content{}
	}
	contentJSON, err := json.Marshal(content)
	if err != nil {
		return domain.Answer{}, fmt.Errorf("mcp: encode the content: %w", err)
	}
	out := domain.Answer{Body: body}
	switch {
	case res.IsError:
		out.Error = &domain.AppError{Code: jsonrpc.CodeInternalError, Message: errorMessage(content), Data: contentJSON}
	case structured:
		if out.Result, err = json.Marshal(res.StructuredContent); err != nil {
			return domain.Answer{}, fmt.Errorf("mcp: encode the structured content: %w", err)
		}
	default:
		out.Result = append(append([]byte(`{"content":`), contentJSON...), '}')
	}
	return out, nil
}

// errorMessage is a failed tool's first text content, cut to 1 KiB, or
// "the tool failed" when it has none.
func errorMessage(content []sdk.Content) string {
	for _, c := range content {
		if text, ok := c.(*sdk.TextContent); ok && text.Text != "" {
			return cut(text.Text, maxMessage)
		}
	}
	return "the tool failed"
}

// cut returns s cut to at most n bytes, on a character boundary.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
