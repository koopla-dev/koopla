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

	tests := []struct {
		name   string
		tokens []domain.Token
		want   bool
	}{
		{"no token", nil, false},
		{"an active token with actions:serve", []domain.Token{serving}, true},
		{"a revoked token", []domain.Token{revoked}, false},
		{"a token without actions:serve", []domain.Token{noServe}, false},
		{"a revoked token and an active one", []domain.Token{revoked, noServe, serving}, true},
	}
	for _, tt := range tests {
		if got := domain.CanReceiveCalls(tt.tokens, t0.Add(time.Hour)); got != tt.want {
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

	got := domain.NewCallID([8]byte{0x8f, 0x01, 0, 1, 2, 3, 4, 5})
	if diff := cmp.Diff(domain.CallID("call_8f01000102030405"), got); diff != "" {
		t.Errorf("NewCallID mismatch (-want +got):\n%s", diff)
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
