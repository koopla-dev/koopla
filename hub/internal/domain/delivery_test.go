package domain_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestBackoff(t *testing.T) {
	t.Parallel()

	// The table of ADR-0013 §4: the most each attempt waits.
	most := []time.Duration{
		30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute,
		16 * time.Minute, 32 * time.Minute, time.Hour, time.Hour,
	}
	for i, want := range most {
		n := i + 1
		if got := domain.Backoff(n, 0); got != want {
			t.Errorf("Backoff(%d, 0) = %s, want %s", n, got, want)
		}
		// Jitter only shortens, by up to 20%.
		near := domain.Backoff(n, 0.999999)
		if low := time.Duration(float64(want) * 0.8); near < low || near >= want {
			t.Errorf("Backoff(%d, ~1) = %s, want in (%s, %s)", n, near, low, want)
		}
	}
	if got := domain.Backoff(1, 0.5); got != 27*time.Second {
		t.Errorf("Backoff(1, 0.5) = %s, want 27s", got)
	}
	for _, n := range []int{8, 10, 64, 1 << 20} {
		if got := domain.Backoff(n, 0); got != time.Hour {
			t.Errorf("Backoff(%d, 0) = %s, want the 1h cap", n, got)
		}
	}
	if got := domain.Backoff(0, 0); got != 30*time.Second {
		t.Errorf("Backoff(0, 0) = %s, want 30s", got)
	}
}

// TestNextState checks every row of ADR-0013 §3, with and without
// idempotent, before the last attempt and at it, and with no record.
func TestNextState(t *testing.T) {
	t.Parallel()

	const (
		retried      = "retried"
		delivered    = "delivered"
		final        = "final"
		ifIdempotent = "if idempotent"
	)
	appError := func(code int) *domain.CallRecord {
		return &domain.CallRecord{Outcome: domain.CallAppError, ErrorCode: code}
	}
	outcome := func(o domain.CallOutcome) *domain.CallRecord { return &domain.CallRecord{Outcome: o} }
	rows := []struct {
		name string
		rec  *domain.CallRecord
		want string
	}{
		{"ok", outcome(domain.CallOK), delivered},
		{"app_error -32700", appError(-32700), final},
		{"app_error -32600", appError(-32600), final},
		{"app_error -32601", appError(-32601), final},
		{"app_error -32602", appError(-32602), final},
		{"app_error -32603", appError(-32603), retried},
		{"app_error of the app's own", appError(4001), retried},
		{"output_invalid", outcome(domain.CallOutputInvalid), final},
		{"input_invalid", outcome(domain.CallInputInvalid), final},
		{"refused", &domain.CallRecord{Outcome: domain.CallRefused, Reason: domain.RefusedNotServing}, final},
		{"unreachable, connection failed", outcome(domain.CallUnreachable), retried},
		{"unreachable, status 503", &domain.CallRecord{Outcome: domain.CallUnreachable, HTTPStatus: 503}, retried},
		{"timeout", outcome(domain.CallTimeout), ifIdempotent},
		{"bad_response", outcome(domain.CallBadResponse), ifIdempotent},
		{"interrupted", outcome(domain.CallInterrupted), ifIdempotent},
		{"no record", nil, ifIdempotent},
	}
	ended := time.Date(2026, 12, 6, 15, 20, 15, 0, time.UTC)
	sending := domain.Delivery{Event: "evt_1", Rule: "r", Call: "call_1", App: "invoicer", State: domain.DeliverySending}

	for _, row := range rows {
		for _, idempotent := range []bool{false, true} {
			for _, attempt := range []int{2, 3} {
				name := fmt.Sprintf("%s, idempotent %t, attempt %d of 3", row.name, idempotent, attempt)
				d := sending
				d.Attempts = attempt
				got := domain.NextState(d, row.rec, domain.RetryPolicy{Attempts: 3, Idempotent: idempotent}, ended, 0)

				want := d
				retry := row.want == retried || (row.want == ifIdempotent && idempotent)
				switch {
				case row.want == delivered:
					want.State = domain.DeliveryDelivered
				case !retry && row.rec == nil:
					want.State, want.Reason = domain.DeliveryFailed, domain.FailOutcomeUnknown
				case !retry:
					want.State, want.Reason = domain.DeliveryFailed, domain.FailNotRetryable
				case attempt == 3:
					want.State, want.Reason = domain.DeliveryFailed, domain.FailAttemptsExhausted
				default:
					want.State, want.DueAt = domain.DeliveryPending, ended.Add(domain.Backoff(attempt, 0))
				}
				if diff := cmp.Diff(want, got); diff != "" {
					t.Errorf("%s (-want +got):\n%s", name, diff)
				}
			}
		}
	}
}

// TestNextStateWithOneAttempt: attempts 1 means no retries, so a call that
// can't reach its app fails at once.
func TestNextStateWithOneAttempt(t *testing.T) {
	t.Parallel()

	d := domain.Delivery{State: domain.DeliverySending, Attempts: 1}
	got := domain.NextState(d, &domain.CallRecord{Outcome: domain.CallUnreachable}, domain.RetryPolicy{Attempts: 1}, time.Now(), 0)
	if got.State != domain.DeliveryFailed || got.Reason != domain.FailAttemptsExhausted {
		t.Errorf("NextState = %s %s, want failed attempts_exhausted", got.State, got.Reason)
	}
}
