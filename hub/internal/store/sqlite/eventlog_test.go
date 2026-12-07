package sqlite_test

import (
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec/validate"
)

// feedHub is a store with the apps shop, invoicer, mailer and budget, and
// one rule set: invoice-on-order and notify on shop.order.paid, and
// budget-row on invoicer.invoice.created. It adds events a millisecond
// apart, so their ids sort as they are added.
type feedHub struct {
	store *sqlite.Store
	n     int
	calls int
}

func newFeedHub(t *testing.T) *feedHub {
	t.Helper()
	h := &feedHub{store: open(t, filepath.Join(t.TempDir(), "hub.db"))}
	ctx := t.Context()
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for _, app := range []string{"shop", "invoicer", "mailer", "budget"} {
			m := record(t, app, "1.0.0", t0)
			if err := tx.AddManifest(ctx, m); err != nil {
				return err
			}
			if err := tx.PutApp(ctx, domain.App{ID: m.App, Current: m.Version, LastSeen: t0}); err != nil {
				return err
			}
		}
		return tx.AddRuleSet(ctx, domain.RuleSetRecord{Revision: 1, AppliedAt: t0, AppliedBy: "tok_operator", Rules: []domain.RuleRecord{
			{ID: "budget-row", Source: "rules/b.yaml", Digest: "sha256:0b", Document: []byte(`{"rule":"budget-row","on":"invoicer.invoice.created","call":"budget.add_row"}`)},
			{ID: "invoice-on-order", Source: "rules/i.yaml", Digest: "sha256:0i", Document: []byte(`{"rule":"invoice-on-order","on":"shop.order.paid","call":"invoicer.create_invoice","retry":{"attempts":3}}`)},
			{ID: "notify", Source: "rules/n.yaml", Digest: "sha256:0n", Document: []byte(`{"rule":"notify","on":"shop.order.paid","call":"mailer.send_receipt"}`)},
		}})
	})
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	// The replay statusCases' replayed deliveries name.
	addReplay(t, h.store, seededReplay)
	return h
}

// target is the app each rule calls.
var target = map[domain.RuleID]domain.AppID{"budget-row": "budget", "invoice-on-order": "invoicer", "notify": "mailer"}

// event adds an event of app, valid unless invalid, with a delivery for each
// of ds, whose Rule must be set. It fills in each delivery's event, call,
// app and params, and returns the event's id.
func (h *feedHub) event(t *testing.T, app domain.AppID, name string, invalid bool, ds ...domain.Delivery) domain.EventID {
	t.Helper()
	h.n++
	received := t0.Add(time.Duration(h.n) * time.Millisecond)
	e := domain.EventRecord{
		ID: domain.NewEventID(received, [domain.EventRandomBytes]byte{}), App: app, Event: name,
		Version: version(t, "1.0.0"), ReceivedAt: received, Payload: []byte(`{}`), RuleSet: 1,
	}
	if invalid {
		e.Problems, e.RuleSet = []validate.Problem{{Code: "type", At: "/payload", Message: "wrong"}}, 0
	}
	for i := range ds {
		h.calls++
		ds[i].Event, ds[i].RuleSet, ds[i].App = e.ID, 1, target[ds[i].Rule]
		ds[i].Call, ds[i].Params = domain.CallID(fmt.Sprintf("call_%016x", h.calls)), []byte(`{}`)
		if ds[i].State == domain.DeliveryPending {
			ds[i].DueAt = received
		}
	}
	if err := h.store.Update(t.Context(), func(tx core.Tx) error { return tx.AddEvent(t.Context(), e, ds) }); err != nil {
		t.Fatalf("AddEvent: %v", err)
	}
	return e.ID
}

func version(t *testing.T, s string) domain.Version {
	t.Helper()
	v, err := domain.ParseVersion(s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func del(rule domain.RuleID, state domain.DeliveryState, attempts int) domain.Delivery {
	d := domain.Delivery{Rule: rule, State: state, Attempts: attempts}
	if state == domain.DeliveryFailed {
		d.Reason = domain.FailNotRetryable
	}
	return d
}

// statusCases adds an event for every row of ADR-0015 §2's table and its
// precedence, and some from other apps.
func (h *feedHub) statusCases(t *testing.T) {
	t.Helper()
	const paid = "order.paid"
	h.event(t, "shop", paid, true)
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryFailed, 1))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPending, 1))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliverySending, 2))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPending, 0))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliverySending, 1))
	h.event(t, "shop", "order.refunded", false)
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPaused, 0))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPaused, 2), del("notify", domain.DeliveryPending, 1))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPaused, 1), del("notify", domain.DeliveryFailed, 1))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryDelivered, 1), del("notify", domain.DeliveryDelivered, 2))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPending, 2), del("notify", domain.DeliveryFailed, 1))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryPending, 0), del("notify", domain.DeliverySending, 3))
	h.event(t, "shop", paid, false, del("invoice-on-order", domain.DeliveryDelivered, 1), del("notify", domain.DeliverySending, 1))
	h.event(t, "invoicer", "invoice.created", false, del("budget-row", domain.DeliveryDelivered, 1))
	h.event(t, "invoicer", "invoice.created", false, del("budget-row", domain.DeliveryDelivered, 1))
	h.event(t, "budget", "row.added", false)
	// Replayed: the run is attempts − base (ADR-0024 §2).
	h.event(t, "shop", paid, false, rerun(del("invoice-on-order", domain.DeliveryPending, 3)))
	h.event(t, "shop", paid, false, rerun(del("invoice-on-order", domain.DeliveryPending, 4)))
	h.event(t, "shop", paid, false, rerun(del("invoice-on-order", domain.DeliverySending, 4)))
	h.event(t, "shop", paid, false, rerun(del("invoice-on-order", domain.DeliverySending, 5)))
	h.event(t, "shop", paid, false, rerun(del("invoice-on-order", domain.DeliveryDelivered, 4)))
}

// rerun is d as seededReplay left it after 3 attempts.
func rerun(d domain.Delivery) domain.Delivery {
	r := seededReplay.DeliveryReplay()
	d.Base, d.Replay = 3, &r
	return d
}

// all reads every event's row, newest first, as EventsByID returns it.
func (h *feedHub) all(t *testing.T) []domain.EventSummary {
	t.Helper()
	page := h.list(t, domain.EventQuery{Limit: domain.MaxEventLimit})
	if page.Next != "" || len(page.Events) != h.n {
		t.Fatalf("the whole list: %d events and next %q, want %d and none", len(page.Events), page.Next, h.n)
	}
	return page.Events
}

func (h *feedHub) list(t *testing.T, q domain.EventQuery) domain.EventPage {
	t.Helper()
	var page domain.EventPage
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		page, err = tx.ListEvents(t.Context(), q)
		return err
	})
	if err != nil {
		t.Fatalf("ListEvents(%+v): %v", q, err)
	}
	return page
}

func ids(rows []domain.EventSummary) []domain.EventID {
	out := make([]domain.EventID, len(rows))
	for i, r := range rows {
		out[i] = r.ID
	}
	return out
}

// TestEventStatusAgreesWithStatusOf runs every row of ADR-0015 §2 through
// the store's status expression, as a filter and as stats, and requires it
// to agree with domain.StatusOf.
func TestEventStatusAgreesWithStatusOf(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	h.statusCases(t)
	all := h.all(t)

	seen := map[domain.EventStatus]bool{}
	for _, s := range domain.EventStatuses() {
		var want []domain.EventID
		for _, r := range all {
			if r.Status() == s {
				want = append(want, r.ID)
				seen[s] = true
			}
		}
		got := h.list(t, domain.EventQuery{Filter: domain.EventFilter{Statuses: []domain.EventStatus{s}}, Limit: domain.MaxEventLimit})
		if diff := gocmp.Diff(want, ids(got.Events), cmpopts.EquateEmpty()); diff != "" {
			t.Errorf("status %s (-StatusOf +store):\n%s", s, diff)
		}
	}
	if len(seen) != len(domain.EventStatuses()) {
		t.Errorf("the cases cover only %v", seen)
	}

	var want domain.EventBucketCount
	for _, r := range all {
		want.Events++
		switch r.Status() {
		case domain.EventDelivered:
			want.Delivered++
		case domain.EventFailed:
			want.Failed++
		case domain.EventPaused, domain.EventRetrying, domain.EventPending, domain.EventUnmatched:
		}
		if r.Valid && len(r.Deliveries) > 0 {
			want.Matched++
			if !slices.ContainsFunc(r.Deliveries, func(d domain.DeliverySummary) bool {
				return d.State != domain.DeliveryDelivered || d.Attempts != 1
			}) {
				want.FirstTry++
			}
		}
	}
	want.Start = t0
	var counts []domain.EventBucketCount
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		counts, err = tx.EventCounts(t.Context(), t0, t0.Add(time.Hour), time.Hour)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if diff := gocmp.Diff([]domain.EventBucketCount{want}, counts); diff != "" {
		t.Errorf("EventCounts (-domain +store):\n%s", diff)
	}
}

// TestListEventsAgreesWithMatches runs every case of ADR-0015 §4's table
// through ListEvents and domain.EventFilter.Matches, and requires the same
// events, newest first.
func TestListEventsAgreesWithMatches(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	h.statusCases(t)
	all := h.all(t)
	evt := string(all[len(all)-2].ID) // the shop's failed one
	call := string(all[0+3].Deliveries[0].Call)

	statuses := func(s ...domain.EventStatus) []domain.EventStatus { return s }
	filters := []domain.EventFilter{
		{},
		{App: "shop"},
		{App: "invoicer"},
		{App: "mailer"},
		{App: "budget"},
		{App: "old-crm"},
		{Rule: "notify"},
		{Rule: "budget-row"},
		{Rule: "gone"},
		{On: domain.EventAddress{App: "shop", Event: "order.paid"}},
		{On: domain.EventAddress{App: "shop", Event: "order"}},
		{On: domain.EventAddress{App: "budget", Event: "row.added"}},
		{On: domain.EventAddress{App: "invoicer", Event: "order.paid"}},
		{On: domain.EventAddress{App: "shop", Event: "order.paid"}, Rule: "notify"},
		{On: domain.EventAddress{App: "shop", Event: "order.paid"}, Statuses: statuses(domain.EventFailed)},
		{Statuses: statuses(domain.EventFailed)},
		{Statuses: statuses(domain.EventRetrying)},
		{Statuses: statuses(domain.EventFailed, domain.EventRetrying)},
		{Statuses: statuses(domain.EventDelivered, domain.EventFailed)},
		{Statuses: statuses(domain.EventPending, domain.EventUnmatched)},
		{Q: "shop.order"},
		{Q: "Order.PA"},
		{Q: "p.o"},
		{Q: "invoice"},
		{Q: "nothing"},
		{Q: evt},
		{Q: call},
		{Q: strings.ToLower(evt)},
		{Q: "evt_01M95W1M3YKGZ538QGFD6HHSN9"},
		{Q: "call_ffffffffffffffff"},
		{App: "shop", Rule: "notify"},
		{App: "invoicer", Statuses: statuses(domain.EventFailed, domain.EventRetrying)},
		{Rule: "invoice-on-order", Statuses: statuses(domain.EventPending), Q: "paid"},
		{App: "mailer", Q: call},
		{Statuses: statuses(domain.EventFailed), Q: evt},
	}
	for _, f := range filters {
		var want []domain.EventID
		for _, r := range all {
			if f.Matches(r) {
				want = append(want, r.ID)
			}
		}
		got := h.list(t, domain.EventQuery{Filter: f, Limit: domain.MaxEventLimit})
		if diff := gocmp.Diff(want, ids(got.Events), cmpopts.EquateEmpty()); diff != "" {
			t.Errorf("filter %+v (-Matches +store):\n%s", f, diff)
		}
		if got.Next != "" {
			t.Errorf("filter %+v: next %q, want none", f, got.Next)
		}
	}
}

// TestListEventsPages pages through the list by before and gets every
// event once, newest first.
func TestListEventsPages(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	h.statusCases(t)
	all := h.all(t)

	var got []domain.EventID
	q := domain.EventQuery{Limit: 3}
	for range len(all) {
		page := h.list(t, q)
		got = append(got, ids(page.Events)...)
		if page.Next == "" {
			break
		}
		q.Before = page.Next
	}
	if diff := gocmp.Diff(ids(all), got); diff != "" {
		t.Errorf("paged (-all +pages):\n%s", diff)
	}

	// A page that ends exactly at the oldest event has no next.
	if last := h.list(t, domain.EventQuery{Limit: len(all)}); last.Next != "" {
		t.Errorf("a full page of every event: next %q, want none", last.Next)
	}

	// A filter pages the same way.
	f := domain.EventFilter{App: "shop"}
	got, q = nil, domain.EventQuery{Filter: f, Limit: 2}
	for range len(all) {
		page := h.list(t, q)
		got = append(got, ids(page.Events)...)
		if page.Next == "" {
			break
		}
		q.Before = page.Next
	}
	if diff := gocmp.Diff(ids(h.list(t, domain.EventQuery{Filter: f, Limit: 200}).Events), got); diff != "" {
		t.Errorf("paged by app (-all +pages):\n%s", diff)
	}
}

// TestListEventsStopsAtTheCandidateCap checks that a rare match costs
// several short reads: the first page looks at 5,000 events, finds none,
// and has a next; the second finds the match and is the end.
func TestListEventsStopsAtTheCandidateCap(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	rare := h.event(t, "budget", "row.added", false)
	ctx := t.Context()
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for range domain.EventCandidates {
			h.n++
			received := t0.Add(time.Duration(h.n) * time.Millisecond)
			e := domain.EventRecord{
				ID: domain.NewEventID(received, [domain.EventRandomBytes]byte{}), App: "shop", Event: "order.refunded",
				Version: version(t, "1.0.0"), ReceivedAt: received, Payload: []byte(`{}`), RuleSet: 1,
			}
			if err := tx.AddEvent(ctx, e, nil); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	q := domain.EventQuery{Filter: domain.EventFilter{Q: "budget"}, Limit: 50}
	first := h.list(t, q)
	if len(first.Events) != 0 || first.Next == "" {
		t.Fatalf("the first page: %d events, next %q, want none and a next", len(first.Events), first.Next)
	}
	q.Before = first.Next
	second := h.list(t, q)
	if diff := gocmp.Diff([]domain.EventID{rare}, ids(second.Events)); diff != "" || second.Next != "" {
		t.Errorf("the second page: next %q (-want +got):\n%s", second.Next, diff)
	}

	full := h.list(t, domain.EventQuery{Limit: 2})
	if len(full.Events) != 2 || full.Next != full.Events[1].ID {
		t.Errorf("a full page: next %q, want its last event", full.Next)
	}
}

// TestListEventsUsesIndexes checks that each candidate source of ADR-0015
// §4, and the stats, read through an index and never scan a table.
func TestListEventsUsesIndexes(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	h.statusCases(t)
	scan := regexp.MustCompile(`^SCAN (events|deliveries|calls|rules|[a-z])\b`)
	check := func(name string, plan []string) {
		t.Helper()
		for _, step := range plan {
			if scan.MatchString(step) && !strings.Contains(step, "INDEX") {
				t.Errorf("%s scans a table: %q in %q", name, step, plan)
			}
		}
	}
	for name, f := range map[string]domain.EventFilter{
		"id":       {Q: "evt_01M95W1M3YKGZ538QGFD6HHSN1"},
		"call id":  {Q: "call_0000000000000001"},
		"problems": {Statuses: []domain.EventStatus{domain.EventFailed, domain.EventRetrying}},
		"failed":   {Statuses: []domain.EventStatus{domain.EventFailed}},
		"retrying": {Statuses: []domain.EventStatus{domain.EventRetrying}},
		"paused":   {Statuses: []domain.EventStatus{domain.EventPaused, domain.EventFailed}},
		"rule":     {Rule: "notify", App: "shop"},
		"on":       {On: domain.EventAddress{App: "shop", Event: "order.paid"}, App: "shop"},
		"app":      {App: "invoicer", Q: "invoice"},
		"all":      {Statuses: []domain.EventStatus{domain.EventDelivered}},
	} {
		plan, err := sqlite.ListEventsPlanForTest(t.Context(), h.store, domain.EventQuery{Filter: f, Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		check(name, plan)
	}
	plan, err := sqlite.EventCountsPlanForTest(t.Context(), h.store)
	if err != nil {
		t.Fatal(err)
	}
	check("stats", plan)
}

// TestEveryMoveAddsAChange checks that a claim, an unclaim and a new state
// each add 1 to the delivery's changes, and a move that doesn't happen adds
// nothing (ADR-0015 §8). ExpireDeliveries is in TestExpireDeliveries.
func TestEveryMoveAddsAChange(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	ctx := t.Context()
	id := h.event(t, "shop", "order.paid", false, del("invoice-on-order", domain.DeliveryPending, 0))
	var call domain.CallID
	changes := func() int {
		t.Helper()
		var ds []domain.Delivery
		if err := h.store.View(ctx, func(tx core.ReadTx) error {
			var err error
			_, ds, err = tx.Event(ctx, id)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		call = ds[0].Call
		return ds[0].Changes
	}
	if got := changes(); got != 0 {
		t.Fatalf("a new delivery has %d changes, want 0", got)
	}
	steps := []struct {
		name  string
		move  func(tx core.Tx) (bool, error)
		moved bool
	}{
		{"claim", func(tx core.Tx) (bool, error) { return tx.ClaimDelivery(ctx, call, 1, nil) }, true},
		{"claim again", func(tx core.Tx) (bool, error) { return tx.ClaimDelivery(ctx, call, 1, nil) }, false},
		{"unclaim", func(tx core.Tx) (bool, error) { return tx.UnclaimDelivery(ctx, call, 1, t0) }, true},
		{"claim", func(tx core.Tx) (bool, error) { return tx.ClaimDelivery(ctx, call, 1, nil) }, true},
		{"set", func(tx core.Tx) (bool, error) {
			return tx.SetDelivery(ctx, call, 1, domain.Delivery{State: domain.DeliveryPending, Attempts: 1, DueAt: t0})
		}, true},
		{"set from the wrong attempt", func(tx core.Tx) (bool, error) {
			return tx.SetDelivery(ctx, call, 1, domain.Delivery{State: domain.DeliveryDelivered, Attempts: 1})
		}, false},
	}
	want := 0
	for _, s := range steps {
		var moved bool
		if err := h.store.Update(ctx, func(tx core.Tx) error {
			var err error
			moved, err = s.move(tx)
			return err
		}); err != nil {
			t.Fatalf("%s: %v", s.name, err)
		}
		if moved != s.moved {
			t.Fatalf("%s moved = %v, want %v", s.name, moved, s.moved)
		}
		if moved {
			want++
		}
		if got := changes(); got != want {
			t.Errorf("after %s: %d changes, want %d", s.name, got, want)
		}
	}
}

// TestEventsByID reads rows with their actions, attempts allowed and newest
// attempts, newest first, and leaves out ids it doesn't have.
func TestEventsByID(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	ctx := t.Context()
	older := h.event(t, "shop", "order.paid", false,
		del("invoice-on-order", domain.DeliveryPending, 1), del("notify", domain.DeliveryPending, 0))
	newer := h.event(t, "budget", "row.added", true)
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for _, r := range []domain.CallRecord{
			{
				ID: "call_0000000000000001", Attempt: 1, App: "invoicer", Action: "create_invoice", StartedAt: t0,
				Duration: 7 * time.Millisecond, Outcome: domain.CallUnreachable, Params: []byte(`{}`),
			},
			{
				ID: "call_0000000000000001", Attempt: 2, App: "invoicer", Action: "create_invoice", StartedAt: t0.Add(time.Minute),
				Outcome: domain.CallInputInvalid, Params: []byte(`{}`),
			},
		} {
			if err := tx.AddCallRecord(ctx, r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var rows []domain.EventSummary
	if err := h.store.View(ctx, func(tx core.ReadTx) error {
		var err error
		rows, err = tx.EventsByID(ctx, []domain.EventID{older, "evt_01M95W1M3YKGZ538QGFD6HHSN9", newer})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	received := func(n int) time.Time { return t0.Add(time.Duration(n) * time.Millisecond) }
	want := []domain.EventSummary{
		{ID: newer, App: "budget", Event: "row.added", ReceivedAt: received(2), Valid: false},
		{ID: older, App: "shop", Event: "order.paid", ReceivedAt: received(1), Valid: true, Deliveries: []domain.DeliverySummary{
			{
				Delivery: domain.Delivery{
					Event: older, Rule: "invoice-on-order", RuleSet: 1, Call: "call_0000000000000001", App: "invoicer",
					State: domain.DeliveryPending, Attempts: 1, DueAt: received(1),
				},
				Action: "create_invoice", MaxAttempts: 3,
				Last: &domain.AttemptSummary{Attempt: 2, Outcome: domain.CallInputInvalid, StartedAt: t0.Add(time.Minute)},
			},
			{
				Delivery: domain.Delivery{
					Event: older, Rule: "notify", RuleSet: 1, Call: "call_0000000000000002", App: "mailer",
					State: domain.DeliveryPending, DueAt: received(1),
				},
				Action: "send_receipt", MaxAttempts: domain.DefaultRetry.Attempts,
			},
		}},
	}
	if diff := gocmp.Diff(want, rows); diff != "" {
		t.Errorf("EventsByID (-want +got):\n%s", diff)
	}
}

func TestLatestEventAt(t *testing.T) {
	t.Parallel()
	h := newFeedHub(t)
	latest := func() (time.Time, bool) {
		var (
			at time.Time
			ok bool
		)
		if err := h.store.View(t.Context(), func(tx core.ReadTx) error {
			var err error
			at, ok, err = tx.LatestEventAt(t.Context())
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return at, ok
	}
	if _, ok := latest(); ok {
		t.Error("LatestEventAt with no events reports one")
	}
	h.event(t, "shop", "order.paid", false)
	h.event(t, "shop", "order.paid", false)
	if at, ok := latest(); !ok || !at.Equal(t0.Add(2*time.Millisecond)) {
		t.Errorf("LatestEventAt = %s, %v, want the second event's", at, ok)
	}
}
