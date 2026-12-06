package core_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

func TestPublishCreates(t *testing.T) {
	t.Parallel()
	reg, clock := newRegistry(t)

	got, err := reg.Publish(t.Context(), manifest("1.2.0", "create_invoice"))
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
	again, err := reg.Publish(ctx, []byte(`{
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

	status, err := reg.App(ctx, "invoicer")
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
	_, err := reg.Publish(ctx, manifest("1.2.0", "create_invoice", "void_invoice"))

	var conflict *domain.VersionConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("Publish error = %v, want *domain.VersionConflictError", err)
	}
	if *conflict != (domain.VersionConflictError{App: "invoicer", Version: "1.2.0"}) {
		t.Errorf("VersionConflictError = %+v", *conflict)
	}
	m, err := reg.Manifest(ctx, "invoicer", "1.2.0")
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]string{"create_invoice"}, m.Actions); diff != "" {
		t.Errorf("the conflicting publish changed the stored version (-want +got):\n%s", diff)
	}
}

func TestPublishInvalid(t *testing.T) {
	t.Parallel()
	reg, _ := newRegistry(t)
	ctx := t.Context()

	_, err := reg.Publish(ctx, []byte(`{"koopla":"0.1","app":"Invoicer","version":"1.0.0","transport":{"kind":"websocket"}}`))
	var invalid *domain.InvalidManifestError
	if !errors.As(err, &invalid) {
		t.Errorf("Publish(invalid) error = %v, want *domain.InvalidManifestError", err)
	}

	_, err = reg.Publish(ctx, []byte(`not json`))
	if !errors.Is(err, domain.ErrNotJSON) {
		t.Errorf("Publish(not JSON) error = %v, want domain.ErrNotJSON", err)
	}

	apps, err := reg.Apps(ctx)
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
		m, err := reg.Manifest(ctx, "invoicer", version)
		if err != nil {
			t.Errorf("Manifest(%s): %v", version, err)
			continue
		}
		if diff := cmp.Diff(actions, m.Actions); diff != "" {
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

	status, err := reg.App(ctx, "invoicer")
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
	records, err := reg.Manifests(t.Context(), "invoicer")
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
		status, err := reg.App(ctx, "invoicer")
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
	if err := reg.Heartbeat(ctx, "invoicer"); err != nil {
		t.Fatalf("Heartbeat: %v", err)
	}
	if !online() {
		t.Error("offline right after a heartbeat")
	}

	apps, err := reg.Apps(ctx)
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

	_, err := reg.App(ctx, "nope")
	wantNotFound(t, "App", err, appMissing)
	wantNotFound(t, "Heartbeat", reg.Heartbeat(ctx, "nope"), appMissing)
	_, err = reg.Manifests(ctx, "nope")
	wantNotFound(t, "Manifests", err, appMissing)
	_, err = reg.Manifest(ctx, "nope", "1.0.0")
	wantNotFound(t, "Manifest of an unknown app", err, appMissing)
	_, err = reg.Manifest(ctx, "invoicer", "9.9.9")
	wantNotFound(t, "Manifest of an unknown version", err, versionMissing)
	// The version is looked up as exact text, not parsed.
	_, err = reg.Manifest(ctx, "invoicer", "1.0.0+x")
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
			_, err := reg.Publish(ctx, manifest(fmt.Sprintf("1.%d.0", i)))
			errs <- err
		})
		wg.Go(func() {
			_, err := reg.Apps(ctx)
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
	records, err := reg.Manifests(ctx, "invoicer")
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
	return core.NewRegistry(store, feed, c.Now), c, feed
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
	p, err := reg.Publish(t.Context(), doc)
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	return p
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

// TestPublishPublishesApps checks that a publish tells the feed about apps
// only when the app list changes, after it commits (ADR-0007 §3).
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
		{name: "a new app", do: publish(reg, manifest("1.2.0", "create_invoice")), want: []core.Topic{core.TopicApps}},
		{name: "an identical republish", do: publish(reg, manifest("1.2.0", "create_invoice"))},
		{name: "a heartbeat", do: func() error { return reg.Heartbeat(ctx, "invoicer") }},
		{name: "a refused version", do: publish(reg, manifest("1.2.0", "create_invoice", "void_invoice"))},
		{name: "a new version", do: publish(reg, manifest("1.3.0", "create_invoice")), want: []core.Topic{core.TopicApps}},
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
		_, err := reg.Publish(context.Background(), doc)
		return err
	}
}
