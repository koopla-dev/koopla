package domain_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestCanReceiveCalls(t *testing.T) {
	t.Parallel()

	serving := domain.Token{
		ID: "tok_1", Kind: domain.TokenApp, App: "invoicer", CreatedAt: t0,
		Scopes: []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsPublish},
	}
	revoked := serving
	revoked.ID, revoked.RevokedAt = "tok_2", t0.Add(time.Minute)
	noServe := serving
	noServe.ID, noServe.Scopes = "tok_3", []domain.Scope{domain.ScopeContractsPublish, domain.ScopeEventsPublish}

	http := domain.Transport{Kind: domain.TransportHTTP, URL: "https://invoicer.example/rpc"}
	// A paired MCP server is allowed calls by its token, as an http app is.
	paired := domain.Transport{Kind: domain.TransportMCP, URL: "https://mailer.example/mcp"}
	// A stdio server's grant is the hub's MCP config, which only the adapter
	// knows: it refuses an app it doesn't run (ADR-0025 §6).
	stdio := domain.Transport{Kind: domain.TransportMCP}
	// A linked app is called while its link has an active token
	// (ADR-0035 §4).
	socket := domain.Transport{Kind: domain.TransportWebSocket}
	link := domain.Token{ID: "tok_4", Kind: domain.TokenLink, Link: "ada", CreatedAt: t0}
	revokedLink := link
	revokedLink.ID, revokedLink.RevokedAt = "tok_5", t0.Add(time.Minute)

	tests := []struct {
		name   string
		to     domain.Transport
		tokens []domain.Token
		want   bool
	}{
		{"no token", http, nil, false},
		{"an active token with actions:serve", http, []domain.Token{serving}, true},
		{"a revoked token", http, []domain.Token{revoked}, false},
		{"a token without actions:serve", http, []domain.Token{noServe}, false},
		{"a revoked token and an active one", http, []domain.Token{revoked, noServe, serving}, true},
		{"a paired MCP server with no token", paired, nil, false},
		{"a paired MCP server with an active token with actions:serve", paired, []domain.Token{serving}, true},
		{"a paired MCP server with a revoked token", paired, []domain.Token{revoked}, false},
		{"a paired MCP server with a token without actions:serve", paired, []domain.Token{noServe}, false},
		{"a stdio MCP server with no token", stdio, nil, true},
		{"a stdio MCP server with a revoked token", stdio, []domain.Token{revoked}, true},
		{"a linked app whose link has an active token", socket, []domain.Token{link}, true},
		{"a linked app whose link's tokens are revoked", socket, []domain.Token{revokedLink}, false},
		{"a linked app with a revoked and an active link token", socket, []domain.Token{revokedLink, link}, true},
	}
	for _, tt := range tests {
		if got := domain.CanReceiveCalls(tt.to, tt.tokens, t0.Add(time.Hour)); got != tt.want {
			t.Errorf("CanReceiveCalls with %s = %t, want %t", tt.name, got, tt.want)
		}
	}
}

func TestCallOutcomes(t *testing.T) {
	t.Parallel()

	contractFailures := map[domain.CallOutcome]bool{domain.CallInputInvalid: true, domain.CallOutputInvalid: true}
	notAttempted := map[domain.CallOutcome]bool{domain.CallInputInvalid: true, domain.CallRefused: true}
	answered := map[domain.CallOutcome]bool{domain.CallOK: true, domain.CallAppError: true, domain.CallOutputInvalid: true}

	outcomes := domain.CallOutcomes()
	if len(outcomes) != 9 {
		t.Fatalf("CallOutcomes has %d outcomes, want the 9 of ADR-0009 §2", len(outcomes))
	}
	for _, o := range outcomes {
		if got := (domain.CallRecord{Outcome: o}).ContractFailure(); got != contractFailures[o] {
			t.Errorf("ContractFailure for %s = %t, want %t", o, got, contractFailures[o])
		}
		if got := o.Attempted(); got != !notAttempted[o] {
			t.Errorf("%s.Attempted() = %t, want %t", o, got, !notAttempted[o])
		}
		if got := o.Answered(); got != answered[o] {
			t.Errorf("%s.Answered() = %t, want %t", o, got, answered[o])
		}
	}
}

func TestNewCallID(t *testing.T) {
	t.Parallel()

	got := domain.NewCallID([domain.CallIDBytes]byte{0x8f, 0x01, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0xff})
	if diff := cmp.Diff(domain.CallID("call_8f01000102030405060708090a0b0cff"), got); diff != "" {
		t.Errorf("NewCallID mismatch (-want +got):\n%s", diff)
	}
	if len(got) != 37 {
		t.Errorf("len(NewCallID) = %d, want 37 (ADR-0013 §6)", len(got))
	}
	// The id is valid in a request, as call.schema.json's $defs/id says.
	request := `{"jsonrpc":"2.0","id":"` + string(got) + `","method":"create_invoice","params":{},"meta":{"attempt":1}}`
	if err := validate.Call([]byte(request)); err != nil {
		t.Errorf("a request with the new id is invalid: %v", err)
	}
}

func TestCallOutcomeUnreached(t *testing.T) {
	t.Parallel()

	for _, o := range domain.CallOutcomes() {
		want := o == domain.CallUnreachable || o == domain.CallTimeout
		if got := o.Unreached(); got != want {
			t.Errorf("%s.Unreached() = %t, want %t", o, got, want)
		}
	}
}

func TestCallErrorsUnwrap(t *testing.T) {
	t.Parallel()

	problems := []validate.Problem{{Code: validate.CodeSchema, At: "/id"}}
	var checker *validate.InvalidError
	if err := error(&domain.BadResponseError{HTTPStatus: 200, Problems: problems}); !errors.As(err, &checker) {
		t.Error("a BadResponseError with problems does not unwrap to *validate.InvalidError")
	}
	if err := error(&domain.BadResponseError{HTTPStatus: 200, Reason: "wrong id"}); errors.As(err, &checker) {
		t.Error("a BadResponseError without problems unwraps to *validate.InvalidError")
	}
	cause := errors.New("connection refused")
	if err := error(&domain.UnreachableError{Err: cause}); !errors.Is(err, cause) {
		t.Error("an UnreachableError does not unwrap to its cause")
	}
}
