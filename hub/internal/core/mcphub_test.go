package core_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The reference mailer's tools (ADR-0025 §9), as tools/list writes them,
// and the rule that sends a receipt for each order the shop.json fixture
// takes.
const (
	sendReceiptTool = `{"name": "send_receipt", "description": "Send a receipt for an order", "inputSchema": {
		"type": "object", "required": ["to", "order", "amount", "currency"], "properties": {
			"to": {"type": "string"}, "order": {"type": "string"}, "amount": {"type": "number"}, "currency": {"type": "string"}}}}`
	sendEmailTool = `{"name": "send_email", "description": "Send an email", "inputSchema": {
		"type": "object", "required": ["to", "subject", "body"], "properties": {
			"to": {"type": "string"}, "subject": {"type": "string"}, "body": {"type": "string"}}}}`
	receiptRule = `{"rule": "receipt-on-order", "on": "shop.order.paid", "call": "mailer.send_receipt",
		"map": {"to": "$.customer.email", "order": "$.order.id", "amount": "$.total", "currency": "$.currency"}}`
	mailerURL = "https://mailer.example/mcp"
)

// tools parses a tools/list result's tools.
func tools(t *testing.T, list ...string) []domain.MCPTool {
	t.Helper()
	out, err := domain.ParseMCPTools([]byte("[" + strings.Join(list, ",") + "]"))
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// mcpHub is a ruleHub with MCP: its syncs and pairings on an Access whose
// wakes it counts, fake MCP servers, and Calls that send mcp apps' calls to
// a fake caller.
type mcpHub struct {
	*ruleHub
	servers   *fakeServers
	mcp       *core.MCP
	mcpAccess *core.Access // the Access mcp pairs with
	mcpCalls  *core.Calls
	mcpCaller *fakeCaller
	woke      atomic.Int32
}

func newMCPHub(t *testing.T, configured ...domain.AppID) *mcpHub {
	t.Helper()
	h := &mcpHub{ruleHub: newRuleHub(t), servers: newFakeServers(configured...)}
	h.mcpAccess = core.NewAccess(h.store, h.feed, h.clock.Now, streamRandom(5), core.Hooks{Wake: func() { h.woke.Add(1) }}, testSealingKey)
	h.mcp = core.NewMCP(h.mcpAccess, h.servers)
	h.mcpCaller = &fakeCaller{clock: h.clock}
	h.mcpCalls = core.NewCalls(h.store, h.feed, map[domain.TransportKind]core.Caller{domain.TransportMCP: h.mcpCaller},
		h.clock.Now, &counterRandom{}, h.logger(), testSealingKey, core.Hooks{})
	return h
}

// sync syncs mailer as the operator.
func (h *mcpHub) sync(t *testing.T) domain.MCPSync {
	t.Helper()
	s, err := h.mcp.Sync(t.Context(), h.operator, "mailer")
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}
	return s
}

// pairMCP pairs mailer at url with a new code of the default scopes.
func (h *mcpHub) pairMCP(t *testing.T, url string) core.Paired {
	t.Helper()
	paired, err := h.mcp.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: url})
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	return paired
}

// mailer reads mailer as the operator.
func (h *mcpHub) mailer(t *testing.T) core.AppStatus {
	t.Helper()
	s, err := h.registry.App(t.Context(), h.operator, "mailer")
	if err != nil {
		t.Fatalf("App: %v", err)
	}
	return s
}

// auditLog names each audit entry after the first n as "<action> <actor>
// <apps> <detail>".
func (h *mcpHub) auditLog(t *testing.T, n int) []string {
	t.Helper()
	var entries []domain.AuditEntry
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		entries, err = tx.AuditEntriesAfter(t.Context(), int64(n), 10_000)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, e := range entries {
		out = append(out, fmt.Sprintf("%s %s %v %s", e.Action, e.Actor, e.Apps, e.Detail))
	}
	return out
}

// auditHead returns how many entries the log has.
func (h *mcpHub) auditHead(t *testing.T) int {
	t.Helper()
	var head domain.AuditHead
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		head, err = tx.AuditHead(t.Context())
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return int(head.Seq)
}

// fakeServers is core.MCPServers with a tool list per app. A stdio list
// (url "") of an app it doesn't run fails with ErrNotServing, as the port
// says. While gate is set, each list waits for it to close. A server that
// needs a bearer token answers 401 to a list without it.
type fakeServers struct {
	mu         sync.Mutex
	configured []domain.AppID
	tools      map[domain.AppID][]domain.MCPTool
	fail       map[domain.AppID]error
	need       map[domain.AppID]string // the bearer token a server needs
	gate       chan struct{}
	listed     []string // "app url" of each list
	bearers    []string // the bearer token each list presented
	inFlight   int
	most       int // the most lists in flight at once
}

func newFakeServers(configured ...domain.AppID) *fakeServers {
	return &fakeServers{
		configured: slices.Sorted(slices.Values(configured)),
		tools:      map[domain.AppID][]domain.MCPTool{},
		fail:       map[domain.AppID]error{},
		need:       map[domain.AppID]string{},
	}
}

func (f *fakeServers) serve(app domain.AppID, tools []domain.MCPTool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tools[app], f.fail[app] = tools, nil
}

// failMailer makes mailer's lists fail with err.
func (f *fakeServers) failMailer(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fail["mailer"] = err
}

// hold makes lists wait until the returned function is called.
func (f *fakeServers) hold() (release func()) {
	gate := make(chan struct{})
	f.mu.Lock()
	f.gate = gate
	f.mu.Unlock()
	return func() {
		f.mu.Lock()
		f.gate = nil
		f.mu.Unlock()
		close(gate)
	}
}

// needBearer makes app's server answer 401 unless a list presents bearer.
func (f *fakeServers) needBearer(app domain.AppID, bearer string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.need[app] = bearer
}

// presented returns the bearer token each list presented, "" for none.
func (f *fakeServers) presented() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.bearers)
}

func (f *fakeServers) ListTools(ctx context.Context, app domain.AppID, to domain.Endpoint) ([]domain.MCPTool, error) {
	url := to.Transport.URL
	f.mu.Lock()
	f.listed = append(f.listed, string(app)+" "+url)
	f.bearers = append(f.bearers, to.Bearer.Reveal())
	f.inFlight++
	f.most = max(f.most, f.inFlight)
	gate := f.gate
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		f.inFlight--
		f.mu.Unlock()
	}()

	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if url == "" && !slices.Contains(f.configured, app) {
		return nil, fmt.Errorf("no stdio server %s: %w", app, domain.ErrNotServing)
	}
	if err := f.fail[app]; err != nil {
		return nil, err
	}
	if need, ok := f.need[app]; ok && to.Bearer.Reveal() != need {
		reason := domain.MCPNeedsAuthorization
		if to.Bearer != "" {
			reason = domain.MCPAuthorizationRefused
		}
		return nil, &domain.MCPUnreachableError{Reason: reason, HTTPStatus: 401}
	}
	return slices.Clone(f.tools[app]), nil
}

func (f *fakeServers) Runs(app domain.AppID) bool { return slices.Contains(f.configured, app) }

func (f *fakeServers) Configured() []domain.AppID { return slices.Clone(f.configured) }

// lists returns "app url" for each list so far.
func (f *fakeServers) lists() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.listed)
}

func (f *fakeServers) mostInFlight() (now, most int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.inFlight, f.most
}
