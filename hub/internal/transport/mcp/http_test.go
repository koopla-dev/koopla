package mcp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/go-cmp/cmp"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

// paired is the endpoint of a paired server at url, with no bearer token.
func paired(url string) domain.Endpoint {
	return domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportMCP, URL: url}}
}

func TestListToolsOverHTTP(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, nil)
			a := newAdapter(t, mcp.Options{})

			tools, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
			if err != nil {
				t.Fatal(err)
			}
			var names []string
			for _, tool := range tools {
				names = append(names, tool.Name)
			}
			want := []string{"count", "crash", "echo_meta", "environ", "fail", "fail_quietly", "remove_email", "rpc_error", "sendEmail", "slow"}
			if diff := cmp.Diff(want, slices.Sorted(slices.Values(names))); diff != "" {
				t.Errorf("ListTools names (-want +got):\n%s", diff)
			}
			for _, tool := range tools {
				if tool.Name == "sendEmail" && (tool.Description != "Send an email" || !json.Valid(tool.InputSchema)) {
					t.Errorf("sendEmail = %+v", tool)
				}
			}
		})
	}
}

// TestListToolsNone: a server with no tools lists none, which is a list.
func TestListToolsNone(t *testing.T) {
	t.Parallel()
	srv := sdk.NewServer(&sdk.Implementation{Name: "empty", Version: "0.0.1"},
		&sdk.ServerOptions{Capabilities: &sdk.ServerCapabilities{Tools: &sdk.ToolCapabilities{}}})
	ts := serveHTTP(t, srv, true, nil)
	a := newAdapter(t, mcp.Options{})

	tools, err := a.ListTools(t.Context(), "empty", paired(ts.URL))
	if err != nil || len(tools) != 0 {
		t.Errorf("ListTools = %v, %v; want no tools", tools, err)
	}
}

// TestSendAnswers covers each row of ADR-0025 §6's answer table that a
// server answers.
func TestSendAnswers(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, nil)
			a := newAdapter(t, mcp.Options{})
			send := func(action, params string) domain.Answer {
				t.Helper()
				answer, err := a.Send(t.Context(), paired(ts.URL), call("mailer", action, params))
				if err != nil {
					t.Fatalf("Send(%s): %v", action, err)
				}
				if answer.HTTPStatus != 0 || !json.Valid(answer.Body) {
					t.Errorf("Send(%s): HTTPStatus %d and Body %s, want 0 and JSON", action, answer.HTTPStatus, answer.Body)
				}
				return answer
			}

			// A result without isError, from a tool with no outputSchema:
			// { "content": [ … ] }, and the action is the tool's snake_case.
			got := send("send_email", `{"to":"ada@example.com"}`)
			if got.Error != nil || !jsonEqual(got.Result, `{"content":[{"type":"text","text":"sent to ada@example.com"}]}`) {
				t.Errorf("send_email: Result %s, Error %+v", got.Result, got.Error)
			}
			// From a tool with an outputSchema: its structuredContent.
			got = send("echo_meta", `{}`)
			if got.Error != nil || !jsonEqual(got.Result, `{"call":{"id":"call_00000000000000000000000000000001","attempt":1}}`) {
				t.Errorf("echo_meta: Result %s, Error %+v", got.Result, got.Error)
			}

			// isError: -32603, the first text content cut to 1 KiB, and the
			// content as data.
			got = send("fail", `{}`)
			if got.Error == nil || got.Error.Code != -32603 || got.Result != nil {
				t.Fatalf("fail: Result %s, Error %+v, want -32603", got.Result, got.Error)
			}
			if len(got.Error.Message) > 1024 || !utf8.ValidString(got.Error.Message) || !strings.HasPrefix(got.Error.Message, "éé") {
				t.Errorf("fail: message of %d bytes, want the first text cut to 1 KiB", len(got.Error.Message))
			}
			var data []map[string]any
			if err := json.Unmarshal(got.Error.Data, &data); err != nil || len(data) != 3 {
				t.Errorf("fail: data %s, want the 3 contents", got.Error.Data)
			}
			if got = send("fail_quietly", `{}`); got.Error == nil || got.Error.Message != "the tool failed" || string(got.Error.Data) != "[]" {
				t.Errorf("fail_quietly: Error %+v", got.Error)
			}
			// Arguments that break the tool's schema are a tool error under
			// the SDK, as MCP says input validation errors are.
			got = send("count", `{"n":"many"}`)
			if got.Error == nil || got.Error.Code != -32603 || !strings.Contains(got.Error.Message, "arguments") {
				t.Errorf("count with bad arguments: Error %+v, want -32603", got.Error)
			}

			// A JSON-RPC error, as it came.
			got = send("rpc_error", `{}`)
			want := &domain.AppError{Code: 4009, Message: "the order is closed", Data: []byte(`{"order":"o_1"}`)}
			if diff := cmp.Diff(want, got.Error); diff != "" {
				t.Errorf("rpc_error (-want +got):\n%s", diff)
			}
			if !jsonEqual(got.Body, `{"code":4009,"message":"the order is closed","data":{"order":"o_1"}}`) {
				t.Errorf("rpc_error: Body %s", got.Body)
			}
		})
	}
}

func TestSendMeta(t *testing.T) {
	t.Parallel()
	ts := serveHTTP(t, newServer(&serverHooks{}), true, nil)
	a := newAdapter(t, mcp.Options{})

	req := call("mailer", "echo_meta", `{}`)
	req.Meta = domain.CallMeta{Rule: "receipt-on-order", Event: "evt_1", Attempt: 3}
	got, err := a.Send(t.Context(), paired(ts.URL), req)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"call":{"id":"call_00000000000000000000000000000001","attempt":3,"rule":"receipt-on-order","event":"evt_1"}}`
	if !jsonEqual(got.Result, want) {
		t.Errorf("_meta = %s, want %s", got.Result, want)
	}
}

// TestSendDeadlineCancels: the call ends at its deadline under both
// revisions. A 2025-11-25 session sends notifications/cancelled, which
// cancels the tool. Under 2026-07-28 the client abandons the request; the
// Go SDK's stateless server (v1.9.0) doesn't cancel the tool then, so only
// the session's cancelling is checked.
func TestSendDeadlineCancels(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			hooks := &serverHooks{cancelled: make(chan struct{}), release: make(chan struct{})}
			ts := serveHTTP(t, newServer(hooks), rev.stateless, nil)
			t.Cleanup(func() { close(hooks.release) })
			a := newAdapter(t, mcp.Options{})
			if _, err := a.ListTools(t.Context(), "mailer", paired(ts.URL)); err != nil {
				t.Fatal(err)
			}

			ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
			defer cancel()
			start := time.Now()
			_, err := a.Send(ctx, paired(ts.URL), call("mailer", "slow", `{}`))
			if err == nil || ctx.Err() == nil {
				t.Fatalf("Send = %v with ctx %v, want an error once the deadline passed", err, ctx.Err())
			}
			if elapsed := time.Since(start); elapsed > 2*time.Second {
				t.Errorf("Send returned %s after its deadline", elapsed)
			}
			if rev.stateless {
				return
			}
			select {
			case <-hooks.cancelled:
			case <-time.After(5 * time.Second):
				t.Error("the server's tool was never cancelled")
			}
		})
	}
}

func TestSendUnknownAction(t *testing.T) {
	t.Parallel()
	hooks := &serverHooks{}
	ts := serveHTTP(t, newServer(hooks), true, nil)
	c := newChanges()
	a := newAdapter(t, mcp.Options{OnChange: c.record})

	got, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "send_sms", `{}`))
	if err != nil {
		t.Fatal(err)
	}
	if got.Error == nil || got.Error.Code != -32601 || !json.Valid(got.Body) {
		t.Errorf("Send(send_sms) = %+v, want -32601", got)
	}
	if n := hooks.calls.Load(); n != 0 {
		t.Errorf("the server handled %d calls, want none", n)
	}
	if app := c.next(t, time.Second); app != "mailer" {
		t.Errorf("OnChange(%s), want mailer", app)
	}
}

func TestListChangedOverHTTP(t *testing.T) {
	t.Parallel()
	for _, rev := range revisions {
		t.Run(rev.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), rev.stateless, nil)
			c := newChanges()
			a := newAdapter(t, mcp.Options{OnChange: c.record})
			if _, err := a.ListTools(t.Context(), "mailer", paired(ts.URL)); err != nil {
				t.Fatal(err)
			}
			if _, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "remove_email", `{}`)); err != nil {
				t.Fatal(err)
			}
			if app := c.next(t, 5*time.Second); app != "mailer" {
				t.Errorf("OnChange(%s), want mailer", app)
			}
			c.none(t, 300*time.Millisecond)

			tools, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
			if err != nil {
				t.Fatal(err)
			}
			for _, tool := range tools {
				if tool.Name == "sendEmail" {
					t.Error("the list still has sendEmail after the server removed it")
				}
			}
			got, err := a.Send(t.Context(), paired(ts.URL), call("mailer", "send_email", `{"to":"a@b.c"}`))
			if err != nil || got.Error == nil || got.Error.Code != -32601 {
				t.Errorf("Send(send_email) after removal = %+v, %v, want -32601", got, err)
			}
		})
	}
}

func TestListToolsLimits(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name            string
		tools, pageSize int
	}{
		{"more than 20 pages", 21, 1},
		{"more than 1,000 tools", 1001, 1000},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, manyTools(tt.tools, tt.pageSize), true, nil)
			a := newAdapter(t, mcp.Options{})
			_, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
			var unreachable *domain.MCPUnreachableError
			if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPListTooLong {
				t.Errorf("ListTools = %v, want too_long", err)
			}
		})
	}
	t.Run("20 pages", func(t *testing.T) {
		t.Parallel()
		ts := serveHTTP(t, manyTools(20, 1), true, nil)
		a := newAdapter(t, mcp.Options{})
		tools, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
		if err != nil || len(tools) != 20 {
			t.Errorf("ListTools = %d tools, %v, want 20", len(tools), err)
		}
	})
}

func jsonEqual(got []byte, want string) bool {
	var g, w any
	if json.Unmarshal(got, &g) != nil || json.Unmarshal([]byte(want), &w) != nil {
		return false
	}
	return cmp.Equal(g, w)
}

// manyTools is a server with n tools, listed pageSize at a time.
func manyTools(n, pageSize int) *sdk.Server {
	srv := sdk.NewServer(&sdk.Implementation{Name: "many", Version: "1"}, &sdk.ServerOptions{PageSize: pageSize})
	for i := range n {
		srv.AddTool(&sdk.Tool{Name: fmt.Sprintf("tool_%04d", i), InputSchema: objectSchema},
			func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
				return &sdk.CallToolResult{}, nil
			})
	}
	return srv
}
