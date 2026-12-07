package core_test

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// watching runs an MCPWatch on h, logging to h.log, with rounds on the
// returned channel. It stops at the end of the test.
func watching(t *testing.T, h *mcpHub) (*core.MCPWatch, chan<- time.Time) {
	t.Helper()
	w := core.NewMCPWatch(h.mcp, slog.New(slog.NewTextHandler(h.log, nil)))
	tick := make(chan time.Time)
	ctx, cancel := context.WithCancel(context.WithoutCancel(t.Context()))
	var running sync.WaitGroup
	running.Go(func() { core.RunMCPWatch(ctx, w, tick) })
	t.Cleanup(func() {
		cancel()
		running.Wait()
	})
	return w, tick
}

// TestMCPWatchSyncsWhatItWatches: each round syncs every mcp app that may
// receive calls and every configured app the hub doesn't have yet, and
// nothing else (ADR-0025 §4).
func TestMCPWatchSyncsWhatItWatches(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer-local")
	h.servers.serve("mailer-local", tools(t, sendEmailTool))
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.pairMCP(t, mailerURL)
	h.servers.serve("revoked", tools(t, sendReceiptTool))
	revoked, err := h.mcp.Pair(t.Context(), h.code(t), domain.MCPPairing{App: "revoked", URL: "https://revoked.example/mcp"})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.access.RevokeToken(t.Context(), h.operator, revoked.Token.ID); err != nil {
		t.Fatal(err)
	}
	listed := len(h.servers.lists())

	_, tick := watching(t, h)
	eventually(t, "the first round", func() bool { return len(h.servers.lists()) >= listed+2 })
	eventually(t, "mailer-local's first version", func() bool {
		_, err := h.registry.App(t.Context(), h.operator, "mailer-local")
		return err == nil
	})
	tick <- h.clock.Now()
	eventually(t, "the second round", func() bool { return len(h.servers.lists()) >= listed+4 })

	got := h.servers.lists()[listed:]
	want := []string{"mailer " + mailerURL, "mailer-local ", "mailer " + mailerURL, "mailer-local "}
	if diff := cmp.Diff(want, sortPairs(got)); diff != "" {
		t.Errorf("lists (-want +got):\n%s", diff)
	}
}

// sortPairs sorts each round's two lists, which run at once.
func sortPairs(lists []string) []string {
	out := append([]string(nil), lists...)
	for i := 0; i+1 < len(out); i += 2 {
		if out[i] > out[i+1] {
			out[i], out[i+1] = out[i+1], out[i]
		}
	}
	return out
}

// TestMCPWatchOneSyncPerApp: triggers during an app's sync run one more
// after it, not one each (ADR-0025 §4).
func TestMCPWatchOneSyncPerApp(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	release := h.servers.hold()
	w, _ := watching(t, h)
	eventually(t, "the first sync", func() bool { n, _ := h.servers.mostInFlight(); return n == 1 })

	for range 5 {
		w.Trigger("mailer")
	}
	time.Sleep(20 * time.Millisecond)
	if n, most := h.servers.mostInFlight(); n != 1 || most != 1 {
		t.Errorf("%d syncs of mailer ran at once, want 1", most)
	}
	release()

	eventually(t, "the sync after the triggers", func() bool { return len(h.servers.lists()) == 2 })
	time.Sleep(20 * time.Millisecond)
	if n := len(h.servers.lists()); n != 2 {
		t.Errorf("mailer was listed %d times, want 2: the round's and one for the 5 triggers", n)
	}
}

// TestMCPWatchRunsFourAtATime: syncs of different apps share 4 slots.
func TestMCPWatchRunsFourAtATime(t *testing.T) {
	t.Parallel()
	apps := []domain.AppID{"a", "b", "c", "d", "e", "f"}
	h := newMCPHub(t, apps...)
	for _, app := range apps {
		h.servers.serve(app, tools(t, sendReceiptTool))
	}
	release := h.servers.hold()

	watching(t, h)
	eventually(t, "four syncs", func() bool { n, _ := h.servers.mostInFlight(); return n == 4 })
	time.Sleep(20 * time.Millisecond)
	if _, most := h.servers.mostInFlight(); most != 4 {
		t.Errorf("%d syncs ran at once, want 4", most)
	}
	release()
	eventually(t, "every app's sync", func() bool { return len(h.servers.lists()) == len(apps) })
}

// TestMCPWatchLogsAFailureOnce: a server that stays unreachable is logged
// once, and again only after it was synced (ADR-0025 §4).
func TestMCPWatchLogsAFailureOnce(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPTimeout})
	_, tick := watching(t, h)

	for round := 2; round <= 3; round++ {
		tick <- h.clock.Now()
		eventually(t, "the round's list", func() bool { return len(h.servers.lists()) == round })
	}
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	tick <- h.clock.Now()
	eventually(t, "the sync", func() bool { return strings.Contains(h.log.String(), "synced again") })
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPTimeout})
	tick <- h.clock.Now()
	eventually(t, "the next failure", func() bool { return strings.Count(h.log.String(), "could not sync") == 2 })

	log := h.log.String()
	if n := strings.Count(log, "could not sync"); n != 2 || !strings.Contains(log, "app=mailer") {
		t.Errorf("the log has %d failures, want 2, each naming mailer:\n%s", n, log)
	}
}

// TestMCPWatchTriggerBeforeRun: a trigger that comes before Run, as from a
// stdio server that connects while the hub starts, waits for Run, and joins
// its first round's sync of the app.
func TestMCPWatchTriggerBeforeRun(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	w := core.NewMCPWatch(h.mcp, slog.New(slog.NewTextHandler(h.log, nil)))
	w.Trigger("mailer")
	if n := len(h.servers.lists()); n != 0 {
		t.Fatalf("a trigger before Run listed %d times", n)
	}

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		core.RunMCPWatch(ctx, w, nil)
	}()
	eventually(t, "the sync", func() bool {
		_, err := h.registry.App(t.Context(), h.operator, "mailer")
		return err == nil
	})
	cancel()
	<-done
	if n := len(h.servers.lists()); n != 1 {
		t.Errorf("mailer was listed %d times, want once for the trigger and the round", n)
	}
}

// TestMCPWatchQuietWhileAServerStarts: a stdio server that isn't running
// yet is the adapter's to log, so the watch logs nothing, then or once it
// syncs.
func TestMCPWatchQuietWhileAServerStarts(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPNotRunning})
	w, _ := watching(t, h)
	eventually(t, "the first round's list", func() bool { return len(h.servers.lists()) == 1 })

	h.servers.serve("mailer", tools(t, sendReceiptTool))
	w.Trigger("mailer")
	eventually(t, "the sync", func() bool {
		_, err := h.registry.App(t.Context(), h.operator, "mailer")
		return err == nil
	})
	if log := h.log.String(); log != "" {
		t.Errorf("the watch logged:\n%s", log)
	}
}
