package core_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestSyncPublishesAConfiguredServer: a configured stdio server the hub
// doesn't have is published as 1.0.0 by the hub, with no url (ADR-0025 §4).
func TestSyncPublishesAConfiguredServer(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool, sendEmailTool, `{"name": "9lives", "inputSchema": {"type": "object"}}`))
	before := h.auditHead(t)
	sub := h.feed.Subscribe(t.Context())

	got := h.sync(t)

	want := domain.MCPSync{
		App: "mailer", Outcome: domain.MCPPublished, Version: version(t, "1.0.0"), Tools: 3,
		Skipped: []domain.MCPSkip{{Tool: "9lives", Code: "name_invalid"}},
		Rules:   domain.AppRules{Paused: []domain.PausedRule{}},
	}
	if diff := cmp.Diff(want, got, versionText, ignoreSkipMessages); diff != "" {
		t.Errorf("Sync (-want +got):\n%s", diff)
	}
	app := h.mailer(t)
	if app.Current.Transport != (domain.Transport{Kind: domain.TransportMCP}) || !app.Online {
		t.Errorf("mailer is at %+v, online %t; want mcp with no url, online", app.Current.Transport, app.Online)
	}
	if diff := cmp.Diff([]string{"send_email", "send_receipt"}, actionNames(app.Current.Manifest)); diff != "" {
		t.Errorf("actions (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]string{`contract.published hub [mailer] {"version":"1.0.0","previous":null,"breaking":0,"findings":[]}`},
		h.auditLog(t, before)); diff != "" {
		t.Errorf("audit (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]core.Topic{core.TopicApps, core.TopicAudit}, sub.Take()); diff != "" {
		t.Errorf("topics (-want +got):\n%s", diff)
	}
}

// TestSyncVersions: each sync after the first compares the tools' manifest
// with the current one, and picks the version from the highest stored
// (ADR-0025 §5).
func TestSyncVersions(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	receipt := sendReceiptTool
	h.servers.serve("mailer", tools(t, receipt))
	h.sync(t)

	steps := []struct {
		name    string
		tools   []string
		outcome domain.MCPSyncOutcome
		version string
	}{
		{"the same tools", []string{receipt}, domain.MCPUnchanged, "1.0.0"},
		{"the same tools, listed again", []string{receipt}, domain.MCPUnchanged, "1.0.0"},
		{"a new description", []string{strings.Replace(receipt, "Send a receipt", "Email a receipt", 1)}, domain.MCPPublished, "1.0.1"},
		{"a new tool", []string{strings.Replace(receipt, "Send a receipt", "Email a receipt", 1), sendEmailTool}, domain.MCPPublished, "1.1.0"},
		{"a removed tool", []string{sendEmailTool}, domain.MCPPublished, "2.0.0"},
		{"the tool back", []string{sendEmailTool, receipt}, domain.MCPPublished, "2.1.0"},
	}
	previous := "1.0.0"
	for _, step := range steps {
		h.clock.Advance(time.Second)
		h.servers.serve("mailer", tools(t, step.tools...))
		got := h.sync(t)
		if got.Outcome != step.outcome || got.Version.String() != step.version || got.Previous == nil || got.Previous.String() != previous {
			t.Errorf("%s: %s %s from %v, want %s %s from %s", step.name, got.Outcome, got.Version, got.Previous, step.outcome, step.version, previous)
		}
		if current := h.mailer(t).App.Current.String(); current != step.version {
			t.Errorf("%s: mailer is at %s, want %s", step.name, current, step.version)
		}
		previous = step.version
	}
}

// TestSyncCountsFromTheHighestVersion: when someone made an older version
// current by hand, the next one still follows the highest, so a sync never
// meets version_conflict (ADR-0025 §5).
func TestSyncCountsFromTheHighestVersion(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool, sendEmailTool))
	first := h.sync(t)
	doc := h.mailer(t).Current.Document
	h.publish(t, []byte(strings.Replace(string(doc), `"version":"1.0.0"`, `"version":"5.0.0-rc.1"`, 1)))
	h.publish(t, doc) // 1.0.0 is current again

	h.servers.serve("mailer", tools(t, sendEmailTool))
	got := h.sync(t)

	if first.Version.String() != "1.0.0" || got.Version.String() != "6.0.0" || got.Previous.String() != "1.0.0" {
		t.Errorf("Sync after 5.0.0-rc.1 = %s from %s, want 6.0.0 from 1.0.0", got.Version, got.Previous)
	}
}

// TestSyncUnchangedIsAHeartbeat: an unchanged list marks the app seen,
// which ends its offline hold, and writes no audit entry (ADR-0025 §4).
func TestSyncUnchangedIsAHeartbeat(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.sync(t)
	h.clock.Advance(2 * time.Minute)
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		app, err := tx.App(t.Context(), "mailer")
		if err != nil {
			return err
		}
		app.UnreachedAt = h.clock.Now()
		return tx.PutApp(t.Context(), app)
	})
	if err != nil {
		t.Fatal(err)
	}
	if h.mailer(t).Online {
		t.Fatal("mailer is online before the sync")
	}
	h.clock.Advance(time.Second)
	before := h.auditHead(t)
	sub := h.feed.Subscribe(t.Context())

	got := h.sync(t)

	app := h.mailer(t)
	if got.Outcome != domain.MCPUnchanged || !app.App.LastSeen.Equal(h.clock.Now()) || app.App.Unreachable() || !app.Online {
		t.Errorf("Sync = %s, seen %s, unreachable %t; want unchanged, seen now and reachable", got.Outcome, app.App.LastSeen, app.App.Unreachable())
	}
	if h.woke.Load() != 1 {
		t.Errorf("the dispatcher woke %d times, want once: the app's held calls may go", h.woke.Load())
	}
	if log := h.auditLog(t, before); len(log) != 0 {
		t.Errorf("an unchanged sync wrote %v", log)
	}
	if topics := sub.Take(); len(topics) != 0 {
		t.Errorf("an unchanged sync published %v; the Monitor notices presence", topics)
	}
}

// TestSyncNeverPublishesAFailedList: a server that can't be listed hasn't
// lost its tools (ADR-0025 §4).
func TestSyncNeverPublishesAFailedList(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.sync(t)
	before := h.auditHead(t)
	h.clock.Advance(2 * time.Minute)
	h.servers.failMailer(&domain.MCPUnreachableError{Reason: domain.MCPNotRunning})

	_, err := h.mcp.Sync(t.Context(), h.operator, "mailer")

	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPNotRunning {
		t.Errorf("Sync = %v, want the list's *MCPUnreachableError", err)
	}
	app := h.mailer(t)
	if app.App.Current.String() != "1.0.0" || app.Online {
		t.Errorf("mailer is at %s, online %t; want 1.0.0, offline", app.App.Current, app.Online)
	}
	if log := h.auditLog(t, before); len(log) != 0 {
		t.Errorf("a failed sync wrote %v", log)
	}
}

// TestSyncTimesOutAList: the port gets a limit, 10 seconds in the hub, and
// a list that takes longer is a timeout (ADR-0025 §4).
func TestSyncTimesOutAList(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	if got := core.MCPListTimeout(h.mcp); got != 10*time.Second {
		t.Errorf("the list timeout is %s, want 10 s", got)
	}
	core.SetMCPListTimeout(h.mcp, 50*time.Millisecond)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	release := h.servers.hold()
	defer release()

	_, err := h.mcp.Sync(t.Context(), h.operator, "mailer")

	var unreachable *domain.MCPUnreachableError
	if !errors.As(err, &unreachable) || unreachable.Reason != domain.MCPTimeout {
		t.Errorf("Sync = %v, want a timeout", err)
	}
	if _, err := h.registry.App(t.Context(), h.operator, "mailer"); err == nil {
		t.Error("a list that timed out published")
	}
}

// TestSyncRemovedToolPausesTheRule is the second "done when" of BORG-414 on
// the fake servers: a removed tool is a removed action, which pauses the
// rule that calls it, and the hub writes both entries (ADR-0025 §4, §5).
func TestSyncRemovedToolPausesTheRule(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t, "mailer")
	h.servers.serve("mailer", tools(t, sendReceiptTool, sendEmailTool))
	h.sync(t)
	h.apply(t, receiptRule)
	before := h.auditHead(t)
	h.clock.Advance(time.Minute)

	h.servers.serve("mailer", tools(t, sendEmailTool))
	got := h.sync(t)

	if got.Version.String() != "2.0.0" || got.Rules.Using != 1 {
		t.Errorf("Sync = %s using %d, want 2.0.0 used by 1 rule", got.Version, got.Rules.Using)
	}
	if diff := cmp.Diff(pausedBy{"receipt-on-order": {"action_removed /actions/send_receipt/"}}, pausedOf(got.Rules)); diff != "" {
		t.Errorf("paused (-want +got):\n%s", diff)
	}
	log := h.auditLog(t, before)
	if len(log) != 2 || !strings.HasPrefix(log[0], `contract.published hub [mailer] {"version":"2.0.0","previous":"1.0.0","breaking":1,`) ||
		!strings.HasPrefix(log[1], "rule.paused hub [mailer shop]") {
		t.Errorf("audit = %q, want the hub's contract.published 2.0.0 and rule.paused", log)
	}
}

func TestSyncRefusals(t *testing.T) {
	t.Parallel()

	var (
		notFound *domain.NotFoundError
		notMCP   *domain.NotMCPError
	)
	tests := []struct {
		name  string
		setUp func(t *testing.T, h *mcpHub)
		app   domain.AppID
		check func(err error) bool
	}{
		{
			"an app it has no manifest or config for", func(*testing.T, *mcpHub) {}, "nope",
			func(err error) bool { return errors.As(err, &notFound) },
		},
		{
			"an http app", func(*testing.T, *mcpHub) {}, "invoicer",
			func(err error) bool { return errors.As(err, &notMCP) && notMCP.Kind == domain.TransportHTTP },
		},
		{"a paired server whose token is revoked", func(t *testing.T, h *mcpHub) {
			paired := h.pairMCP(t, mailerURL)
			if err := h.access.RevokeToken(t.Context(), h.operator, paired.Token.ID); err != nil {
				t.Fatal(err)
			}
		}, "mailer", func(err error) bool { return errors.Is(err, domain.ErrNotServing) }},
		{"a stdio server the config no longer declares", func(t *testing.T, h *mcpHub) {
			h.publish(t, []byte(`{"koopla":"0.1","app":"mailer","version":"1.0.0","transport":{"kind":"mcp"},"actions":{}}`))
		}, "mailer", func(err error) bool { return errors.Is(err, domain.ErrNotServing) }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newMCPHub(t)
			h.servers.serve("mailer", tools(t, sendReceiptTool))
			tt.setUp(t, h)
			listed := len(h.servers.lists())

			_, err := h.mcp.Sync(t.Context(), h.operator, tt.app)

			if !tt.check(err) {
				t.Errorf("Sync = %v", err)
			}
			if n := len(h.servers.lists()); n != listed {
				t.Errorf("a refused sync listed the tools")
			}
		})
	}

	h := newMCPHub(t, "mailer")
	wantForbidden(t, "Sync as an app", func() error {
		_, err := h.mcp.Sync(t.Context(), h.shop, "mailer")
		return err
	}())
}

// TestRevokedTokenStopsCalls: a paired server is allowed calls by its token,
// so a revoke refuses them as not_serving, and a stdio one by the config,
// which the adapter knows (ADR-0025 §6).
func TestRevokedTokenStopsCalls(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	paired := h.pairMCP(t, mailerURL)
	h.mcpCaller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{Result: []byte(`{"content":[]}`), Body: []byte(`{"content":[]}`)}, nil
	})
	call := domain.CallRequest{
		App: "mailer", Action: "send_receipt", Meta: domain.CallMeta{Attempt: 1},
		Params: []byte(`{"to":"ana@example.com","order":"ord_1","amount":129.9,"currency":"EUR"}`),
	}

	rec, err := h.mcpCalls.Call(t.Context(), h.operator, call)
	if err != nil || rec.Outcome != domain.CallOK {
		t.Fatalf("Call before the revoke = %s, %v; want ok", rec.Outcome, err)
	}
	if err := h.access.RevokeToken(t.Context(), h.operator, paired.Token.ID); err != nil {
		t.Fatal(err)
	}
	rec, err = h.mcpCalls.Call(t.Context(), h.operator, call)
	if err != nil || rec.Outcome != domain.CallRefused || rec.Reason != domain.RefusedNotServing {
		t.Errorf("Call after the revoke = %s %s, %v; want refused not_serving", rec.Outcome, rec.Reason, err)
	}
	if n := len(h.mcpCaller.requests()); n != 1 {
		t.Errorf("the caller was sent %d calls, want 1", n)
	}
}

// ignoreSkipMessages ignores skips' messages, which are for people.
var ignoreSkipMessages = cmpopts.IgnoreFields(domain.MCPSkip{}, "Message")

// TestSyncStartsOverWhenTheAppMoves: a pairing that moves the app to
// another url between a sync's list and its write would make the sync
// publish the old url, so the sync starts over at the new one.
func TestSyncStartsOverWhenTheAppMoves(t *testing.T) {
	t.Parallel()
	h := newMCPHub(t)
	h.servers.serve("mailer", tools(t, sendReceiptTool))
	h.pairMCP(t, mailerURL)
	const moved = "https://mailer.example/v2/mcp"
	store := &onUpdate{Store: h.store, before: func() { h.pairMCP(t, moved) }}
	mcp := core.NewMCP(core.NewAccess(store, h.feed, h.clock.Now, streamRandom(6), core.Hooks{}, testSealingKey), h.servers)

	got, err := mcp.Sync(t.Context(), h.operator, "mailer")
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}

	if got.Outcome != domain.MCPUnchanged || got.Version.String() != "1.0.1" {
		t.Errorf("Sync = %s %s, want unchanged at the pairing's 1.0.1", got.Outcome, got.Version)
	}
	want := []string{"mailer " + mailerURL, "mailer " + mailerURL, "mailer " + moved, "mailer " + moved}
	if diff := cmp.Diff(want, h.servers.lists()); diff != "" {
		t.Errorf("lists (-want +got):\n%s", diff)
	}
	if got := h.mailer(t).Current.Transport.URL; got != moved {
		t.Errorf("mailer is at %s, want %s", got, moved)
	}
}
