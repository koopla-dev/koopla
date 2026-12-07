package conformance_test

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
	"github.com/koopla-dev/koopla/spec/conformance"
	"github.com/koopla-dev/koopla/spec/mcptools"
)

// mcpApp is the app id every MCP case pairs its server as.
const mcpApp = "mcp-fixture"

// syncMCP serves tools from the Go SDK's server over Streamable HTTP, pairs
// it through the API with a pairing code, syncs it, which must change
// nothing, and reads the manifest of its first version back. The skips and
// relaxed patterns are the sync's.
func (h hubs) syncMCP(tools []byte) (conformance.MCPResult, error) {
	listed, err := serverTools(tools)
	if err != nil {
		return conformance.MCPResult{}, err
	}
	server := httptest.NewServer(sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server {
		return listing(listed)
	}, &sdk.StreamableHTTPOptions{Stateless: true}))
	defer server.Close()
	adapter, err := mcp.New(mcp.Options{Version: "conformance", Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		return conformance.MCPResult{}, err
	}
	defer func() { _ = adapter.Close() }()

	var out conformance.MCPResult
	err = h.withStore(adapter, func(ctx context.Context, _ *sqlite.Store, api http.Handler, token string) error {
		code, err := pairingCode(ctx, api, token)
		if err != nil {
			return err
		}
		pairing, err := json.Marshal(map[string]any{"code": code, "mcp": map[string]string{"app": mcpApp, "url": server.URL}})
		if err != nil {
			return err
		}
		if rec := serve(ctx, api, "", http.MethodPost, "/api/v1/pairings", pairing); rec.Code != http.StatusCreated {
			return fmt.Errorf("POST /api/v1/pairings: %d %s", rec.Code, rec.Body)
		}
		rec := serve(ctx, api, token, http.MethodPost, "/api/v1/apps/"+mcpApp+"/sync", nil)
		var sync struct {
			Outcome string             `json:"outcome"`
			Version string             `json:"version"`
			Skipped []mcptools.Skip    `json:"skipped"`
			Relaxed []mcptools.Relaxed `json:"relaxed"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &sync); err != nil || rec.Code != http.StatusOK || sync.Outcome != "unchanged" {
			return fmt.Errorf("POST /api/v1/apps/%s/sync: %d %s, want 200 unchanged", mcpApp, rec.Code, rec.Body)
		}
		path := "/api/v1/apps/" + mcpApp + "/manifests/" + sync.Version
		rec = serve(ctx, api, token, http.MethodGet, path, nil)
		var body struct {
			Manifest struct {
				Actions json.RawMessage `json:"actions"`
				Schemas json.RawMessage `json:"schemas"`
			} `json:"manifest"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
			return fmt.Errorf("GET %s: %d %s", path, rec.Code, rec.Body)
		}
		out = conformance.MCPResult{
			Actions: body.Manifest.Actions, Schemas: body.Manifest.Schemas,
			Skipped: sync.Skipped, Relaxed: sync.Relaxed,
		}
		return nil
	})
	return out, err
}

// pairingCode creates a pairing code as the operator.
func pairingCode(ctx context.Context, api http.Handler, token string) (string, error) {
	rec := serve(ctx, api, token, http.MethodPost, "/api/v1/pairing-codes", []byte(`{}`))
	var created struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || rec.Code != http.StatusCreated {
		return "", fmt.Errorf("POST /api/v1/pairing-codes: %d %s", rec.Code, rec.Body)
	}
	return created.Code, nil
}

// serverTools decodes a case's tools for the SDK's server, each schema kept
// as its bytes so the server sends it as the case writes it.
func serverTools(raw []byte) ([]*sdk.Tool, error) {
	var docs []json.RawMessage
	if err := json.Unmarshal(raw, &docs); err != nil {
		return nil, fmt.Errorf("the case's tools: %w", err)
	}
	tools := make([]*sdk.Tool, len(docs))
	for i, doc := range docs {
		var tool sdk.Tool
		var schemas struct {
			Input  json.RawMessage `json:"inputSchema"`
			Output json.RawMessage `json:"outputSchema"`
		}
		if err := json.Unmarshal(doc, &tool); err != nil {
			return nil, fmt.Errorf("tool %d: %w", i, err)
		}
		if err := json.Unmarshal(doc, &schemas); err != nil {
			return nil, fmt.Errorf("tool %d: %w", i, err)
		}
		// A nil RawMessage in an any would be sent as null.
		tool.InputSchema, tool.OutputSchema = schemas.Input, nil
		if schemas.Output != nil {
			tool.OutputSchema = schemas.Output
		}
		tools[i] = &tool
	}
	return tools, nil
}

// listing is an SDK server that answers tools/list with tools. It answers
// in a middleware, since AddTool refuses some of the tools the cases hold,
// such as one whose input is not an object: the hub must handle what any
// server sends.
func listing(tools []*sdk.Tool) *sdk.Server {
	srv := sdk.NewServer(&sdk.Implementation{Name: mcpApp, Version: "0.0.1"},
		&sdk.ServerOptions{Capabilities: &sdk.ServerCapabilities{Tools: &sdk.ToolCapabilities{}}})
	srv.AddReceivingMiddleware(func(next sdk.MethodHandler) sdk.MethodHandler {
		return func(ctx context.Context, method string, req sdk.Request) (sdk.Result, error) {
			if method == "tools/list" {
				return &sdk.ListToolsResult{Tools: tools}, nil
			}
			return next(ctx, method, req)
		}
	})
	return srv
}
