package domain_test

import (
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// minute is the CallMinute of app that starts k minutes after
// TrafficSince(at).
func minute(at time.Time, app domain.AppID, k, attempts int) domain.CallMinute {
	return domain.CallMinute{App: app, Start: domain.TrafficSince(at).Add(time.Duration(k) * time.Minute), Attempts: attempts}
}

func zeros(n int) []int { return make([]int, n) }

func TestComputeTrafficWithNoCalls(t *testing.T) {
	t.Parallel()

	apps := []domain.App{{ID: "notes"}, {ID: "budget"}}
	got := domain.ComputeTraffic(t0, apps, nil, nil, nil, nil)
	quiet := func(id domain.AppID) domain.AppTraffic {
		return domain.AppTraffic{App: id, LastHour: domain.Series{Bucket: 5 * time.Minute, Counts: zeros(12)}}
	}
	want := domain.Traffic{
		At:  t0,
		Hub: domain.HubTraffic{LastHour: domain.Series{Bucket: time.Minute, Counts: zeros(60)}},
		// Ordered by id, whatever order the apps come in.
		Apps:  []domain.AppTraffic{quiet("budget"), quiet("notes")},
		Rules: []domain.RuleTraffic{},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ComputeTraffic with no calls (-want +got):\n%s", diff)
	}

	none := domain.ComputeTraffic(t0, nil, nil, nil, nil, nil)
	if none.Apps == nil || len(none.Apps) != 0 {
		t.Errorf("Apps with no apps = %#v, want an empty slice", none.Apps)
	}
}

// TestComputeTrafficWindows checks where each minute lands. Every window W
// covers [at − W, at): the minute that starts at at − 5 min is in the rate,
// the one before it is out, and minutes before the hour or from at on are
// in no window.
func TestComputeTrafficWindows(t *testing.T) {
	t.Parallel()

	at := t0
	activity := []domain.CallMinute{
		minute(at, "budget", -1, 100), // before the hour
		minute(at, "budget", 0, 1),    // the hour's first minute
		minute(at, "budget", 54, 7),   // one minute before the rate's window
		minute(at, "budget", 55, 3),   // starts exactly at at − 5 min
		minute(at, "budget", 59, 2),   // ends at at
		minute(at, "budget", 60, 50),  // starts at at: the next read's
		minute(at, "ghost", 59, 4),    // an app the hub doesn't know
	}
	got := domain.ComputeTraffic(at, []domain.App{{ID: "budget"}}, activity, nil, nil, nil)

	hub := zeros(60)
	hub[0], hub[54], hub[55], hub[59] = 1, 7, 3, 2+4
	app := zeros(12)
	app[0], app[10], app[11] = 1, 7, 3+2
	want := domain.Traffic{
		At: at,
		Hub: domain.HubTraffic{
			CallsPerMinute: float64(3+2+4) / 5,
			LastHour:       domain.Series{Bucket: time.Minute, Counts: hub},
		},
		Apps: []domain.AppTraffic{{
			App:            "budget",
			CallsPerMinute: float64(3+2) / 5,
			LastHour:       domain.Series{Bucket: 5 * time.Minute, Counts: app},
		}},
		Rules: []domain.RuleTraffic{},
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ComputeTraffic (-want +got):\n%s", diff)
	}
}

// TestComputeTrafficBucketsSumToTheHour checks that the app's 12 buckets and
// the hub's 60 add up to every attempt of the hour.
func TestComputeTrafficBucketsSumToTheHour(t *testing.T) {
	t.Parallel()

	var activity []domain.CallMinute
	total := 0
	for k := range 60 {
		n := (k*7)%11 + 1
		activity = append(activity, minute(t0, "budget", k, n))
		total += n
	}
	got := domain.ComputeTraffic(t0, []domain.App{{ID: "budget"}}, activity, nil, nil, nil)
	sum := func(counts []int) int {
		s := 0
		for _, c := range counts {
			s += c
		}
		return s
	}
	if s := sum(got.Hub.LastHour.Counts); s != total {
		t.Errorf("the hub's buckets sum to %d, want %d", s, total)
	}
	if s := sum(got.Apps[0].LastHour.Counts); s != total {
		t.Errorf("the app's buckets sum to %d, want %d", s, total)
	}
	last5 := sum(got.Hub.LastHour.Counts[55:])
	if want := float64(last5) / 5; got.Hub.CallsPerMinute != want || got.Apps[0].CallsPerMinute != want {
		t.Errorf("CallsPerMinute = %v (hub), %v (app), want the last 5 minutes / 5 = %v",
			got.Hub.CallsPerMinute, got.Apps[0].CallsPerMinute, want)
	}
}

func TestComputeTrafficFailingCalls(t *testing.T) {
	t.Parallel()

	at := t0
	failing := func(id domain.CallID, attempt int, outcome domain.CallOutcome, started time.Time) domain.CallSummary {
		return domain.CallSummary{ID: id, Attempt: attempt, App: "budget", Action: "add_row", StartedAt: started, Outcome: outcome}
	}
	edge := at.Add(-15 * time.Minute)
	calls := []domain.CallSummary{
		failing("call_edge", 1, domain.CallTimeout, edge),                                                          // exactly at at − 15 min: in
		failing("call_early", 1, domain.CallTimeout, edge.Add(-time.Millisecond)),                                  // a millisecond earlier: out
		failing("call_now", 1, domain.CallTimeout, at),                                                             // at at: the next read's
		failing("call_retried", 1, domain.CallUnreachable, at.Add(-10*time.Minute)),                                // retried…
		failing("call_retried", 2, domain.CallOutputInvalid, at.Add(-2*time.Minute)),                               // …and failed again: counts once
		failing("call_healed", 1, domain.CallUnreachable, at.Add(-3*time.Minute)),                                  // retried…
		failing("call_healed", 2, domain.CallOK, at.Add(-time.Minute)),                                             // …and succeeded: doesn't count
		{ID: "call_other", Attempt: 1, App: "notes", Outcome: domain.CallRefused, StartedAt: at.Add(-time.Second)}, // another app's
	}
	got := domain.ComputeTraffic(at, []domain.App{{ID: "budget"}, {ID: "notes"}}, nil, calls, nil, nil)

	if n := got.Apps[0].FailingCalls; n != 2 {
		t.Errorf("budget's FailingCalls = %d, want 2: call_edge and call_retried, once", n)
	}
	newest := calls[4]
	if diff := cmp.Diff(&newest, got.Apps[0].LastFailure, cmp.Comparer(versionEqual)); diff != "" {
		t.Errorf("budget's LastFailure is the newest failing attempt (-want +got):\n%s", diff)
	}
	if n := got.Apps[1].FailingCalls; n != 1 || got.Apps[1].LastFailure == nil || got.Apps[1].LastFailure.ID != "call_other" {
		t.Errorf("notes: FailingCalls = %d, LastFailure = %+v, want call_other", n, got.Apps[1].LastFailure)
	}

	healed := domain.ComputeTraffic(at, []domain.App{{ID: "budget"}}, nil, calls[5:7], nil, nil)
	if a := healed.Apps[0]; a.FailingCalls != 0 || a.LastFailure != nil {
		t.Errorf("a call whose latest attempt is ok: FailingCalls = %d, LastFailure = %+v, want 0 and nil", a.FailingCalls, a.LastFailure)
	}
}

func TestComputeTrafficLastCallAt(t *testing.T) {
	t.Parallel()

	last := t0.Add(-3 * 24 * time.Hour)
	got := domain.ComputeTraffic(t0, []domain.App{{ID: "budget"}, {ID: "notes"}}, nil, nil,
		map[domain.AppID]time.Time{"budget": last, "ghost": t0}, nil)
	if !got.Apps[0].LastCallAt.Equal(last) {
		t.Errorf("budget's LastCallAt = %s, want %s", got.Apps[0].LastCallAt, last)
	}
	if !got.Apps[1].LastCallAt.IsZero() {
		t.Errorf("notes' LastCallAt = %s, want zero: it has no calls", got.Apps[1].LastCallAt)
	}
	if len(got.Apps) != 2 {
		t.Errorf("Apps = %+v, want only the registered apps", got.Apps)
	}
}

// TestComputeTrafficRules checks each active rule's numbers (ADR-0012 §9):
// its calls per minute over the rate's window, counted from the minutes
// with its id, and its newest attempt.
func TestComputeTrafficRules(t *testing.T) {
	t.Parallel()

	at := t0
	ruled := func(app domain.AppID, rule domain.RuleID, k, attempts int) domain.CallMinute {
		m := minute(at, app, k, attempts)
		m.Rule = rule
		return m
	}
	activity := []domain.CallMinute{
		ruled("invoicer", "invoice-on-order", 54, 9), // before the rate's window
		ruled("invoicer", "invoice-on-order", 55, 3),
		ruled("invoicer", "invoice-on-order", 59, 2),
		ruled("invoicer", "invoice-on-order", 60, 40), // starts at at: the next read's
		ruled("budget", "invoice-to-budget", 58, 1),
		ruled("budget", "gone", 59, 6), // a rule no longer active
		minute(at, "invoicer", 59, 4),  // a call made for no rule
	}
	last := domain.CallSummary{
		ID: "call_1", Attempt: 2, App: "budget", Action: "add_row", Rule: "invoice-to-budget",
		StartedAt: at.Add(-time.Minute), Duration: 59 * time.Millisecond, Outcome: domain.CallOutputInvalid,
	}
	rules := []domain.RuleCall{
		{Rule: "quiet"},
		{Rule: "invoice-to-budget", Last: &last, Retrying: true},
		{Rule: "invoice-on-order"},
	}
	got := domain.ComputeTraffic(at, []domain.App{{ID: "budget"}, {ID: "invoicer"}}, activity, nil, nil, rules)

	want := []domain.RuleTraffic{
		{Rule: "invoice-on-order", CallsPerMinute: float64(3+2) / 5},
		{Rule: "invoice-to-budget", CallsPerMinute: float64(1) / 5, LastCall: &last, Retrying: true},
		{Rule: "quiet"},
	}
	if diff := cmp.Diff(want, got.Rules, cmp.Comparer(versionEqual)); diff != "" {
		t.Errorf("Rules: every active rule, ordered by id (-want +got):\n%s", diff)
	}
	if n := got.Apps[1].CallsPerMinute; n != float64(3+2+4)/5 {
		t.Errorf("invoicer's CallsPerMinute = %v, want its minutes of every rule and of none summed", n)
	}

	none := domain.ComputeTraffic(at, nil, nil, nil, nil, nil)
	if none.Rules == nil || len(none.Rules) != 0 {
		t.Errorf("Rules with no active rules = %#v, want an empty slice", none.Rules)
	}
}
