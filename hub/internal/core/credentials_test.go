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

// testSealingKey seals the server credentials of every test hub.
var testSealingKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{0x5e, 0xa1})

// The made-up bearer tokens of these tests. No output may hold one.
const (
	bearerA = "sentinel-bearer-a"
	bearerB = "sentinel-bearer-b"
)

// pairWithA pairs mailer at mailerURL with a new code and bearerA.
func (h *mcpHub) pairWithA(t *testing.T) core.Paired {
	t.Helper()
	paired, err := h.mcp.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerA})
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	return paired
}

// stored reads the token's sealed credential, and false when it has none.
func (h *mcpHub) stored(t *testing.T, token domain.TokenID) (domain.SealedCredential, bool) {
	t.Helper()
	var (
		c     domain.SealedCredential
		found bool
	)
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		c, err = tx.ServerCredential(t.Context(), token)
		var notFound *domain.CredentialNotFoundError
		if errors.As(err, &notFound) {
			return nil
		}
		found = err == nil
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return c, found
}

// listed returns mailer's listed tokens as the operator sees them.
func (h *mcpHub) listed(t *testing.T, access *core.Access) []core.ListedToken {
	t.Helper()
	tokens, err := access.Tokens(t.Context(), h.operator)
	if err != nil {
		t.Fatal(err)
	}
	var out []core.ListedToken
	for _, tok := range tokens {
		if tok.App == "mailer" {
			out = append(out, tok)
		}
	}
	return out
}

// answerOK makes mailer's calls succeed.
func (h *mcpHub) answerOK() {
	h.mcpCaller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{Result: []byte(`{"content":[]}`), Body: []byte(`{"content":[]}`)}, nil
	})
}

var receiptCall = domain.CallRequest{
	App: "mailer", Action: "send_receipt", Meta: domain.CallMeta{Attempt: 1},
	Params: []byte(`{"to":"ana@example.com","order":"ord_1","amount":129.9,"currency":"EUR"}`),
}

// TestPairMCPWithABearer: a server that needs a token fails the pairing
// with the reason authorization and leaves the code active; the same code
// with the token pairs, seals it for the new token, and the hub presents it
// on every list and call after (ADR-0030 §4, §7, §8).
func TestPairMCPWithABearer(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.servers.needBearer("mailer", bearerA)
	code := h.code(t)
	before := h.auditHead(t)

	_, err := h.mcp.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL})
	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNeedsAuthorization {
		t.Fatalf("Pair without a token = %v, want mcp_unreachable authorization", err)
	}
	_, err = h.mcp.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: "wrong"})
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPAuthorizationRefused {
		t.Fatalf("Pair with a wrong token = %v, want mcp_unreachable authorization_refused", err)
	}
	paired, err := h.mcp.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerA})
	if err != nil {
		t.Fatalf("Pair with the token, on the same code: %v", err)
	}

	want := &domain.ServerCredentialStatus{
		Kind: domain.CredentialBearer, Origin: "https://mailer.example", SetAt: h.clock.Now().Truncate(time.Millisecond), State: domain.CredentialOK,
	}
	if diff := cmp.Diff(want, paired.Token.Credential); diff != "" {
		t.Errorf("the pairing's credential (-want +got):\n%s", diff)
	}
	c, ok := h.stored(t, paired.Token.ID)
	if !ok {
		t.Fatal("no credential stored")
	}
	if secret, err := c.Open(testSealingKey); err != nil || secret.Reveal() != bearerA {
		t.Errorf("the stored credential opens to %v, %v", secret.Reveal(), err)
	}
	if strings.Contains(string(c.Sealed), bearerA) {
		t.Error("the store holds the token as it is")
	}
	log := h.auditLog(t, before)
	if len(log) != 3 || !strings.HasPrefix(log[1], "app.paired app [mailer]") ||
		log[2] != `token.credential_set app [mailer] {"token":"`+string(paired.Token.ID)+`","prefix":"`+paired.Token.Prefix+`","kind":"bearer","origin":"https://mailer.example"}` {
		t.Errorf("audit = %q, want contract.published, app.paired and token.credential_set", log)
	}

	h.sync(t)
	h.answerOK()
	if rec, err := h.mcpCalls.Call(t.Context(), h.operator, receiptCall); err != nil || rec.Outcome != domain.CallOK {
		t.Fatalf("Call = %s, %v", rec.Outcome, err)
	}
	if diff := cmp.Diff([]string{"", "wrong", bearerA, bearerA}, h.servers.presented()); diff != "" {
		t.Errorf("the lists presented (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]string{bearerA}, h.mcpCaller.bearers()); diff != "" {
		t.Errorf("the calls presented (-want +got):\n%s", diff)
	}
	if listed := h.listed(t, h.access); len(listed) != 1 || listed[0].Credential == nil || listed[0].Credential.State != domain.CredentialOK {
		t.Errorf("Tokens = %+v, want mailer's token with its credential ok", listed)
	}
}

// TestPairMCPAgainSupersedesTheOldToken: pairing again revokes the app's
// old app token with its credential, by the pairing's actor; a CI token
// stays (ADR-0030 §5).
func TestPairMCPAgainSupersedesTheOldToken(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	first := h.pairWithA(t)
	ci, err := h.access.CreateToken(t.Context(), h.operator, domain.TokenRequest{Kind: domain.TokenCI, App: "mailer"})
	if err != nil {
		t.Fatal(err)
	}
	h.clock.Advance(time.Minute)
	code := h.code(t)
	before := h.auditHead(t)

	second, err := h.mcp.Pair(t.Context(), code, domain.MCPPairing{App: "mailer", URL: mailerURL, Bearer: bearerB})
	if err != nil {
		t.Fatal(err)
	}

	if _, ok := h.stored(t, first.Token.ID); ok {
		t.Error("the old token's credential is still stored")
	}
	listed := h.listed(t, h.access)
	var ids []domain.TokenID
	for _, tok := range listed {
		ids = append(ids, tok.ID)
	}
	if diff := cmp.Diff([]domain.TokenID{second.Token.ID, ci.Token.ID}, ids); diff != "" {
		t.Errorf("mailer's tokens (-want +got):\n%s", diff)
	}
	log := h.auditLog(t, before)
	revoked := `token.revoked app [mailer] {"token":"` + string(first.Token.ID) + `","prefix":"` + first.Token.Prefix + `","serverCredential":"bearer"}`
	if len(log) != 3 || log[0] != revoked || !strings.HasPrefix(log[1], "app.paired") || !strings.HasPrefix(log[2], "token.credential_set") {
		t.Errorf("audit = %q, want the old token revoked, app.paired and token.credential_set", log)
	}

	h.answerOK()
	if rec, err := h.mcpCalls.Call(t.Context(), h.operator, receiptCall); err != nil || rec.Outcome != domain.CallOK {
		t.Fatalf("Call = %s, %v", rec.Outcome, err)
	}
	if diff := cmp.Diff([]string{bearerB}, h.mcpCaller.bearers()); diff != "" {
		t.Errorf("the call presented (-want +got):\n%s", diff)
	}
}

// TestRevokeDeletesTheCredential is the second "done when": revoking the
// serving token deletes its credential in the same Update, and stops the
// calls (ADR-0030 §5).
func TestRevokeDeletesTheCredential(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairWithA(t)
	before := h.auditHead(t)

	if err := h.access.RevokeToken(t.Context(), h.operator, paired.Token.ID); err != nil {
		t.Fatal(err)
	}

	if _, ok := h.stored(t, paired.Token.ID); ok {
		t.Error("the credential is still stored after the revoke")
	}
	log := h.auditLog(t, before)
	want := []string{`token.revoked operator [mailer] {"token":"` + string(paired.Token.ID) + `","prefix":"` + paired.Token.Prefix + `","serverCredential":"bearer"}`}
	if diff := cmp.Diff(want, log); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
	rec, err := h.mcpCalls.Call(t.Context(), h.operator, receiptCall)
	if err != nil || rec.Outcome != domain.CallRefused || rec.Reason != domain.RefusedNotServing {
		t.Errorf("Call after the revoke = %s %s, %v; want refused not_serving", rec.Outcome, rec.Reason, err)
	}
	if n := len(h.mcpCaller.requests()); n != 0 {
		t.Errorf("the caller was sent %d calls, want none", n)
	}
	if err := h.access.RevokeToken(t.Context(), h.operator, paired.Token.ID); err != nil || len(h.auditLog(t, before)) != 1 {
		t.Errorf("a second revoke: %v, or it wrote an entry", err)
	}
}

// TestNoBearerForAnotherOrigin: a manifest that moves the app's url to
// another origin never receives the credential, and Settings says why
// (ADR-0030 §4).
func TestNoBearerForAnotherOrigin(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.pairWithA(t)
	current, err := h.registry.Manifest(t.Context(), h.operator, "mailer", "1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	moved := strings.Replace(strings.Replace(string(current.Document), mailerURL, "https://elsewhere.example/mcp", 1), `"1.0.0"`, `"1.0.1"`, 1)
	if _, err := h.registry.Publish(t.Context(), h.operator, []byte(moved)); err != nil {
		t.Fatalf("Publish: %v", err)
	}

	h.sync(t)
	h.answerOK()
	if _, err := h.mcpCalls.Call(t.Context(), h.operator, receiptCall); err != nil {
		t.Fatal(err)
	}
	if got := h.servers.presented(); got[len(got)-1] != "" {
		t.Errorf("the sync presented %q to another origin", got[len(got)-1])
	}
	if diff := cmp.Diff([]string{""}, h.mcpCaller.bearers()); diff != "" {
		t.Errorf("the call presented (-want +got):\n%s", diff)
	}
	if listed := h.listed(t, h.access); len(listed) != 1 || listed[0].Credential == nil || listed[0].Credential.State != domain.CredentialOtherOrigin {
		t.Errorf("Tokens = %+v, want the credential other_origin", listed)
	}
}

// TestNoBearerUnderAnotherKey: a hub started with another sealing key
// presents nothing, shows the credential as unreadable, names the app at
// start and deletes nothing (ADR-0030 §3).
func TestNoBearerUnderAnotherKey(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairWithA(t)
	otherKey := domain.NewSealingKey([domain.SealingKeyBytes]byte{0x07})
	access := core.NewAccess(h.store, h.feed, h.clock.Now, streamRandom(7), core.Hooks{}, otherKey)
	mcp := core.NewMCP(access, h.servers)
	calls := core.NewCalls(h.store, h.feed, map[domain.TransportKind]core.Caller{domain.TransportMCP: h.mcpCaller},
		h.clock.Now, &counterRandom{}, h.logger(), otherKey, core.Hooks{})

	unreadable, err := access.UnreadableCredentials(t.Context())
	if err != nil || !cmp.Equal([]domain.AppID{"mailer"}, unreadable) {
		t.Errorf("UnreadableCredentials = %v, %v, want mailer", unreadable, err)
	}
	if mine, err := h.mcpAccess.UnreadableCredentials(t.Context()); err != nil || len(mine) != 0 {
		t.Errorf("UnreadableCredentials with the right key = %v, %v, want none", mine, err)
	}
	if _, err := mcp.Sync(t.Context(), h.operator, "mailer"); err != nil {
		t.Fatal(err)
	}
	h.answerOK()
	if _, err := calls.Call(t.Context(), h.operator, receiptCall); err != nil {
		t.Fatal(err)
	}
	if got := h.servers.presented(); got[len(got)-1] != "" {
		t.Errorf("the sync presented %q", got[len(got)-1])
	}
	if diff := cmp.Diff([]string{""}, h.mcpCaller.bearers()); diff != "" {
		t.Errorf("the call presented (-want +got):\n%s", diff)
	}
	if listed := h.listed(t, access); len(listed) != 1 || listed[0].Credential == nil || listed[0].Credential.State != domain.CredentialUnreadable {
		t.Errorf("Tokens = %+v, want the credential unreadable", listed)
	}
	if _, ok := h.stored(t, paired.Token.ID); !ok {
		t.Error("the credential was deleted")
	}
}

// TestSetCredential: a server that starts refusing the hub's token holds
// its calls; a token it refuses stores nothing; the right one replaces the
// credential, publishes the list, hears from the app and wakes the
// dispatcher (ADR-0030 §6, §7).
func TestSetCredential(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairWithA(t)
	h.servers.needBearer("mailer", bearerB)
	h.clock.Advance(time.Minute)
	h.mcpCaller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 401}
	})
	if rec, err := h.mcpCalls.Call(t.Context(), h.operator, receiptCall); err != nil || rec.Outcome != domain.CallUnreachable || rec.HTTPStatus != 401 {
		t.Fatalf("Call = %s %d, %v; want unreachable 401", rec.Outcome, rec.HTTPStatus, err)
	}
	h.clock.Advance(time.Minute)
	before := h.auditHead(t)

	_, err := h.mcp.SetCredential(t.Context(), h.operator, paired.Token.ID, "still-wrong")
	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPAuthorizationRefused {
		t.Fatalf("SetCredential with a refused token = %v, want authorization_refused", err)
	}
	if c, _ := h.stored(t, paired.Token.ID); func() bool { s, _ := c.Open(testSealingKey); return s.Reveal() != bearerA }() {
		t.Error("a refused token replaced the credential")
	}
	if n := len(h.auditLog(t, before)); n != 0 {
		t.Errorf("a refused token wrote %d audit entries", n)
	}

	woke := h.woke.Load()
	sub := h.feed.Subscribe(t.Context())
	got, err := h.mcp.SetCredential(t.Context(), h.operator, paired.Token.ID, bearerB)
	if err != nil {
		t.Fatalf("SetCredential: %v", err)
	}
	if got.App != "mailer" || got.Outcome != domain.MCPUnchanged || got.Tools != 1 {
		t.Errorf("SetCredential = %+v, want mailer's unchanged list of 1 tool", got)
	}
	c, ok := h.stored(t, paired.Token.ID)
	if s, err := c.Open(testSealingKey); !ok || err != nil || s.Reveal() != bearerB || !c.SetAt.Equal(h.clock.Now().Truncate(time.Millisecond)) {
		t.Errorf("the stored credential = %+v, want the new token set now", c)
	}
	log := h.auditLog(t, before)
	want := []string{`token.credential_set operator [mailer] {"token":"` + string(paired.Token.ID) + `","prefix":"` + paired.Token.Prefix + `","kind":"bearer","origin":"https://mailer.example"}`}
	if diff := cmp.Diff(want, log); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
	if h.woke.Load() == woke {
		t.Error("the dispatcher wasn't woken, so the held calls wait")
	}
	if !h.mailer(t).Online {
		t.Error("mailer is offline after the list, want online")
	}
	topics := sub.Take()
	for _, topic := range []core.Topic{core.TopicTokens, core.TopicAudit} {
		if !strings.Contains(strings.Join(topicNames(topics), " "), string(topic)) {
			t.Errorf("topics %v lack %s", topics, topic)
		}
	}
}

func topicNames(topics []core.Topic) []string {
	out := make([]string, len(topics))
	for i, topic := range topics {
		out[i] = string(topic)
	}
	return out
}

// TestSetCredentialRefusals: only the operator sets a credential, only for
// the serving token of a paired MCP app, and nothing is listed otherwise.
func TestSetCredentialRefusals(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairWithA(t)
	ci, err := h.access.CreateToken(t.Context(), h.operator, domain.TokenRequest{Kind: domain.TokenCI, App: "mailer"})
	if err != nil {
		t.Fatal(err)
	}
	lists := len(h.servers.lists())

	var forbidden *domain.ForbiddenError
	if _, err := h.mcp.SetCredential(t.Context(), paired.Token.Principal(), paired.Token.ID, bearerB); !errors.As(err, &forbidden) &&
		!errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("as the app: %v, want forbidden", err)
	}
	for name, id := range map[string]domain.TokenID{"a CI token": ci.Token.ID, "an http app's token": h.shop.Token} {
		var notServing *domain.NotServingTokenError
		if _, err := h.mcp.SetCredential(t.Context(), h.operator, id, bearerB); !errors.As(err, &notServing) {
			t.Errorf("%s: %v, want a *NotServingTokenError", name, err)
		}
	}
	if err := h.access.RevokeToken(t.Context(), h.operator, paired.Token.ID); err != nil {
		t.Fatal(err)
	}
	for name, id := range map[string]domain.TokenID{"a revoked token": paired.Token.ID, "an unknown token": "tok_ffffffffffffffff"} {
		var notFound *domain.TokenNotFoundError
		if _, err := h.mcp.SetCredential(t.Context(), h.operator, id, bearerB); !errors.As(err, &notFound) {
			t.Errorf("%s: %v, want a *TokenNotFoundError", name, err)
		}
	}
	if n := len(h.servers.lists()); n != lists {
		t.Errorf("a refused request listed the server %d times", n-lists)
	}
}
