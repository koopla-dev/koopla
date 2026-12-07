package mcp_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// The reference server of these tests is the official Go SDK's own
// (ADR-0025 §9). Over stdio, it is this test binary started again with
// serverModeEnv set: TestMain then serves instead of testing.
const serverModeEnv = "KOOPLA_MCP_TEST_SERVER"

func TestMain(m *testing.M) {
	if mode := os.Getenv(serverModeEnv); mode != "" {
		os.Exit(serveStdio(mode))
	}
	os.Exit(m.Run())
}

// The stdio server's modes.
const (
	modeServe    = "serve"    // serve the reference tools
	modeExit     = "exit"     // write to stderr and exit 2 at once
	modeStubborn = "stubborn" // ignore stdin closing and SIGTERM
)

func serveStdio(mode string) int {
	switch mode {
	case modeExit:
		fmt.Fprintln(os.Stderr, "mailer: no outbox configured")
		return 2
	case modeStubborn:
		terms := make(chan os.Signal, 1)
		signal.Notify(terms, syscall.SIGTERM)
		go func() {
			for range terms {
				fmt.Fprintln(os.Stderr, "got SIGTERM")
			}
		}()
	}
	srv := newServer(&serverHooks{})
	err := srv.Run(context.Background(), &sdk.StdioTransport{})
	fmt.Fprintln(os.Stderr, "stdin closed:", err)
	if mode == modeStubborn {
		select {}
	}
	return 0
}

// serverHooks let a test see what the server did. The zero value does
// nothing.
type serverHooks struct {
	calls atomic.Int32 // tools/call requests the server handled
	// cancelled is closed when slow's context ends; release ends slow
	// when it doesn't.
	cancelled, release chan struct{}
}

var (
	objectSchema = json.RawMessage(`{"type":"object"}`)
	emailInput   = json.RawMessage(`{"type":"object","required":["to"],"properties":{"to":{"type":"string"}}}`)
)

// newServer is the reference server: one tool per row of ADR-0025 §6's
// answer table, and the tools the stdio tests need.
func newServer(hooks *serverHooks) *sdk.Server {
	srv := sdk.NewServer(&sdk.Implementation{Name: "mailer", Version: "0.0.1"}, nil)
	add := func(tool *sdk.Tool, h sdk.ToolHandler) {
		srv.AddTool(tool, func(ctx context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			hooks.calls.Add(1)
			return h(ctx, req)
		})
	}

	add(&sdk.Tool{Name: "sendEmail", Description: "Send an email", InputSchema: emailInput},
		func(_ context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			var in struct{ To string }
			if err := json.Unmarshal(req.Params.Arguments, &in); err != nil {
				return nil, err
			}
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "sent to " + in.To}}}, nil
		})
	add(&sdk.Tool{Name: "echo_meta", InputSchema: objectSchema, OutputSchema: objectSchema},
		func(_ context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return &sdk.CallToolResult{
				Content:           []sdk.Content{&sdk.TextContent{Text: "meta"}},
				StructuredContent: map[string]any{"call": req.Params.Meta["dev.koopla/call"]},
			}, nil
		})
	add(&sdk.Tool{Name: "fail", InputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return &sdk.CallToolResult{IsError: true, Content: []sdk.Content{
				&sdk.ImageContent{Data: []byte{1}, MIMEType: "image/png"},
				&sdk.TextContent{Text: strings.Repeat("é", 600)},
				&sdk.TextContent{Text: "second"},
			}}, nil
		})
	add(&sdk.Tool{Name: "fail_quietly", InputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return &sdk.CallToolResult{IsError: true, Content: []sdk.Content{}}, nil
		})
	add(&sdk.Tool{Name: "rpc_error", InputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			return nil, &jsonrpc.Error{Code: 4009, Message: "the order is closed", Data: json.RawMessage(`{"order":"o_1"}`)}
		})
	add(&sdk.Tool{Name: "slow", InputSchema: objectSchema},
		func(ctx context.Context, _ *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			select {
			case <-ctx.Done():
				if hooks.cancelled != nil {
					close(hooks.cancelled)
				}
				return nil, ctx.Err()
			case <-hooks.release:
				return &sdk.CallToolResult{Content: []sdk.Content{}}, nil
			}
		})
	add(&sdk.Tool{Name: "remove_email", InputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			srv.RemoveTools("sendEmail")
			return &sdk.CallToolResult{Content: []sdk.Content{}}, nil
		})
	add(&sdk.Tool{Name: "environ", InputSchema: objectSchema, OutputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			env := map[string]any{}
			for _, kv := range os.Environ() {
				name, value, _ := strings.Cut(kv, "=")
				env[name] = value
			}
			cwd, _ := os.Getwd()
			return &sdk.CallToolResult{Content: []sdk.Content{}, StructuredContent: map[string]any{"env": env, "cwd": cwd}}, nil
		})
	add(&sdk.Tool{Name: "crash", InputSchema: objectSchema},
		func(context.Context, *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			for i := range 60 {
				fmt.Fprintf(os.Stderr, "line %d\n", i)
			}
			fmt.Fprintln(os.Stderr, strings.Repeat("x", 3000))
			os.Exit(3)
			return nil, nil
		})
	// A typed tool: the SDK checks its arguments against the schema it
	// derives, and answers a bad one as a tool error, not as -32602.
	sdk.AddTool(srv, &sdk.Tool{Name: "count"},
		func(_ context.Context, _ *sdk.CallToolRequest, in struct {
			N int `json:"n"`
		},
		) (*sdk.CallToolResult, any, error) {
			hooks.calls.Add(1)
			return nil, map[string]any{"n": in.N}, nil
		})
	return srv
}
