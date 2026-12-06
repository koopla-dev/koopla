package domain_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestEventRanges(t *testing.T) {
	t.Parallel()

	tests := []struct {
		r       domain.EventRange
		bucket  time.Duration
		buckets int
	}{
		{domain.EventRange15m, 15 * time.Second, 60},
		{domain.EventRange1h, time.Minute, 60},
		{domain.EventRange24h, 24 * time.Minute, 60},
		{domain.EventRange7d, 3 * time.Hour, 56},
	}
	for _, tt := range tests {
		if got := tt.r.Bucket(); got != tt.bucket {
			t.Errorf("%s: Bucket = %s, want %s", tt.r, got, tt.bucket)
		}
		s := domain.ComputeEventStats(t0, tt.r, nil)
		if len(s.Buckets) != tt.buckets || s.Bucket != tt.bucket || s.Range != tt.r || !s.At.Equal(t0) {
			t.Errorf("%s: %d buckets of %s, want %d of %s", tt.r, len(s.Buckets), s.Bucket, tt.buckets, tt.bucket)
		}
		if s.DeliveredFirstTry != nil {
			t.Errorf("%s: deliveredFirstTry with no events = %v, want nil", tt.r, *s.DeliveredFirstTry)
		}
	}
}

// TestComputeEventStatsEdges checks where each bucket lands: the range is
// [at − span, at), so a bucket that starts at at − span is the first, and
// ones before it or from at on are left out.
func TestComputeEventStatsEdges(t *testing.T) {
	t.Parallel()

	for _, r := range []domain.EventRange{domain.EventRange15m, domain.EventRange1h, domain.EventRange24h, domain.EventRange7d} {
		since, b := domain.EventStatsSince(t0, r), r.Bucket()
		n := int(r.Span() / b)
		counts := []domain.EventBucketCount{
			{Start: since.Add(-b), Events: 100, Failed: 100},                            // before the range
			{Start: since, Events: 3, Delivered: 2, Failed: 1, Matched: 3, FirstTry: 2}, // the first bucket
			{Start: since.Add(time.Duration(n-1) * b), Events: 2, Delivered: 2, Matched: 2, FirstTry: 2},
			{Start: t0, Events: 50}, // the next read's
		}
		got := domain.ComputeEventStats(t0, r, counts)
		want := make([]domain.EventBucket, n)
		want[0] = domain.EventBucket{Events: 3, Delivered: 2, Failed: 1}
		want[n-1] = domain.EventBucket{Events: 2, Delivered: 2}
		if diff := cmp.Diff(want, got.Buckets); diff != "" {
			t.Errorf("%s buckets (-want +got):\n%s", r, diff)
		}
		if got.Events != 5 || got.Failed != 1 {
			t.Errorf("%s totals: %d events, %d failed, want 5 and 1", r, got.Events, got.Failed)
		}
		if got.DeliveredFirstTry == nil || *got.DeliveredFirstTry != 0.8 {
			t.Errorf("%s deliveredFirstTry = %v, want 0.8", r, got.DeliveredFirstTry)
		}
	}
}

func TestComputeEventStatsWithNoMatchedEvents(t *testing.T) {
	t.Parallel()

	since := domain.EventStatsSince(t0, domain.EventRange1h)
	got := domain.ComputeEventStats(t0, domain.EventRange1h, []domain.EventBucketCount{{Start: since, Events: 4}})
	if got.Events != 4 || got.DeliveredFirstTry != nil {
		t.Errorf("4 unmatched events: %d events, deliveredFirstTry %v, want 4 and nil", got.Events, got.DeliveredFirstTry)
	}
}

func TestParseEventStatsQuery(t *testing.T) {
	t.Parallel()

	for doc, want := range map[string]domain.EventRange{`{}`: domain.EventRange1h, `{"range":"7d"}`: domain.EventRange7d} {
		got, err := domain.ParseEventStatsQuery([]byte(doc))
		if err != nil || got != want {
			t.Errorf("ParseEventStatsQuery(%s) = %q, %v, want %q", doc, got, err, want)
		}
	}
	for _, doc := range []string{`{"range":"2h"}`, `{"range":["1h","7d"]}`, `{"from":"x"}`} {
		_, err := domain.ParseEventStatsQuery([]byte(doc))
		var invalid *domain.InvalidQueryError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseEventStatsQuery(%s) = %v, want an *InvalidQueryError", doc, err)
		}
	}
}
