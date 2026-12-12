package core_test

import (
	"slices"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// lastUsed reads the LastUsedAt of the token with id, as the operator.
func (h *mcpHub) lastUsed(t *testing.T, id domain.TokenID) time.Time {
	t.Helper()
	tokens, err := h.access.Tokens(t.Context(), h.operator)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(tokens, func(tok core.ListedToken) bool { return tok.ID == id })
	if i < 0 {
		t.Fatalf("no token %s", id)
	}
	return tokens[i].LastUsedAt
}

// TestSyncUsesTheServingToken: nothing presents a paired MCP app's token,
// so the hub listing its tools under it is its use, written at most once a
// minute as Authenticate writes it (ADR-0025 §7).
func TestSyncUsesTheServingToken(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairMCP(t, mailerURL)
	if used := h.lastUsed(t, paired.Token.ID); !used.IsZero() {
		t.Fatalf("a new token was used at %s, want never", used)
	}

	h.clock.Advance(10 * time.Second)
	sub := h.feed.Subscribe(t.Context())
	h.sync(t)
	first := h.clock.Now()
	if used := h.lastUsed(t, paired.Token.ID); !used.Equal(first) {
		t.Errorf("after a sync the token was used at %s, want %s", used, first)
	}
	if topics := sub.Take(); !slices.Contains(topics, core.TopicTokens) {
		t.Errorf("the sync published %v, want tokens", topics)
	}

	h.clock.Advance(30 * time.Second)
	h.sync(t)
	if used := h.lastUsed(t, paired.Token.ID); !used.Equal(first) {
		t.Errorf("a sync within the minute wrote the token's use at %s, want it kept at %s", used, first)
	}
	if topics := sub.Take(); slices.Contains(topics, core.TopicTokens) {
		t.Errorf("a sync that wrote no token published %v", topics)
	}

	h.clock.Advance(31 * time.Second)
	h.sync(t)
	if used := h.lastUsed(t, paired.Token.ID); !used.Equal(h.clock.Now()) {
		t.Errorf("a sync after the minute left the token's use at %s, want %s", used, h.clock.Now())
	}
}

// TestCallUsesTheServingToken: an attempt the hub sends to a paired MCP app
// is its token's use; a call refused before sending is not.
func TestCallUsesTheServingToken(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairMCP(t, mailerURL)
	h.mcpCaller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{Result: []byte(`{"content":[]}`), Body: []byte(`{"content":[]}`)}, nil
	})
	call := domain.CallRequest{
		App: "mailer", Action: "send_receipt", Meta: domain.CallMeta{Attempt: 1},
		Params: []byte(`{"to":"ana@example.com","order":"ord_1","amount":129.9,"currency":"EUR"}`),
	}

	h.clock.Advance(10 * time.Second)
	refused := call
	refused.Params = []byte(`{"to":"ana@example.com"}`)
	if rec, err := h.mcpCalls.Call(t.Context(), h.operator, refused); err != nil || rec.Outcome != domain.CallInputInvalid {
		t.Fatalf("Call with a bad input = %s, %v; want input_invalid", rec.Outcome, err)
	}
	if used := h.lastUsed(t, paired.Token.ID); !used.IsZero() {
		t.Errorf("a call refused before sending used the token at %s", used)
	}

	sub := h.feed.Subscribe(t.Context())
	if rec, err := h.mcpCalls.Call(t.Context(), h.operator, call); err != nil || rec.Outcome != domain.CallOK {
		t.Fatalf("Call = %s, %v; want ok", rec.Outcome, err)
	}
	if used := h.lastUsed(t, paired.Token.ID); !used.Equal(h.clock.Now()) {
		t.Errorf("after a call the token was used at %s, want %s", used, h.clock.Now())
	}
	if topics := sub.Take(); !slices.Contains(topics, core.TopicTokens) {
		t.Errorf("the call published %v, want tokens", topics)
	}
}
