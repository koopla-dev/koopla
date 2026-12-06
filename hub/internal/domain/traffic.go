package domain

import (
	"cmp"
	"slices"
	"strings"
	"time"
)

// The windows of the traffic read model (ADR-0012 §1). Each one ends at the
// time the traffic is computed, at, and covers the attempts that started in
// [at − window, at): an attempt that started exactly at at − window is in,
// one a millisecond earlier is out, and one that started at at or later is
// left for the next read. Each window is a whole number of the minutes a
// store counts in, so every window is a sum of those minutes.
const (
	// TrafficHistory is the last hour that the series cover.
	TrafficHistory = time.Hour
	// TrafficRateWindow is what callsPerMinute averages over.
	TrafficRateWindow = 5 * time.Minute
	// TrafficFailingWindow is how long a failed call counts as failing.
	TrafficFailingWindow = 15 * time.Minute
	// HubTrafficBucket is the bucket of the hub's series: 60 of them.
	HubTrafficBucket = time.Minute
	// AppTrafficBucket is the bucket of each app's series: 12 of them.
	AppTrafficBucket = 5 * time.Minute
)

// TrafficSince is the start of the hour before at: where a store's
// CallActivity starts for ComputeTraffic.
func TrafficSince(at time.Time) time.Time { return at.Add(-TrafficHistory) }

// FailingSince is the start of the failing window before at: where a store's
// FailingCalls starts for ComputeTraffic.
func FailingSince(at time.Time) time.Time { return at.Add(-TrafficFailingWindow) }

// CallMinute counts the attempts to one app for one rule that started in one
// minute, [Start, Start + 1 min).
type CallMinute struct {
	App AppID
	// Rule is the rule the attempts were made for, or "" for calls made for
	// no rule.
	Rule     RuleID
	Start    time.Time
	Attempts int
}

// RuleCall is a rule of the active set and its newest attempt, as a store
// reads them for ComputeTraffic.
type RuleCall struct {
	Rule RuleID
	// Last is the rule's newest attempt in the log, or nil when it has none.
	Last *CallSummary
	// Retrying reports that Last's delivery waits for another attempt, or
	// has one in flight (ADR-0013 §2).
	Retrying bool
}

// CallSummary is a CallRecord without its bodies: Params, Response,
// Problems and Detail, each of which can be 1 MiB.
type CallSummary struct {
	ID         CallID
	Attempt    int
	App        AppID
	Action     string
	Version    Version
	Rule       string
	Event      string
	StartedAt  time.Time
	Duration   time.Duration
	Outcome    CallOutcome
	Reason     RefusalReason
	HTTPStatus int
	ErrorCode  int
}

// Series counts attempts per bucket over TrafficHistory, oldest first. The
// last bucket ends at the Traffic's At.
type Series struct {
	Bucket time.Duration
	Counts []int
}

// HubTraffic is every attempt in the call log, including those to apps the
// hub doesn't know.
type HubTraffic struct {
	// CallsPerMinute is the attempts of TrafficRateWindow divided by its
	// minutes, not rounded.
	CallsPerMinute float64
	// LastHour has HubTrafficBucket buckets.
	LastHour Series
}

// AppTraffic is one registered app's calls.
type AppTraffic struct {
	App AppID
	// CallsPerMinute is as in HubTraffic.
	CallsPerMinute float64
	// LastHour has AppTrafficBucket buckets.
	LastHour Series
	// FailingCalls counts the calls whose latest attempt started in
	// TrafficFailingWindow and did not end ok. A call counts once.
	FailingCalls int
	// LastFailure is the newest of those attempts, or nil when
	// FailingCalls is 0.
	LastFailure *CallSummary
	// LastCallAt is when the app's newest attempt in the log started, or
	// the zero time when the log has none.
	LastCallAt time.Time
}

// RuleTraffic is the calls one active rule made (ADR-0012 §9).
type RuleTraffic struct {
	Rule RuleID
	// CallsPerMinute is as in HubTraffic, over the rule's attempts only.
	CallsPerMinute float64
	// LastCall is the rule's newest attempt, or nil when the log has none.
	LastCall *CallSummary
	// Retrying is as in RuleCall.
	Retrying bool
}

// Traffic is the calls of every app, of every active rule and of the whole
// hub, computed from the call log at At (ADR-0012 §1).
type Traffic struct {
	At  time.Time
	Hub HubTraffic
	// Apps holds every registered app, ordered by id.
	Apps []AppTraffic
	// Rules holds every rule of the active set, ordered by id.
	Rules []RuleTraffic
}

// ComputeTraffic builds the traffic at at from what a store read:
//
//   - activity is CallActivity from TrafficSince(at). Minutes outside the
//     hour before at are ignored.
//   - failing holds the latest attempt of each call that is failing, as
//     FailingCalls from FailingSince(at) returns them. Of several attempts
//     of one call, only the latest counts, and only when it is not ok and
//     started in the failing window.
//   - lastCalls is LastCallTimes. Apps that aren't in apps are ignored.
//   - rules is ActiveRuleCalls: every rule of the active set. Minutes of
//     rules that aren't in it count for their app and the hub only.
//
// Every app in apps and every rule in rules is in the result, ordered by id,
// with zeros when it has no calls.
func ComputeTraffic(at time.Time, apps []App, activity []CallMinute, failing []CallSummary, lastCalls map[AppID]time.Time, rules []RuleCall) Traffic {
	const minutes = int(TrafficHistory / time.Minute)
	since := TrafficSince(at)

	hub := make([]int, minutes)
	perApp := map[AppID][]int{}
	perRule := map[RuleID][]int{}
	add := func(perMinute []int, k, n int) []int {
		if perMinute == nil {
			perMinute = make([]int, minutes)
		}
		perMinute[k] += n
		return perMinute
	}
	for _, m := range activity {
		d := m.Start.Sub(since)
		if d < 0 || d >= TrafficHistory {
			continue
		}
		k := int(d / time.Minute)
		hub[k] += m.Attempts
		perApp[m.App] = add(perApp[m.App], k, m.Attempts)
		if m.Rule != "" {
			perRule[m.Rule] = add(perRule[m.Rule], k, m.Attempts)
		}
	}

	ids := make([]AppID, len(apps))
	for i, a := range apps {
		ids[i] = a.ID
	}
	slices.Sort(ids)
	failures := failingByApp(at, failing)

	out := Traffic{
		At:    at,
		Hub:   HubTraffic{CallsPerMinute: callsPerMinute(hub), LastHour: series(hub, HubTrafficBucket)},
		Apps:  make([]AppTraffic, 0, len(ids)),
		Rules: make([]RuleTraffic, 0, len(rules)),
	}
	for _, id := range ids {
		counts := perApp[id]
		if counts == nil {
			counts = make([]int, minutes)
		}
		app := AppTraffic{
			App:            id,
			CallsPerMinute: callsPerMinute(counts),
			LastHour:       series(counts, AppTrafficBucket),
			FailingCalls:   len(failures[id]),
			LastCallAt:     lastCalls[id],
		}
		if f := failures[id]; len(f) > 0 {
			newest := slices.MaxFunc(f, newer)
			app.LastFailure = &newest
		}
		out.Apps = append(out.Apps, app)
	}
	for _, r := range slices.SortedFunc(slices.Values(rules), func(a, b RuleCall) int { return strings.Compare(string(a.Rule), string(b.Rule)) }) {
		rate := 0.0
		if counts := perRule[r.Rule]; counts != nil {
			rate = callsPerMinute(counts)
		}
		out.Rules = append(out.Rules, RuleTraffic{Rule: r.Rule, CallsPerMinute: rate, LastCall: r.Last, Retrying: r.Retrying})
	}
	return out
}

// failingByApp keeps the latest attempt of each call, and returns those that
// started in the failing window before at and did not end ok, by app.
func failingByApp(at time.Time, attempts []CallSummary) map[AppID][]CallSummary {
	latest := map[CallID]CallSummary{}
	for _, a := range attempts {
		if l, ok := latest[a.ID]; !ok || a.Attempt > l.Attempt {
			latest[a.ID] = a
		}
	}
	from := FailingSince(at)
	out := map[AppID][]CallSummary{}
	for _, a := range latest {
		if a.Outcome != CallOK && !a.StartedAt.Before(from) && a.StartedAt.Before(at) {
			out[a.App] = append(out[a.App], a)
		}
	}
	return out
}

// newer orders attempts by when they started, then by call id and attempt,
// so the newest is always the same one.
func newer(a, b CallSummary) int {
	return cmp.Or(
		a.StartedAt.Compare(b.StartedAt),
		strings.Compare(string(a.ID), string(b.ID)),
		cmp.Compare(a.Attempt, b.Attempt),
	)
}

// callsPerMinute averages the last TrafficRateWindow of per-minute counts.
func callsPerMinute(perMinute []int) float64 {
	const window = int(TrafficRateWindow / time.Minute)
	total := 0
	for _, n := range perMinute[len(perMinute)-window:] {
		total += n
	}
	return float64(total) / float64(window)
}

// series sums per-minute counts into buckets of bucket.
func series(perMinute []int, bucket time.Duration) Series {
	size := int(bucket / time.Minute)
	counts := make([]int, len(perMinute)/size)
	for k, n := range perMinute {
		counts[k/size] += n
	}
	return Series{Bucket: bucket, Counts: counts}
}
