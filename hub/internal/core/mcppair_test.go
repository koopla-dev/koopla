package core_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestPairMCP: a pairing lists the tools, publishes them as the app, and
// makes a token with exactly actions:serve whose secret nobody gets
// (ADR-0025 §7).
func TestPairMCP(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool, sendEmailTool))
	code := h.code(t)
	before := h.auditHead(t)
	sub := h.feed.Subscribe(t.Context())

	paired, err := h.mcp.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL})
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}

	if paired.Secret != "" {
		t.Error("the pairing returned a secret")
	}
	if diff := cmp.Diff([]domain.Scope{domain.ScopeActionsServe}, paired.Token.Scopes); diff != "" || paired.Token.App != "mailer" || paired.Token.Kind != domain.TokenApp {
		t.Errorf("token = %s %s %v, want mailer's app token with only actions:serve", paired.Token.Kind, paired.Token.App, paired.Token.Scopes)
	}
	if paired.MCP == nil || paired.MCP.Outcome != domain.MCPPublished || paired.MCP.Version.String() != "1.0.0" ||
		paired.MCP.Previous != nil || paired.MCP.Tools != 2 || !paired.Published.Created {
		t.Errorf("MCP = %+v, want mailer 1.0.0 published from 2 tools", paired.MCP)
	}
	app := h.mailer(t)
	if app.Current.Transport != (domain.Transport{Kind: domain.TransportMCP, URL: mailerURL}) {
		t.Errorf("mailer's transport = %+v, want mcp at %s", app.Current.Transport, mailerURL)
	}
	if diff := cmp.Diff([]string{"mailer " + mailerURL}, h.servers.lists()); diff != "" {
		t.Errorf("lists (-want +got):\n%s", diff)
	}
	log := h.auditLog(t, before)
	if len(log) != 2 || log[0] != `contract.published app [mailer] {"version":"1.0.0","previous":null,"breaking":0,"findings":[]}` ||
		!strings.HasPrefix(log[1], `app.paired app [mailer] {"code":"pc_`) || !strings.HasSuffix(log[1], `"scopes":["actions:serve"]}`) {
		t.Errorf("audit = %q, want the app's contract.published and app.paired", log)
	}
	want := []core.Topic{core.TopicApps, core.TopicAudit, core.TopicPairingCodes, core.TopicTokens}
	if diff := cmp.Diff(want, sub.Take()); diff != "" {
		t.Errorf("topics (-want +got):\n%s", diff)
	}
}

// TestPairMCPChecksTheCodeFirst: a client without a valid code can't make
// the hub connect anywhere (ADR-0025 §7).
func TestPairMCPChecksTheCodeFirst(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	expired := h.code(t)
	h.clock.Advance(domain.PairingCodeLifetime)
	noServe, err := h.access.CreatePairingCode(t.Context(), h.operator, []string{"contracts:publish", "events:publish"})
	if err != nil {
		t.Fatal(err)
	}
	used := h.code(t)
	if _, err := h.mcp.Pair(t.Context(), used, domain.MCPPairing{App: "mailer", URL: mailerURL}); err != nil {
		t.Fatal(err)
	}
	listed := len(h.servers.lists())

	for _, tt := range []struct {
		name  string
		code  string
		check func(error) bool
	}{
		{"an unknown code", "KPL-AAA-AAA", func(err error) bool { return errors.Is(err, domain.ErrPairingCodeInvalid) }},
		{"a malformed code", "nope", func(err error) bool { return errors.Is(err, domain.ErrPairingCodeInvalid) }},
		{"a used code", used, func(err error) bool { return errors.Is(err, domain.ErrPairingCodeUsed) }},
		{"an expired code", expired, func(err error) bool { return errors.Is(err, domain.ErrPairingCodeExpired) }},
		{"a code without actions:serve", noServe.Code, func(err error) bool {
			var forbidden *domain.ForbiddenError
			return errors.As(err, &forbidden) && forbidden.Scope == domain.ScopeActionsServe
		}},
	} {
		if _, err := h.mcp.Pair(t.Context(), tt.code, domain.MCPPairing{App: "mailer", URL: mailerURL}); !tt.check(err) {
			t.Errorf("%s: Pair = %v", tt.name, err)
		}
	}
	if n := len(h.servers.lists()); n != listed {
		t.Errorf("the hub listed tools %d times for codes it refused", n-listed)
	}
}

// TestPairMCPSharesFailedAttempts with Access.Pair: both forms count wrong
// codes together, so alternating them gains nothing (ADR-0007 §4).
func TestPairMCPSharesFailedAttempts(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	for i := range 10 {
		var err error
		if i%2 == 0 {
			_, err = h.mcp.Pair(t.Context(), "KPL-AAA-AAA", domain.MCPPairing{App: "mailer", URL: mailerURL})
		} else {
			_, err = h.mcpAccess.Pair(t.Context(), "KPL-AAA-AAA", manifest("1.0.0"))
		}
		if !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Fatalf("failure %d = %v, want ErrPairingCodeInvalid", i+1, err)
		}
	}
	_, err := h.mcp.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL})
	var tooMany *domain.TooManyAttemptsError
	if !errors.As(err, &tooMany) {
		t.Errorf("after 10 wrong codes of both forms: %v, want *TooManyAttemptsError", err)
	}
}

// TestPairMCPUnreachableLeavesTheCodeActive: a list that fails answers
// mcp_unreachable, and neither spends the code nor an attempt, since the
// code was good (ADR-0025 §7).
func TestPairMCPUnreachableLeavesTheCodeActive(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPNeedsAuthorization, HTTPStatus: 401})
	created, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
	if err != nil {
		t.Fatal(err)
	}

	for range 20 {
		_, err := h.mcp.Pair(t.Context(), created.Code, domain.MCPPairing{App: "mailer", URL: mailerURL})
		var unreachable *domain.MCPUnreachableError
		if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNeedsAuthorization {
			t.Fatalf("Pair = %v, want the list's *MCPUnreachableError", err)
		}
	}
	status, err := h.access.PairingCode(t.Context(), h.operator, created.PairingCode.ID)
	if err != nil || status.Status != domain.PairingCodeActive {
		t.Fatalf("the code is %s, %v; want active", status.Status, err)
	}
	if _, err := h.registry.App(t.Context(), h.operator, "mailer"); err == nil {
		t.Error("a pairing that couldn't list published")
	}
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	if _, err := h.mcp.Pair(t.Context(), created.Code, domain.MCPPairing{App: "mailer", URL: mailerURL}); err != nil {
		t.Errorf("Pair once the server answers: %v", err)
	}
}

// TestPairMCPAppManaged: an app the MCP config declares is the operator's.
func TestPairMCPAppManaged(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool))

	_, err := h.mcp.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL})

	var managed *domain.AppManagedError
	if !errors.As(err, &managed) || managed.App != "mailer" {
		t.Errorf("Pair = %v, want an *AppManagedError", err)
	}
	if n := len(h.servers.lists()); n != 0 {
		t.Errorf("the hub listed a managed app's tools %d times", n)
	}
}

// TestPairMCPAgain makes a new token and syncs: the same tools at the same
// url change nothing, and a new url alone is a patch (ADR-0025 §5, §7).
func TestPairMCPAgain(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	first := h.pairMCP(t, mailerURL)
	h.clock.Advance(time.Minute)

	same := h.pairMCP(t, mailerURL)
	if same.MCP.Outcome != domain.MCPUnchanged || same.MCP.Version.String() != "1.0.0" || same.Published.Created ||
		same.Token.ID == first.Token.ID {
		t.Errorf("Pair again = %s %s, created %t, token %s; want unchanged 1.0.0 with a new token",
			same.MCP.Outcome, same.MCP.Version, same.Published.Created, same.Token.ID)
	}
	moved := h.pairMCP(t, "https://mailer.example/v2/mcp")
	if moved.MCP.Outcome != domain.MCPPublished || moved.MCP.Version.String() != "1.0.1" {
		t.Errorf("Pair at a new url = %s %s, want published 1.0.1", moved.MCP.Outcome, moved.MCP.Version)
	}
	if got := h.mailer(t).Current.Transport.URL; got != "https://mailer.example/v2/mcp" {
		t.Errorf("mailer is at %s, want the new url", got)
	}
}

// TestPairMCPPausesARule: a pairing that removes a tool a rule calls pauses
// the rule and reports it, without refusing the pairing (ADR-0022 §3).
func TestPairMCPPausesARule(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool, sendEmailTool))
	h.pairMCP(t, mailerURL)
	h.apply(t, receiptRule)
	h.servers.serve("mailer", tools(t, sendEmailTool))

	paired := h.pairMCP(t, mailerURL)

	if diff := cmp.Diff(pausedBy{"receipt-on-order": {"action_removed /actions/send_receipt/"}}, pausedOf(paired.Rules)); diff != "" {
		t.Errorf("paused (-want +got):\n%s", diff)
	}
	if paired.MCP.Version.String() != "2.0.0" || paired.MCP.Rules.Using != 1 {
		t.Errorf("MCP = %s using %d, want 2.0.0 used by 1", paired.MCP.Version, paired.MCP.Rules.Using)
	}
}
