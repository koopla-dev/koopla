package domain_test

import (
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestAppOnline(t *testing.T) {
	t.Parallel()

	seen := time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)
	app := domain.App{ID: "invoicer", LastSeen: seen}

	tests := []struct {
		after time.Duration
		want  bool
	}{
		{0, true},
		{domain.PresenceTimeout - time.Millisecond, true},
		{domain.PresenceTimeout, false},
		{domain.PresenceTimeout + time.Millisecond, false},
	}
	for _, tt := range tests {
		if got := app.Online(seen.Add(tt.after)); got != tt.want {
			t.Errorf("Online(lastSeen + %s) = %t, want %t", tt.after, got, tt.want)
		}
	}
	if domain.PresenceTimeout != 90*time.Second {
		t.Errorf("PresenceTimeout = %s, want 90s (ADR-0005 §2)", domain.PresenceTimeout)
	}
}

func TestAppUnreachable(t *testing.T) {
	t.Parallel()

	seen := time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)
	tests := []struct {
		name        string
		unreachedAt time.Time
		want        bool
	}{
		{"never missed", time.Time{}, false},
		{"missed before the last contact", seen.Add(-time.Millisecond), false},
		{"missed at the last contact", seen, false},
		{"missed after the last contact", seen.Add(time.Millisecond), true},
	}
	for _, tt := range tests {
		app := domain.App{ID: "invoicer", LastSeen: seen, UnreachedAt: tt.unreachedAt}
		if got := app.Unreachable(); got != tt.want {
			t.Errorf("%s: Unreachable() = %t, want %t", tt.name, got, tt.want)
		}
	}
}
