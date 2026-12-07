package domain_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

var replayAt = time.Date(2026, 12, 7, 10, 58, 0, 120_000_000, time.UTC)

// replayed is the DeliveryReplay every Rerun below starts.
var replayed = domain.DeliveryReplay{
	ID: "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S", At: replayAt, Actor: domain.AuditByOperator, Against: domain.AgainstOriginal,
}

// failedDelivery is the quickstart's delivery after its attempts ended as
// reason.
func failedDelivery(reason domain.FailReason, attempts int) domain.Delivery {
	d := domain.Delivery{
		Event: "evt_1", Rule: "invoice-on-order", RuleSet: 3, Call: "call_1", App: "invoicer",
		Params: []byte(`{"amount":2}`), State: domain.DeliveryFailed, Attempts: attempts, Reason: reason, Changes: 4,
	}
	if reason == domain.FailMappingError {
		d.Params, d.Problems = nil, []validate.Problem{{Code: validate.CodeMappingError, At: "/amount", Message: "m"}}
	}
	return d
}

func TestRerunOriginal(t *testing.T) {
	t.Parallel()

	e := domain.EventRecord{ID: "evt_1", App: "shop", Event: "order.paid", RuleSet: 3, Payload: []byte(`{"total":2}`)}
	for _, reason := range []domain.FailReason{
		domain.FailNotRetryable, domain.FailAttemptsExhausted, domain.FailOutcomeUnknown, domain.FailExpired,
		domain.FailRuleRemoved,
	} {
		d := failedDelivery(reason, 3)
		if reason == domain.FailExpired || reason == domain.FailRuleRemoved {
			// A delivery can expire, or lose its paused rule, before any
			// attempt (ADR-0022 §6).
			d = failedDelivery(reason, 0)
		}
		got, skip, err := domain.Rerun(context.Background(), d, e, domain.AgainstOriginal, domain.ReplayRule{}, replayed)
		if err != nil || skip != nil {
			t.Fatalf("%s: Rerun = %v, %v", reason, skip, err)
		}
		r := replayed
		want := d
		want.State, want.DueAt, want.Reason, want.Base, want.Replay = domain.DeliveryPending, replayAt, "", d.Attempts, &r
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("%s: Rerun (-want +got):\n%s", reason, diff)
		}
		if got.Run() != 0 {
			t.Errorf("%s: Run() = %d, want 0: a replay starts a new run", reason, got.Run())
		}
	}

	_, skip, err := domain.Rerun(context.Background(), failedDelivery(domain.FailMappingError, 0), e,
		domain.AgainstOriginal, domain.ReplayRule{}, replayed)
	if err != nil || skip == nil || skip.Code != domain.SkipNoInput {
		t.Errorf("Rerun of a mapping_error against original = %+v, %v, want no_input", skip, err)
	}
}

func TestRerunCurrent(t *testing.T) {
	t.Parallel()

	e := domain.EventRecord{
		ID: "evt_1", App: "shop", Event: "order.paid", RuleSet: 3,
		Payload: []byte(`{"customer":{"email":"a@b"},"total":2,"currency":"EUR"}`),
	}
	// Revision 9 maps again and calls another action.
	fixed := parseRule(t, "r.yaml", `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "books.add_invoice",
		"map": {"amount": "$.total * 100"}}`)
	r := replayed
	r.Against = domain.AgainstCurrent

	for _, reason := range []domain.FailReason{
		domain.FailMappingError, domain.FailNotRetryable, domain.FailAttemptsExhausted, domain.FailOutcomeUnknown, domain.FailExpired,
		domain.FailRuleRemoved,
	} {
		d := failedDelivery(reason, 2)
		if reason == domain.FailMappingError {
			d.Attempts = 0
		}
		got, skip, err := domain.Rerun(context.Background(), d, e, domain.AgainstCurrent,
			domain.ReplayRule{Revision: 9, Rule: &fixed}, r)
		if err != nil || skip != nil {
			t.Fatalf("%s: Rerun = %v, %v", reason, skip, err)
		}
		rr := r
		want := domain.Delivery{
			Event: "evt_1", Rule: "invoice-on-order", RuleSet: 9, Call: "call_1", App: "books",
			Params: []byte(`{"amount":200}`), State: domain.DeliveryPending, Attempts: d.Attempts, DueAt: replayAt,
			Changes: 4, Base: d.Attempts, Replay: &rr,
		}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("%s: Rerun (-want +got):\n%s", reason, diff)
		}
	}

	d := failedDelivery(domain.FailNotRetryable, 1)
	other := parseRule(t, "r.yaml", `{"rule": "invoice-on-order", "on": "shop.order.refunded", "call": "invoicer.create_invoice",
		"map": {"amount": "$.total"}}`)
	failing := parseRule(t, "r.yaml", `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"amount": "$.customer + 1"}}`)
	for _, tc := range []struct {
		name   string
		active domain.ReplayRule
		want   domain.ReplaySkipCode
	}{
		{"no active rule", domain.ReplayRule{Revision: 9}, domain.SkipRuleNotActive},
		{"listens for another event", domain.ReplayRule{Revision: 9, Rule: &other}, domain.SkipRuleNotMatching},
		{"the map fails", domain.ReplayRule{Revision: 9, Rule: &failing}, domain.SkipMapFailed},
	} {
		_, skip, err := domain.Rerun(context.Background(), d, e, domain.AgainstCurrent, tc.active, r)
		if err != nil || skip == nil || skip.Code != tc.want {
			t.Errorf("%s: Rerun = %+v, %v, want %s", tc.name, skip, err, tc.want)
			continue
		}
		if (skip.Code == domain.SkipMapFailed) != (len(skip.Problems) > 0) {
			t.Errorf("%s: problems %v: only map_failed has them", tc.name, skip.Problems)
		}
	}
}

// TestReplaySelectionTakes runs every row of ADR-0021 §4's table, per
// delivery: two deliveries of one row are taken apart.
func TestReplaySelectionTakes(t *testing.T) {
	t.Parallel()

	received := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	e := row("evt_01KC2D4F6H8J0K2M4N6P8Q0R2S", "shop", "order.paid",
		call("invoice-on-order", "invoicer", "call_aaaaaaaaaaaaaaaa", failed),
		call("budget-on-order", "budget", "call_bbbbbbbbbbbbbbbb", failed),
		call("crm-on-order", "crm", "call_cccccccccccccccc", delivered),
	)
	e.ReceivedAt = received
	took := func(s domain.ReplaySelection) []domain.CallID {
		var out []domain.CallID
		for _, d := range e.Deliveries {
			if s.Takes(e, d) {
				out = append(out, d.Call)
			}
		}
		return out
	}
	both := []domain.CallID{"call_aaaaaaaaaaaaaaaa", "call_bbbbbbbbbbbbbbbb"}
	rows := []struct {
		name string
		sel  domain.ReplaySelection
		want []domain.CallID
	}{
		{"empty: every failed delivery, never a delivered one", domain.ReplaySelection{}, both},
		{"the event's id", domain.ReplaySelection{IDs: []string{"evt_01KC2D4F6H8J0K2M4N6P8Q0R2S"}}, both},
		{"a call id", domain.ReplaySelection{IDs: []string{"call_bbbbbbbbbbbbbbbb"}}, both[1:]},
		{"a delivered call's id", domain.ReplaySelection{IDs: []string{"call_cccccccccccccccc"}}, nil},
		{"another id", domain.ReplaySelection{IDs: []string{"evt_01KC2D5A7B9C1D3E5F7G9H1J3K"}}, nil},
		{"the event's app", domain.ReplaySelection{App: "shop"}, both},
		{"a called app, per delivery", domain.ReplaySelection{App: "budget"}, both[1:]},
		{"a rule", domain.ReplaySelection{Rule: "invoice-on-order"}, both[:1]},
		{"q as text, any case", domain.ReplaySelection{Q: "Order.PA"}, both},
		{"q as text that misses", domain.ReplaySelection{Q: "refund"}, nil},
		{"q as a call id", domain.ReplaySelection{Q: "call_aaaaaaaaaaaaaaaa"}, both[:1]},
		{"q as the event id", domain.ReplaySelection{Q: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S"}, both},
		{"since, at the event", domain.ReplaySelection{Since: received}, both},
		{"since, after it", domain.ReplaySelection{Since: received.Add(time.Millisecond)}, nil},
		{"until, after the event", domain.ReplaySelection{Until: received.Add(time.Millisecond)}, both},
		{"until, at it", domain.ReplaySelection{Until: received}, nil},
		{"parts combine with AND", domain.ReplaySelection{App: "budget", Rule: "invoice-on-order"}, nil},
	}
	for _, r := range rows {
		if diff := cmp.Diff(r.want, took(r.sel)); diff != "" {
			t.Errorf("%s (-want +got):\n%s", r.name, diff)
		}
	}
}

func TestReplaySelectionRoundTrip(t *testing.T) {
	t.Parallel()

	for _, s := range []domain.ReplaySelection{
		{},
		{IDs: []string{"evt_01KC2D4F6H8J0K2M4N6P8Q0R2S"}, App: "budget", Rule: "r", Q: "inv", Since: replayAt, Until: replayAt.Add(time.Hour)},
	} {
		doc, err := domain.EncodeReplaySelection(s)
		if err != nil {
			t.Fatalf("EncodeReplaySelection: %v", err)
		}
		if err := validate.HubAPI("ReplaySelection", doc); err != nil {
			t.Errorf("%s breaks ReplaySelection: %v", doc, err)
		}
		got, err := domain.DecodeReplaySelection(doc)
		if err != nil {
			t.Fatalf("DecodeReplaySelection: %v", err)
		}
		if diff := cmp.Diff(s, got); diff != "" {
			t.Errorf("round trip of %s (-want +got):\n%s", doc, diff)
		}
	}
}

func TestParseReplayRequest(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseReplayRequest([]byte(`{"select":{"app":"budget","since":"2026-12-07T10:58:00.120Z"},"against":"current"}`))
	if err != nil {
		t.Fatalf("ParseReplayRequest: %v", err)
	}
	want := domain.ReplayRequest{Select: domain.ReplaySelection{App: "budget", Since: replayAt}, Against: domain.AgainstCurrent}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseReplayRequest (-want +got):\n%s", diff)
	}

	for _, doc := range []string{
		`{"select":{}}`,
		`{"select":{},"against":"latest"}`,
		`{"select":{"ids":["invoice-123"]},"against":"original"}`,
		`{"select":{"ids":[]},"against":"original"}`,
		`{"select":{"app":"budget","extra":1},"against":"original"}`,
	} {
		var invalid *domain.InvalidReplayError
		if _, err := domain.ParseReplayRequest([]byte(doc)); !errors.As(err, &invalid) || len(invalid.Problems) == 0 {
			t.Errorf("ParseReplayRequest(%s) = %v, want an *InvalidReplayError", doc, err)
		}
	}
	if _, err := domain.ParseReplayRequest([]byte(`{`)); !errors.Is(err, domain.ErrReplayNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("ParseReplayRequest of a broken body = %v, want ErrReplayNotJSON", err)
	}
}

// TestRunCountsFromBase checks ADR-0021 §2's table: after a replay, the
// budget, the backoff and the status count the run.
func TestRunCountsFromBase(t *testing.T) {
	t.Parallel()

	ended := replayAt
	policy := domain.RetryPolicy{Attempts: 3, Idempotent: true}
	unreachable := &domain.CallRecord{Outcome: domain.CallUnreachable}

	// Attempt 6 is the replay's first after 5 before it: it is retried, and
	// waits 30 s, not up to an hour.
	first := domain.Delivery{State: domain.DeliverySending, Attempts: 6, Base: 5}
	got := domain.NextState(first, unreachable, policy, ended, 0)
	if got.State != domain.DeliveryPending || !got.DueAt.Equal(ended.Add(30*time.Second)) {
		t.Errorf("NextState after the replay's first attempt = %s due %s, want pending due 30s later", got.State, got.DueAt)
	}
	// Attempt 8 is the replay's third: its budget is spent.
	third := domain.Delivery{State: domain.DeliverySending, Attempts: 8, Base: 5}
	if got := domain.NextState(third, unreachable, policy, ended, 0); got.Reason != domain.FailAttemptsExhausted {
		t.Errorf("NextState after the replay's last attempt = %s %s, want attempts_exhausted", got.State, got.Reason)
	}

	for _, tc := range []struct {
		d    domain.Delivery
		want domain.EventStatus
	}{
		{domain.Delivery{State: domain.DeliveryPending, Attempts: 5, Base: 5}, domain.EventPending},
		{domain.Delivery{State: domain.DeliveryPending, Attempts: 6, Base: 5}, domain.EventRetrying},
		{domain.Delivery{State: domain.DeliverySending, Attempts: 6, Base: 5}, domain.EventPending},
		{domain.Delivery{State: domain.DeliverySending, Attempts: 7, Base: 5}, domain.EventRetrying},
	} {
		if got := domain.StatusOf(true, []domain.Delivery{tc.d}); got != tc.want {
			t.Errorf("StatusOf(%s at %d, base %d) = %s, want %s", tc.d.State, tc.d.Attempts, tc.d.Base, got, tc.want)
		}
	}
}

func TestNewReplayAuditEntry(t *testing.T) {
	t.Parallel()

	r := domain.ReplayRecord{
		ID: "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S", At: auditAt, Actor: domain.AuditByOperator, Token: operator.Token,
		Against: domain.AgainstOriginal, Select: domain.ReplaySelection{App: "budget"}, Count: 3,
	}
	calls := []domain.ReplayItem{
		{App: "budget", Action: "add_row"},
		{App: "budget", Action: "add_row"},
		{App: "mailer", Action: "send_receipt"},
		{App: "crm", Action: "add", Skip: &domain.ReplaySkip{Code: domain.SkipNoInput}},
	}
	got, err := domain.NewReplayAuditEntry(auditID, operator, r, calls)
	checkEntry(t, "NewReplayAuditEntry", got, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"budget", "mailer"},
		Action: domain.AuditReplayStarted,
		Detail: `{"replay":"rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S","against":"original","select":{"app":"budget"},` +
			`"count":3,"skipped":1,"actions":{"budget.add_row":2,"mailer.send_receipt":1}}`,
	})
	if got.Action.Kind() != "replay" {
		t.Errorf("kind = %q, want replay", got.Action.Kind())
	}
}
