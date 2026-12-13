package core_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

// operator passes every check. Registry does not look its token up.
var operator = domain.Principal{Kind: domain.PrincipalOperator, Token: "tok_0000000000000000"}

func TestPublishCreates(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)

	got, err := reg.Publish(t.Context(), operator, manifest("1.2.0", "create_invoice"))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	if !got.Created {
		t.Error("Created = false for a new version")
	}
	if got.Record.App != "invoicer" || got.Record.Version.String() != "1.2.0" || !got.Record.PublishedAt.Equal(clock.Now()) {
		t.Errorf("Record = %s %s at %s, want invoicer 1.2.0 at %s", got.Record.App, got.Record.Version, got.Record.PublishedAt, clock.Now())
	}
}

func TestPublishIdenticalRepublish(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)
	ctx := t.Context()

	first := mustPublish(t, reg, manifest("1.2.0", "create_invoice"))
	clock.Advance(time.Minute)
	// The same document with other whitespace and key order is the same version.
	again, err := reg.Publish(ctx, operator, []byte(`{
		"version": "1.2.0", "app": "invoicer", "koopla": "0.1",
		"transport": {"url": "https://invoicer.example/koopla", "kind": "http"},
		"actions": {"create_invoice": {"input": {"type": "object"}, "output": {"type": "object"}}}
	}`))
	if err != nil {
		t.Fatalf("Publish again: %v", err)
	}
	if again.Created {
		t.Error("Created = true for an identical republish")
	}
	if diff := cmp.Diff(first.Record, again.Record, versionText); diff != "" {
		t.Errorf("the stored record changed (-first +again):\n%s", diff)
	}

	status, err := reg.App(ctx, operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	if !status.App.LastSeen.Equal(clock.Now()) {
		t.Errorf("LastSeen = %s, want %s: a republish counts as seen", status.App.LastSeen, clock.Now())
	}
}

func TestPublishVersionConflict(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()

	mustPublish(t, reg, manifest("1.2.0", "create_invoice"))
	_, err := reg.Publish(ctx, operator, manifest("1.2.0", "create_invoice", "void_invoice"))

	var conflict *domain.VersionConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("Publish error = %v, want *domain.VersionConflictError", err)
	}
	if *conflict != (domain.VersionConflictError{App: "invoicer", Version: "1.2.0"}) {
		t.Errorf("VersionConflictError = %+v", *conflict)
	}
	m, err := reg.Manifest(ctx, operator, "invoicer", "1.2.0")
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]string{"create_invoice"}, actionNames(m.Manifest)); diff != "" {
		t.Errorf("the conflicting publish changed the stored version (-want +got):\n%s", diff)
	}
}

func TestPublishInvalid(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()

	_, err := reg.Publish(ctx, operator, []byte(`{"koopla":"0.1","app":"Invoicer","version":"1.0.0","transport":{"kind":"websocket"}}`))
	var invalid *domain.InvalidManifestError
	if !errors.As(err, &invalid) {
		t.Errorf("Publish(invalid) error = %v, want *domain.InvalidManifestError", err)
	}

	_, err = reg.Publish(ctx, operator, []byte(`not json`))
	if !errors.Is(err, domain.ErrNotJSON) {
		t.Errorf("Publish(not JSON) error = %v, want domain.ErrNotJSON", err)
	}

	apps, err := reg.Apps(ctx, operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(apps) != 0 {
		t.Errorf("Apps after refused publishes = %d apps, want none", len(apps))
	}
}

func TestTwoVersionsCanBothBeFetched(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()

	mustPublish(t, reg, manifest("1.0.0", "create_invoice"))
	mustPublish(t, reg, manifest("1.1.0", "create_invoice", "void_invoice"))

	for version, actions := range map[string][]string{
		"1.0.0": {"create_invoice"},
		"1.1.0": {"create_invoice", "void_invoice"},
	} {
		m, err := reg.Manifest(ctx, operator, "invoicer", version)
		if err != nil {
			t.Errorf("Manifest(%s): %v", version, err)
			continue
		}
		if diff := cmp.Diff(actions, actionNames(m.Manifest)); diff != "" {
			t.Errorf("Manifest(%s).Actions mismatch (-want +got):\n%s", version, diff)
		}
	}
}

func TestCurrentFollowsLastPublish(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)
	ctx := t.Context()

	mustPublish(t, reg, manifest("1.1.0"))
	clock.Advance(time.Second)
	mustPublish(t, reg, manifest("1.2.0"))
	clock.Advance(time.Second)
	mustPublish(t, reg, manifest("1.1.0")) // a rollback: republish the older version

	status, err := reg.App(ctx, operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	if got := status.App.Current.String(); got != "1.1.0" {
		t.Errorf("Current = %s, want 1.1.0: the last one published, not the highest", got)
	}
	if got := status.Current.Version.String(); got != "1.1.0" {
		t.Errorf("Current record = %s, want 1.1.0", got)
	}
}

func TestManifestsOrder(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)

	for _, v := range []string{"1.0.0", "1.10.0", "1.2.0+a", "1.2.0-rc.1", "1.2.0+b", "1.9.0"} {
		mustPublish(t, reg, manifest(v))
		clock.Advance(time.Second)
	}
	records, err := reg.Manifests(t.Context(), operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range records {
		got = append(got, r.Version.String())
	}
	// Highest precedence first; equal precedence newest first.
	want := []string{"1.10.0", "1.9.0", "1.2.0+b", "1.2.0+a", "1.2.0-rc.1", "1.0.0"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Manifests order mismatch (-want +got):\n%s", diff)
	}
}

func TestPresence(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)
	ctx := t.Context()

	mustPublish(t, reg, manifest("1.0.0"))
	online := func() bool {
		t.Helper()
		status, err := reg.App(ctx, operator, "invoicer")
		if err != nil {
			t.Fatal(err)
		}
		return status.Online
	}

	if !online() {
		t.Error("offline right after publishing")
	}
	clock.Advance(domain.PresenceTimeout)
	if online() {
		t.Errorf("online %s after the publish", domain.PresenceTimeout)
	}
	if err := reg.Heartbeat(ctx, operator, "invoicer"); err != nil {
		t.Fatalf("Heartbeat: %v", err)
	}
	if !online() {
		t.Error("offline right after a heartbeat")
	}

	apps, err := reg.Apps(ctx, operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(apps) != 1 || !apps[0].Online || !apps[0].App.LastSeen.Equal(clock.Now()) {
		t.Errorf("Apps = %+v, want invoicer online, seen now", apps)
	}
}

func TestNotFound(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()
	mustPublish(t, reg, manifest("1.0.0"))

	appMissing := domain.NotFoundError{App: "nope"}
	versionMissing := domain.NotFoundError{App: "invoicer", Version: "9.9.9"}

	_, err := reg.App(ctx, operator, "nope")
	wantNotFound(t, "App", err, appMissing)
	wantNotFound(t, "Heartbeat", reg.Heartbeat(ctx, operator, "nope"), appMissing)
	_, err = reg.Manifests(ctx, operator, "nope")
	wantNotFound(t, "Manifests", err, appMissing)
	_, err = reg.Manifest(ctx, operator, "nope", "1.0.0")
	wantNotFound(t, "Manifest of an unknown app", err, appMissing)
	_, err = reg.Manifest(ctx, operator, "invoicer", "9.9.9")
	wantNotFound(t, "Manifest of an unknown version", err, versionMissing)
	// The version is looked up as exact text, not parsed.
	_, err = reg.Manifest(ctx, operator, "invoicer", "1.0.0+x")
	wantNotFound(t, "Manifest with other build metadata", err, domain.NotFoundError{App: "invoicer", Version: "1.0.0+x"})
}

func TestConcurrentPublishes(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()

	const n = 20
	var wg sync.WaitGroup
	errs := make(chan error, 2*n)
	for i := range n {
		wg.Go(func() {
			_, err := reg.Publish(ctx, operator, manifest(fmt.Sprintf("1.%d.0", i)))
			errs <- err
		})
		wg.Go(func() {
			_, err := reg.Apps(ctx, operator)
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Error(err)
		}
	}
	records, err := reg.Manifests(ctx, operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != n {
		t.Errorf("%d versions stored, want %d", len(records), n)
	}
}

// clock is a fake clock that only moves when told to.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func (c *clock) Set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = t
}

func newRegistry(t *testing.T) (*core.Registry, *clock) {
	t.Helper()
	reg, c, _ := newRegistryWithFeed(t)
	return reg, c
}

func newRegistryWithFeed(t *testing.T) (*core.Registry, *clock, *core.Feed) {
	t.Helper()
	store, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	c := &clock{now: t0}
	feed := core.NewFeed()
	return core.NewRegistry(store, feed, c.Now, &counterRandom{}, core.Hooks{}), c, feed
}

// manifest returns a version of the invoicer app's manifest with the given
// actions.
func manifest(version string, actions ...string) []byte {
	doc := `{"koopla":"0.1","app":"invoicer","version":"` + version +
		`","transport":{"kind":"http","url":"https://invoicer.example/koopla"},"actions":{`
	for i, a := range actions {
		if i > 0 {
			doc += ","
		}
		doc += `"` + a + `":{"input":{"type":"object"},"output":{"type":"object"}}`
	}
	return []byte(doc + "}}")
}

func mustPublish(t *testing.T, reg *core.Registry, doc []byte) core.Published {
	t.Helper()
	p, err := reg.Publish(t.Context(), operator, doc)
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	return p
}

func actionNames(m domain.Manifest) []string {
	out := make([]string, len(m.Actions))
	for i, a := range m.Actions {
		out[i] = a.Name
	}
	return out
}

var versionText = cmp.Comparer(func(a, b domain.Version) bool { return a.String() == b.String() })

func wantNotFound(t *testing.T, call string, err error, want domain.NotFoundError) {
	t.Helper()
	var notFound *domain.NotFoundError
	if !errors.As(err, &notFound) {
		t.Errorf("%s error = %v, want *domain.NotFoundError", call, err)
		return
	}
	if *notFound != want {
		t.Errorf("%s: NotFoundError = %+v, want %+v", call, *notFound, want)
	}
}

func TestRegistryAuthorises(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()
	mustPublish(t, reg, manifest("1.0.0", "create_invoice"))

	app := func(id domain.AppID, scopes ...domain.Scope) domain.Principal {
		return domain.Principal{Kind: domain.PrincipalApp, App: id, Scopes: scopes, Token: "tok_0000000000000001"}
	}
	all := []domain.Scope{domain.ScopeContractsPublish, domain.ScopeActionsServe, domain.ScopeEventsPublish}
	invoicer := app("invoicer", all...)

	publishes := []struct {
		name string
		who  domain.Principal
		doc  []byte
		want domain.ForbiddenError
	}{
		{"without contracts:publish", app("invoicer", domain.ScopeActionsServe), manifest("1.1.0", "create_invoice"), domain.ForbiddenError{Scope: domain.ScopeContractsPublish}},
		{"without contracts:publish, even an invalid manifest", app("invoicer"), []byte(`not json`), domain.ForbiddenError{Scope: domain.ScopeContractsPublish}},
		{"another app's manifest", app("crm", all...), manifest("1.1.0"), domain.ForbiddenError{App: "invoicer"}},
		{"actions without actions:serve", app("invoicer", domain.ScopeContractsPublish), manifest("1.1.0", "create_invoice"), domain.ForbiddenError{Scope: domain.ScopeActionsServe}},
		{"no principal", domain.Principal{}, manifest("1.1.0"), domain.ForbiddenError{Scope: domain.ScopeContractsPublish}},
	}
	for _, tt := range publishes {
		_, err := reg.Publish(ctx, tt.who, tt.doc)
		var forbidden *domain.ForbiddenError
		if !errors.As(err, &forbidden) || *forbidden != tt.want {
			t.Errorf("Publish %s: error = %v, want %+v", tt.name, err, tt.want)
		}
	}
	if _, err := reg.Publish(ctx, invoicer, manifest("1.1.0", "create_invoice")); err != nil {
		t.Errorf("Publish by the app itself: %v", err)
	}
	// A manifest that declares nothing needs only contracts:publish.
	if _, err := reg.Publish(ctx, app("invoicer", domain.ScopeContractsPublish), manifest("1.2.0")); err != nil {
		t.Errorf("Publish of a bare manifest with contracts:publish: %v", err)
	}

	// Heartbeats need a token for the app, and no scope.
	if err := reg.Heartbeat(ctx, app("invoicer"), "invoicer"); err != nil {
		t.Errorf("Heartbeat by the app with no scopes: %v", err)
	}
	var forbidden *domain.ForbiddenError
	if err := reg.Heartbeat(ctx, app("crm", all...), "invoicer"); !errors.As(err, &forbidden) || forbidden.App != "invoicer" {
		t.Errorf("Heartbeat for another app: error = %v, want ForbiddenError{App: invoicer}", err)
	}

	// Only a person reads the registry.
	reads := map[string]func(domain.Principal) error{
		"Apps":      func(w domain.Principal) error { _, err := reg.Apps(ctx, w); return err },
		"App":       func(w domain.Principal) error { _, err := reg.App(ctx, w, "invoicer"); return err },
		"Manifests": func(w domain.Principal) error { _, err := reg.Manifests(ctx, w, "invoicer"); return err },
		"Manifest":  func(w domain.Principal) error { _, err := reg.Manifest(ctx, w, "invoicer", "1.0.0"); return err },
	}
	for name, read := range reads {
		for _, who := range []domain.Principal{invoicer, {}} {
			if err := read(who); !errors.As(err, &forbidden) || *forbidden != (domain.ForbiddenError{Role: domain.RoleViewer}) {
				t.Errorf("%s by %+v: error = %v, want ForbiddenError{Role: viewer}", name, who, err)
			}
		}
		if err := read(operator); err != nil {
			t.Errorf("%s by the operator: %v", name, err)
		}
	}
}

// TestPublishPublishesApps checks that a publish tells the feed about apps
// only when the app list changes, and about the audit log only when it
// stores a new version, after it commits (ADR-0008 §3, ADR-0019 §2).
func TestPublishPublishesApps(t *testing.T) {
	t.Parallel()
	reg, clock, feed := newRegistryWithFeed(t)
	ctx := t.Context()
	sub := feed.Subscribe(ctx)

	steps := []struct {
		name string
		do   func() error
		want []core.Topic
	}{
		{name: "a new app", do: publish(reg, manifest("1.2.0", "create_invoice")), want: []core.Topic{core.TopicApps, core.TopicAudit}},
		{name: "an identical republish", do: publish(reg, manifest("1.2.0", "create_invoice"))},
		{name: "a heartbeat", do: func() error { return reg.Heartbeat(ctx, operator, "invoicer") }},
		{name: "a refused version", do: publish(reg, manifest("1.2.0", "create_invoice", "void_invoice"))},
		{name: "a new version", do: publish(reg, manifest("1.3.0", "create_invoice")), want: []core.Topic{core.TopicApps, core.TopicAudit}},
		{name: "a rollback to a stored version", do: publish(reg, manifest("1.2.0", "create_invoice")), want: []core.Topic{core.TopicApps}},
	}
	for _, step := range steps {
		clock.Advance(time.Second)
		_ = step.do() // the refused version fails; the feed is what is checked
		got := sub.Take()
		if len(got) == 0 {
			got = nil
		}
		if diff := cmp.Diff(step.want, got); diff != "" {
			t.Errorf("after %s, topics (-want +got):\n%s", step.name, diff)
		}
	}
}

func publish(reg *core.Registry, doc []byte) func() error {
	return func() error {
		_, err := reg.Publish(context.Background(), operator, doc)
		return err
	}
}

// TestRegistryWakesOnReconnect: a heartbeat or a publish wakes the
// dispatcher when the app was unreachable, and only then (ADR-0013 §5).
func TestRegistryWakesOnReconnect(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	invoicer := h.pairInvoicer(t).Principal()
	var wakes atomic.Int64
	reg := core.NewRegistry(h.store, core.NewFeed(), h.clock.Now, &counterRandom{}, core.Hooks{Wake: func() { wakes.Add(1) }})
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{}
	})
	miss := func() {
		t.Helper()
		h.clock.Advance(time.Second)
		h.call(t, createInvoice(domain.CallMeta{}))
		h.clock.Advance(time.Second)
	}

	if err := reg.Heartbeat(t.Context(), invoicer, "invoicer"); err != nil {
		t.Fatal(err)
	}
	if n := wakes.Load(); n != 0 {
		t.Errorf("a reachable app's heartbeat woke the dispatcher %d times, want 0", n)
	}

	miss()
	if err := reg.Heartbeat(t.Context(), invoicer, "invoicer"); err != nil {
		t.Fatal(err)
	}
	if err := reg.Heartbeat(t.Context(), invoicer, "invoicer"); err != nil {
		t.Fatal(err)
	}
	if n := wakes.Load(); n != 1 {
		t.Errorf("after a missed attempt, two heartbeats woke it %d times, want 1", n)
	}

	miss()
	if _, err := reg.Publish(t.Context(), h.operator, invoicerManifest("1.2.0", "http")); err != nil {
		t.Fatal(err)
	}
	if n := wakes.Load(); n != 2 {
		t.Errorf("after a missed attempt, a publish woke it %d times in all, want 2", n)
	}
}
