package domain

import (
	"encoding/json"
	"fmt"
	"time"
)

// EventRange is how far back the Events page's header and chart reach
// (ADR-0015 §6). The list is closed.
type EventRange string

// The ranges of the stats.
const (
	EventRange15m EventRange = "15m"
	EventRange1h  EventRange = "1h"
	EventRange24h EventRange = "24h"
	EventRange7d  EventRange = "7d"
)

// DefaultEventRange is the range when the query doesn't say.
const DefaultEventRange = EventRange1h

// Bucket is how long each bucket of the range's chart is.
func (r EventRange) Bucket() time.Duration {
	switch r {
	case EventRange15m:
		return 15 * time.Second
	case EventRange24h:
		return 24 * time.Minute
	case EventRange7d:
		return 3 * time.Hour
	case EventRange1h:
		return time.Minute
	}
	return time.Minute
}

// Span is how long the range is: a whole number of buckets.
func (r EventRange) Span() time.Duration {
	switch r {
	case EventRange15m:
		return 15 * time.Minute
	case EventRange24h:
		return 24 * time.Hour
	case EventRange7d:
		return 7 * 24 * time.Hour
	case EventRange1h:
		return time.Hour
	}
	return time.Hour
}

// EventStatsSince is the start of the range before at: where a store's
// EventCounts starts for ComputeEventStats. The range covers
// [since, at).
func EventStatsSince(at time.Time, r EventRange) time.Time { return at.Add(-r.Span()) }

// ParseEventStatsQuery checks a stats query, as a JSON object with one
// member per parameter, against EventStatsQuery in hub-api.schema.json. It
// returns an *InvalidQueryError for a query that breaks it.
func ParseEventStatsQuery(doc []byte) (EventRange, error) {
	if err := checkQuery("EventStatsQuery", doc); err != nil {
		return "", err
	}
	var d struct {
		Range EventRange `json:"range"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return "", fmt.Errorf("decode the query: %w", err)
	}
	if d.Range == "" {
		return DefaultEventRange, nil
	}
	return d.Range, nil
}

// EventBucketCount counts the events received in one bucket,
// [Start, Start + bucket), by what they are now. A store reports only
// buckets with events.
type EventBucketCount struct {
	Start     time.Time
	Events    int
	Delivered int
	Failed    int
	// Matched counts the valid events that matched a rule, and FirstTry
	// those of them whose every delivery was delivered on its first
	// attempt.
	Matched  int
	FirstTry int
}

// EventBucket is one bar of the chart.
type EventBucket struct {
	Events    int
	Delivered int
	Failed    int
}

// EventStats is the Events page's header and chart, computed at At
// (ADR-0015 §6).
type EventStats struct {
	At     time.Time
	Range  EventRange
	Bucket time.Duration
	// Buckets cover the range oldest first; the last one ends at At.
	Buckets []EventBucket
	Events  int
	Failed  int
	// DeliveredFirstTry is the share of the range's events that matched a
	// rule and whose every delivery was delivered on its first attempt. It
	// is nil when no event in the range matched a rule.
	DeliveredFirstTry *float64
}

// ComputeEventStats builds the stats of range r at at from a store's
// EventCounts from EventStatsSince(at, r) in buckets of r.Bucket(). Counts
// outside the range are ignored, and empty buckets are filled with zeros.
func ComputeEventStats(at time.Time, r EventRange, counts []EventBucketCount) EventStats {
	bucket, since := r.Bucket(), EventStatsSince(at, r)
	out := EventStats{
		At: at, Range: r, Bucket: bucket,
		Buckets: make([]EventBucket, int(r.Span()/bucket)),
	}
	matched, firstTry := 0, 0
	for _, c := range counts {
		d := c.Start.Sub(since)
		if d < 0 || d >= r.Span() {
			continue
		}
		b := &out.Buckets[int(d/bucket)]
		b.Events += c.Events
		b.Delivered += c.Delivered
		b.Failed += c.Failed
		out.Events += c.Events
		out.Failed += c.Failed
		matched += c.Matched
		firstTry += c.FirstTry
	}
	if matched > 0 {
		share := float64(firstTry) / float64(matched)
		out.DeliveredFirstTry = &share
	}
	return out
}
