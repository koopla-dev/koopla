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

func TestWebSocketAppOnline(t *testing.T) {
	t.Parallel()

	seen := time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC)
	tests := []struct {
		name      string
		connected time.Time
		now       time.Time
		want      bool
	}{
		{"connected and seen now", seen.Add(-time.Minute), seen, true},
		{"connected, seen 89 s ago", seen.Add(-time.Minute), seen.Add(domain.PresenceTimeout - time.Second), true},
		{"connected, but seen 90 s ago", seen.Add(-time.Minute), seen.Add(domain.PresenceTimeout), false},
		{"not connected, seen now", time.Time{}, seen, false},
	}
	for _, tt := range tests {
		app := domain.App{ID: "notifier", Kind: domain.TransportWebSocket, LastSeen: seen, ConnectedAt: tt.connected}
		if got := app.Online(tt.now); got != tt.want {
			t.Errorf("%s: Online = %t, want %t", tt.name, got, tt.want)
		}
	}
	// Other kinds ignore ConnectedAt.
	for _, kind := range []domain.TransportKind{domain.TransportHTTP, domain.TransportMCP} {
		app := domain.App{ID: "invoicer", Kind: kind, LastSeen: seen}
		if !app.Online(seen) {
			t.Errorf("a %s app seen now with no session: Online = false, want true", kind)
		}
	}
}

func TestAppDisconnected(t *testing.T) {
	t.Parallel()

	at := time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC)
	tests := []struct {
		kind      domain.TransportKind
		connected time.Time
		want      bool
	}{
		{domain.TransportWebSocket, time.Time{}, true},
		{domain.TransportWebSocket, at, false},
		{domain.TransportHTTP, time.Time{}, false},
		{domain.TransportMCP, time.Time{}, false},
		{"", time.Time{}, false},
	}
	for _, tt := range tests {
		app := domain.App{ID: "notifier", Kind: tt.kind, ConnectedAt: tt.connected}
		if got := app.Disconnected(); got != tt.want {
			t.Errorf("a %q app connected at %v: Disconnected = %t, want %t", tt.kind, tt.connected, got, tt.want)
		}
	}
}
