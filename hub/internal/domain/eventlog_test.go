package domain_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func pending(attempts int) domain.Delivery {
	return domain.Delivery{State: domain.DeliveryPending, Attempts: attempts}
}

func sending(attempts int) domain.Delivery {
	return domain.Delivery{State: domain.DeliverySending, Attempts: attempts}
}

var (
	delivered = domain.Delivery{State: domain.DeliveryDelivered, Attempts: 1}
	failed    = domain.Delivery{State: domain.DeliveryFailed, Attempts: 1, Reason: domain.FailNotRetryable}
)

// TestStatusOf runs every row of ADR-0015 §2's table, and the precedence
// between them.
func TestStatusOf(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		valid bool
		ds    []domain.Delivery
		want  domain.EventStatus
	}{
		{"broke its contract", false, nil, domain.EventFailed},
		{"a failed delivery", true, []domain.Delivery{failed}, domain.EventFailed},
		{"pending after an attempt", true, []domain.Delivery{pending(1)}, domain.EventRetrying},
		{"sending a second attempt", true, []domain.Delivery{sending(2)}, domain.EventRetrying},
		{"pending before the first attempt", true, []domain.Delivery{pending(0)}, domain.EventPending},
		{"sending the first attempt", true, []domain.Delivery{sending(1)}, domain.EventPending},
		{"no rule matched", true, nil, domain.EventUnmatched},
		{"every delivery delivered", true, []domain.Delivery{delivered, delivered}, domain.EventDelivered},
		{"failed beats retrying", true, []domain.Delivery{pending(2), failed}, domain.EventFailed},
		{"retrying beats pending", true, []domain.Delivery{pending(0), sending(3)}, domain.EventRetrying},
		{"pending beats delivered", true, []domain.Delivery{delivered, sending(1)}, domain.EventPending},
		{"a paused delivery", true, []domain.Delivery{{State: domain.DeliveryPaused, Attempts: 2}}, domain.EventPaused},
		{"failed beats paused", true, []domain.Delivery{{State: domain.DeliveryPaused}, failed}, domain.EventFailed},
		{"paused beats retrying", true, []domain.Delivery{pending(2), {State: domain.DeliveryPaused}}, domain.EventPaused},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := domain.StatusOf(tt.valid, tt.ds); got != tt.want {
				t.Errorf("StatusOf = %s, want %s", got, tt.want)
			}
			e := domain.EventSummary{Valid: tt.valid}
			for _, d := range tt.ds {
				e.Deliveries = append(e.Deliveries, domain.DeliverySummary{Delivery: d})
			}
			if got := e.Status(); got != tt.want {
				t.Errorf("EventSummary.Status = %s, want %s", got, tt.want)
			}
		})
	}
}

func TestEventSummaryChanges(t *testing.T) {
	t.Parallel()

	e := domain.EventSummary{Valid: true, Deliveries: []domain.DeliverySummary{
		{Delivery: domain.Delivery{Changes: 2}}, {Delivery: domain.Delivery{Changes: 3}},
	}}
	if got := e.Changes(); got != 5 {
		t.Errorf("Changes = %d, want 5", got)
	}
}

// row is shop.order.paid with one delivery per rule to app, each delivered.
func row(id string, app domain.AppID, event string, calls ...domain.DeliverySummary) domain.EventSummary {
	return domain.EventSummary{ID: domain.EventID(id), App: app, Event: event, Valid: true, Deliveries: calls}
}

func call(rule domain.RuleID, app domain.AppID, id domain.CallID, d domain.Delivery) domain.DeliverySummary {
	d.Rule, d.App, d.Call = rule, app, id
	return domain.DeliverySummary{Delivery: d}
}

// TestEventFilterMatches runs every row of ADR-0015 §4's table.
func TestEventFilterMatches(t *testing.T) {
	t.Parallel()

	const (
		evt  = "evt_01M95W1M3YKGZ538QGFD6HHSN1"
		long = "call_5f0c0000000000000000000000000001"
	)
	paid := row(evt, "shop", "order.paid",
		call("invoice-on-order", "invoicer", long, delivered),
		call("notify", "mailer", "call_0000000000000002", failed))
	unmatched := row("evt_01M95W1M3YKGZ538QGFD6HHSN2", "budget", "row.added")

	tests := []struct {
		name   string
		filter domain.EventFilter
		row    domain.EventSummary
		want   bool
	}{
		{"no filter", domain.EventFilter{}, paid, true},
		{"app: it came from the app", domain.EventFilter{App: "shop"}, paid, true},
		{"app: a delivery calls it", domain.EventFilter{App: "invoicer"}, paid, true},
		{"app: neither", domain.EventFilter{App: "budget"}, paid, false},
		{"rule: a delivery is for it", domain.EventFilter{Rule: "notify"}, paid, true},
		{"rule: none is", domain.EventFilter{Rule: "other"}, paid, false},
		{"rule: no deliveries", domain.EventFilter{Rule: "notify"}, unmatched, false},
		{"on: its app and event", domain.EventFilter{On: domain.EventAddress{App: "shop", Event: "order.paid"}}, paid, true},
		{"on: another event of the app", domain.EventFilter{On: domain.EventAddress{App: "shop", Event: "order.refunded"}}, paid, false},
		{"on: the event of another app", domain.EventFilter{On: domain.EventAddress{App: "invoicer", Event: "order.paid"}}, paid, false},
		{"on: not a prefix", domain.EventFilter{On: domain.EventAddress{App: "shop", Event: "order"}}, paid, false},
		{"status: one of those listed", domain.EventFilter{Statuses: []domain.EventStatus{domain.EventRetrying, domain.EventFailed}}, paid, true},
		{"status: not listed", domain.EventFilter{Statuses: []domain.EventStatus{domain.EventDelivered}}, paid, false},
		{"status: unmatched", domain.EventFilter{Statuses: []domain.EventStatus{domain.EventUnmatched}}, unmatched, true},
		{"q: part of app.event", domain.EventFilter{Q: "shop.order"}, paid, true},
		{"q: in lower case", domain.EventFilter{Q: "Order.PA"}, paid, true},
		{"q: across the dot", domain.EventFilter{Q: "p.o"}, paid, true},
		{"q: not part of it", domain.EventFilter{Q: "invoice"}, paid, false},
		{"q: the event's id", domain.EventFilter{Q: evt}, paid, true},
		{"q: a call id", domain.EventFilter{Q: long}, paid, true},
		{"q: a short call id", domain.EventFilter{Q: "call_0000000000000002"}, paid, true},
		{"q: another event's id", domain.EventFilter{Q: "evt_01M95W1M3YKGZ538QGFD6HHSN9"}, paid, false},
		{"q: an id in lower case is text", domain.EventFilter{Q: "evt_01m95w1m3ykgz538qgfd6hhsn1"}, paid, false},
		{"and: every part must match", domain.EventFilter{App: "shop", Rule: "other"}, paid, false},
		{"and: all match", domain.EventFilter{App: "mailer", Rule: "notify", Q: "paid", Statuses: []domain.EventStatus{domain.EventFailed}}, paid, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := tt.filter.Matches(tt.row); got != tt.want {
				t.Errorf("Matches = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestNewDeliveryDetail(t *testing.T) {
	t.Parallel()

	rule := domain.Rule{
		Call:  domain.ActionAddress{App: "invoicer", Action: "create_invoice"},
		Retry: domain.Retry{Attempts: 3},
	}
	d := domain.Delivery{Rule: "r", Call: "call_0000000000000001", State: domain.DeliveryPending, Attempts: 2, DueAt: t0}
	second := domain.CallRecord{ID: d.Call, Attempt: 2, Outcome: domain.CallTimeout, StartedAt: t0.Add(-time.Minute), Duration: 10 * time.Second}
	first := domain.CallRecord{ID: d.Call, Attempt: 1, Outcome: domain.CallUnreachable, StartedAt: t0.Add(-2 * time.Minute)}

	got := domain.NewDeliveryDetail(d, rule, []domain.CallRecord{second, first})
	want := domain.DeliveryDetail{
		DeliverySummary: domain.DeliverySummary{
			Delivery: d, Action: "create_invoice", MaxAttempts: 3,
			Last: &domain.AttemptSummary{Attempt: 2, Outcome: domain.CallTimeout, StartedAt: second.StartedAt, Duration: 10 * time.Second},
		},
		Calls: []domain.CallRecord{first, second},
	}
	if diff := cmp.Diff(want, got, cmp.Comparer(versionEqual)); diff != "" {
		t.Errorf("NewDeliveryDetail (-want +got):\n%s", diff)
	}

	none := domain.NewDeliveryDetail(d, rule, nil)
	if none.Last != nil || len(none.Calls) != 0 {
		t.Errorf("with no records: Last %v, Calls %v, want neither", none.Last, none.Calls)
	}
}

func TestEventDetailSummary(t *testing.T) {
	t.Parallel()

	rec := domain.EventRecord{ID: "evt_01M95W1M3YKGZ538QGFD6HHSN1", App: "shop", Event: "order.paid", ReceivedAt: t0}
	del := domain.DeliveryDetail{DeliverySummary: domain.DeliverySummary{Delivery: delivered, Action: "a", MaxAttempts: 5}}
	got := domain.EventDetail{Record: rec, Deliveries: []domain.DeliveryDetail{del}}.Summary()
	want := domain.EventSummary{
		ID: rec.ID, App: "shop", Event: "order.paid", ReceivedAt: t0, Valid: true,
		Deliveries: []domain.DeliverySummary{del.DeliverySummary},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Summary (-want +got):\n%s", diff)
	}
	rec.Problems = []validate.Problem{{Code: "type", At: "/payload", Message: "wrong"}}
	if (domain.EventDetail{Record: rec}).Summary().Valid {
		t.Error("an event with problems is valid")
	}
}

func TestParseEventQuery(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseEventQuery([]byte(`{"app":"shop","rule":"r","on":"shop.order.paid","status":"failed,retrying,failed","q":"Order","before":"evt_01M95W1M3YKGZ538QGFD6HHSN1","limit":10}`))
	if err != nil {
		t.Fatal(err)
	}
	want := domain.EventQuery{
		Filter: domain.EventFilter{App: "shop", Rule: "r", On: domain.EventAddress{App: "shop", Event: "order.paid"}, Statuses: []domain.EventStatus{domain.EventFailed, domain.EventRetrying}, Q: "Order"},
		Before: "evt_01M95W1M3YKGZ538QGFD6HHSN1",
		Limit:  10,
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseEventQuery (-want +got):\n%s", diff)
	}

	empty, err := domain.ParseEventQuery([]byte(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff(domain.EventQuery{Limit: domain.DefaultEventLimit}, empty); diff != "" {
		t.Errorf("ParseEventQuery({}) (-want +got):\n%s", diff)
	}

	for _, doc := range []string{
		`{"limit":0}`, `{"limit":201}`, `{"limit":"ten"}`, `{"status":"lost"}`, `{"status":""}`,
		`{"q":""}`, `{"app":["a","b"]}`, `{"on":"shop"}`, `{"on":"Shop.order.paid"}`, `{"before":"evt_1"}`, `{"page":2}`,
	} {
		_, err := domain.ParseEventQuery([]byte(doc))
		var invalid *domain.InvalidQueryError
		if !errors.As(err, &invalid) || len(invalid.Problems) == 0 {
			t.Errorf("ParseEventQuery(%s) = %v, want an *InvalidQueryError with problems", doc, err)
		}
	}
}
