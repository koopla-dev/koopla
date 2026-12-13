package core_test

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

const teamHub = "https://hub.team.dev"

// notesManifest is a local web app with an action and an event.
func notesManifest(version string) []byte {
	return []byte(`{"koopla":"0.1","app":"notes","version":"` + version + `",
		"transport":{"kind":"http","url":"https://notes.example/koopla"},
		"actions":{"create_note":{"input":{"type":"object"},"output":{"type":"object"}}},
		"events":{"note.saved":{"payload":{"type":"object"}}}}`)
}

// upstreamHub is a local hub with notes paired and an Upstream to a fake
// team hub.
type upstreamHub struct {
	*callsHub
	team     *fakeTeam
	upstream *core.Upstream
	events   *core.Events
}

func newUpstreamHub(t *testing.T) *upstreamHub {
	t.Helper()
	h := &upstreamHub{callsHub: newCallsHub(t), team: newFakeTeam()}
	h.pair(t, domain.DefaultScopes(), notesManifest("1.0.0"))
	h.upstream = core.NewUpstream(core.UpstreamOptions{
		Store: h.store, Calls: h.calls, Feed: core.NewFeed(), Client: h.team, Key: testSealingKey,
		Now: h.clock.Now, Random: streamRandom(9), Log: h.logger(), Jitter: func() float64 { return 1 },
	})
	h.events = core.NewEvents(h.store, h.clock.Now, streamRandom(8), func() {}, func(domain.EventID) {}, h.upstream.Notify)
	return h
}

// link links to the fake team hub as ada, sharing notes, and runs a pass.
func (h *upstreamHub) link(t *testing.T) {
	t.Helper()
	if _, err := h.upstream.Set(t.Context(), h.operator, domain.UpstreamRequest{Hub: teamHub, Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}}); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if wait := h.upstream.Pass(t.Context()); wait != 0 {
		t.Fatalf("Pass waits %s", wait)
	}
}

func (h *upstreamHub) state(t *testing.T) domain.UpstreamStatus {
	t.Helper()
	s, err := h.upstream.State(t.Context(), h.operator)
	if err != nil {
		t.Fatalf("State: %v", err)
	}
	return s
}

func (h *upstreamHub) publishEvent(t *testing.T, payload string) domain.EventID {
	t.Helper()
	receipt, err := h.events.Publish(t.Context(), h.operator, "notes", []byte(`{"event":"note.saved","payload":`+payload+`}`))
	if err != nil {
		t.Fatalf("Publish: %v", err)
	}
	return receipt.ID
}

func TestUpstreamLinks(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)

	s, err := h.upstream.Set(t.Context(), h.operator, domain.UpstreamRequest{Hub: "https://HUB.team.dev/", Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}})
	if err != nil {
		t.Fatal(err)
	}
	if s.State != domain.UpstreamReconnecting || s.Hub != teamHub || s.Link != "ada" {
		t.Errorf("state before the first pass = %+v, want reconnecting to %s as ada", s, teamHub)
	}
	if h.upstream.Pass(t.Context()) != 0 {
		t.Fatal("the first pass failed")
	}
	s = h.state(t)
	want := []domain.SharedApp{{App: "notes", As: "ada-notes", Online: true, Session: true}}
	if s.State != domain.UpstreamLinked || !cmp.Equal(s.Apps, want) || s.Error != nil || !s.Since.Equal(h.clock.Now()) {
		t.Errorf("state = %+v, want linked with %+v", s, want)
	}
	// The team hub got the linked contract, and a session for it.
	published := h.team.published()
	if len(published) != 1 || !strings.Contains(published[0], `"app":"ada-notes"`) || !strings.Contains(published[0], `"transport":{"kind":"websocket"}`) {
		t.Errorf("published = %v, want ada-notes as a websocket app", published)
	}
	if got := h.team.opened(); !cmp.Equal(got, []domain.AppID{"ada-notes"}) {
		t.Errorf("opened = %v, want ada-notes", got)
	}
	// A pass with nothing new sends nothing.
	h.upstream.Pass(t.Context())
	if len(h.team.published()) != 1 || len(h.team.opened()) != 1 {
		t.Errorf("a second pass sent again: %v %v", h.team.published(), h.team.opened())
	}
	// A new local version is published there too.
	if _, err := h.registry.Publish(t.Context(), h.operator, notesManifest("1.1.0")); err != nil {
		t.Fatal(err)
	}
	h.upstream.Pass(t.Context())
	if got := h.team.published(); len(got) != 2 || !strings.Contains(got[1], `"version":"1.1.0"`) {
		t.Errorf("published after 1.1.0 = %v", got)
	}
	// The app goes offline here: its session closes.
	h.clock.Advance(domain.PresenceTimeout + time.Second)
	h.upstream.Pass(t.Context())
	s = h.state(t)
	if s.State != domain.UpstreamLinked || s.Apps[0].Online || s.Apps[0].Session || h.team.closed() != 1 {
		t.Errorf("state with notes offline = %+v, closed %d, want linked with no session", s, h.team.closed())
	}
}

func TestUpstreamSetRefuses(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()

	for name, req := range map[string]domain.UpstreamRequest{
		"http off loopback": {Hub: "http://hub.team.dev", Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}},
		"a path":            {Hub: "https://hub.team.dev/koopla", Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}},
		"an unknown app":    {Hub: teamHub, Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"nope"}},
	} {
		if _, err := h.upstream.Set(ctx, h.operator, req); !errors.As(err, new(*domain.InvalidUpstreamRequestError)) {
			t.Errorf("%s: Set = %v, want *domain.InvalidUpstreamRequestError", name, err)
		}
	}
	if len(h.team.codes()) != 0 {
		t.Errorf("a refused request sent its code: %v", h.team.codes())
	}
	if _, err := h.upstream.Set(ctx, h.operator, domain.UpstreamRequest{Hub: teamHub, Apps: []domain.AppID{"notes"}}); !errors.Is(err, domain.ErrNotLinked) {
		t.Errorf("Set without a code or a link = %v, want domain.ErrNotLinked", err)
	}
	// The team hub's problem comes back as it is.
	h.team.fail("link", &domain.UpstreamProblemError{Hub: teamHub, Status: 410, Code: "pairing_code_used"})
	var problem *domain.UpstreamProblemError
	if _, err := h.upstream.Set(ctx, h.operator, domain.UpstreamRequest{Hub: teamHub, Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}}); !errors.As(err, &problem) || problem.Code != "pairing_code_used" {
		t.Errorf("Set with a used code = %v, want the team hub's pairing_code_used", err)
	}
	h.team.fail("link", nil)
	h.link(t)
	var exists *domain.UpstreamExistsError
	if _, err := h.upstream.Set(ctx, h.operator, domain.UpstreamRequest{Hub: "https://other.team.dev", Code: "KPL-7Q4-M2X", Apps: []domain.AppID{"notes"}}); !errors.As(err, &exists) || exists.Hub != teamHub {
		t.Errorf("Set to another hub = %v, want *domain.UpstreamExistsError", err)
	}
	// An app isn't the operator.
	if _, err := h.upstream.State(ctx, domain.Principal{Kind: domain.PrincipalApp, App: "notes"}); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("State as an app = %v, want *domain.ForbiddenError", err)
	}
}

func TestUpstreamForwardsEvents(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()

	// Events before the link stay here.
	h.publishEvent(t, `{"n":0}`)
	h.link(t)
	first := h.publishEvent(t, `{"n":1}`)
	if s := h.state(t); s.Waiting != 1 {
		t.Errorf("waiting = %d, want 1", s.Waiting)
	}
	h.upstream.Pass(ctx)
	want := []forwarded{{App: "ada-notes", Message: `{"event":"note.saved","payload":{"n":1}}`, Key: string(first)}}
	if diff := cmp.Diff(want, h.team.forwarded()); diff != "" {
		t.Errorf("forwarded (-want +got):\n%s", diff)
	}
	if s := h.state(t); s.Waiting != 0 || s.Failed != 0 {
		t.Errorf("outbox after the pass = %d waiting, %d failed", s.Waiting, s.Failed)
	}

	// The team hub hasn't got the app: publish it, then send again.
	h.team.failOnce("forward", &domain.UpstreamProblemError{Hub: teamHub, Status: 404, Code: "app_not_found"})
	h.publishEvent(t, `{"n":2}`)
	h.upstream.Pass(ctx)
	if got := len(h.team.forwarded()); got != 2 || len(h.team.published()) != 2 {
		t.Errorf("after app_not_found: %d forwards, %d publishes, want 2 and 2", got, len(h.team.published()))
	}
	// A problem it would answer again fails the row.
	h.team.failOnce("forward", &domain.UpstreamProblemError{Hub: teamHub, Status: 422, Code: "event_invalid"})
	h.publishEvent(t, `{"n":3}`)
	h.upstream.Pass(ctx)
	if s := h.state(t); s.Waiting != 0 || s.Failed != 1 || s.State != domain.UpstreamLinked {
		t.Errorf("after event_invalid: %+v, want linked with 1 failed", s)
	}
}

func TestUpstreamReconnects(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()
	h.link(t)

	h.team.fail("forward", &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{
		Code: domain.UpstreamUnreachable, Detail: "Can't reach hub.team.dev: connection refused",
	}})
	h.publishEvent(t, `{"n":1}`)
	if wait := h.upstream.Pass(ctx); wait != time.Second {
		t.Errorf("first backoff = %s, want 1s", wait)
	}
	s := h.state(t)
	wantErr := &domain.UpstreamError{Code: domain.UpstreamUnreachable, Detail: "Can't reach hub.team.dev: connection refused"}
	if s.State != domain.UpstreamReconnecting || !cmp.Equal(s.Error, wantErr) || !s.RetryAt.Equal(h.clock.Now().Add(time.Second)) || s.Waiting != 1 {
		t.Errorf("state = %+v, want reconnecting with %+v", s, wantErr)
	}
	// While backing off, a pass sends nothing.
	if wait := h.upstream.Pass(ctx); wait != time.Second || len(h.team.forwarded()) != 0 {
		t.Errorf("a pass while backing off: waits %s, forwarded %v", wait, h.team.forwarded())
	}
	h.clock.Advance(time.Second)
	if wait := h.upstream.Pass(ctx); wait != 2*time.Second {
		t.Errorf("second backoff = %s, want 2s", wait)
	}
	h.team.fail("forward", nil)
	h.clock.Advance(2 * time.Second)
	if wait := h.upstream.Pass(ctx); wait != 0 {
		t.Errorf("the pass after the team hub is back waits %s", wait)
	}
	if s := h.state(t); s.State != domain.UpstreamLinked || s.Error != nil || !s.RetryAt.IsZero() || s.Waiting != 0 {
		t.Errorf("state once back = %+v, want linked", s)
	}

	// A session that drops is reopened by the next pass.
	h.team.drop("ada-notes", &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{
		Code: domain.UpstreamRestarting, Detail: "hub.team.dev is restarting",
	}})
	h.upstream.Pass(ctx)
	if s := h.state(t); s.State != domain.UpstreamReconnecting || s.Error.Code != domain.UpstreamRestarting {
		t.Errorf("state after the drop = %+v, want reconnecting, restarting", s)
	}
	h.clock.Advance(time.Second)
	h.upstream.Pass(ctx)
	if s := h.state(t); s.State != domain.UpstreamLinked || len(h.team.opened()) != 2 {
		t.Errorf("state after reopening = %+v, opened %v", s, h.team.opened())
	}
}

func TestUpstreamRevoked(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()
	h.link(t)
	h.publishEvent(t, `{"n":1}`)

	h.team.fail("forward", &domain.UpstreamProblemError{Hub: teamHub, Status: 401, Code: "unauthenticated"})
	revokedAt := h.clock.Now()
	h.upstream.Pass(ctx)
	h.clock.Advance(time.Hour)
	s := h.state(t)
	want := domain.UpstreamStatus{
		State: domain.UpstreamUnlinked, Since: revokedAt, Hub: teamHub, Link: "ada", Apps: []domain.SharedApp{}, Revoked: true,
	}
	if diff := cmp.Diff(want, s); diff != "" {
		t.Errorf("state after a 401 (-want +got):\n%s", diff)
	}
	// It doesn't retry a refused credential.
	if h.upstream.Pass(ctx) != 0 || len(h.team.forwarded()) != 0 || len(h.team.opened()) != 1 {
		t.Errorf("a pass after the revoke sent: %v %v", h.team.forwarded(), h.team.opened())
	}
	// Unlinking forgets the revoked link.
	out, err := h.upstream.Unlink(ctx, h.operator, false)
	if err != nil || out.Hub != "" {
		t.Errorf("Unlink after the revoke = %+v, %v", out, err)
	}
	if s := h.state(t); s.Revoked || s.Hub != "" {
		t.Errorf("state after unlinking = %+v, want unlinked without the revoked link", s)
	}
}

func TestUpstreamUnlink(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()
	h.link(t)

	// The team hub can't be reached: the link stays as it was.
	h.team.fail("forward", &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{Code: domain.UpstreamUnreachable, Detail: "Can't reach hub.team.dev: no such host"}})
	h.publishEvent(t, `{"n":1}`)
	if _, err := h.upstream.Unlink(ctx, h.operator, false); !errors.As(err, new(*domain.UpstreamUnreachableError)) {
		t.Fatalf("Unlink unreachable = %v, want *domain.UpstreamUnreachableError", err)
	}
	if s := h.state(t); s.Link != "ada" || len(s.Apps) != 1 || s.Waiting != 1 {
		t.Errorf("state after a failed unlink = %+v, want still linked, sharing notes", s)
	}

	h.team.fail("forward", nil)
	out, err := h.upstream.Unlink(ctx, h.operator, false)
	if err != nil {
		t.Fatal(err)
	}
	want := domain.Unlinked{Hub: teamHub, Link: "ada", Apps: []domain.AppID{"ada-notes"}, Sent: 1, Revoked: true}
	if diff := cmp.Diff(want, out); diff != "" {
		t.Errorf("Unlink (-want +got):\n%s", diff)
	}
	if h.team.closed() != 1 || !cmp.Equal(h.team.revoked(), []domain.LinkName{"ada"}) {
		t.Errorf("closed %d sessions, revoked %v", h.team.closed(), h.team.revoked())
	}
	if s := h.state(t); s.State != domain.UpstreamUnlinked || s.Revoked || s.Hub != "" {
		t.Errorf("state after unlinking = %+v", s)
	}
	// An event now stays here.
	h.publishEvent(t, `{"n":2}`)
	if s := h.state(t); s.Waiting != 0 {
		t.Errorf("waiting after unlinking = %d", s.Waiting)
	}
}

func TestUpstreamUnlinkForced(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()
	h.link(t)
	h.team.fail("forward", &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{Code: domain.UpstreamTimeout, Detail: "Can't reach hub.team.dev: no answer in 10s"}})
	h.publishEvent(t, `{"n":1}`)
	h.publishEvent(t, `{"n":2}`)

	out, err := h.upstream.Unlink(ctx, h.operator, true)
	if err != nil {
		t.Fatal(err)
	}
	want := domain.Unlinked{Hub: teamHub, Link: "ada", Apps: []domain.AppID{"ada-notes"}, Dropped: 2, Forced: true}
	if diff := cmp.Diff(want, out); diff != "" {
		t.Errorf("Unlink --force (-want +got):\n%s", diff)
	}
	if len(h.team.revoked()) != 0 {
		t.Errorf("a forced unlink reached the team hub: %v", h.team.revoked())
	}
}

func TestUpstreamRelaysCalls(t *testing.T) {
	t.Parallel()
	h := newUpstreamHub(t)
	ctx := t.Context()
	h.link(t)
	relay := h.team.relayFor("ada-notes")

	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		body := `{"jsonrpc":"2.0","id":"` + string(req.ID) + `","result":{"id":"n_1"}}`
		return domain.Answer{HTTPStatus: 200, Body: []byte(body), Result: []byte(`{"id":"n_1"}`)}, nil
	})
	req := domain.CallRequest{ID: "call_team_1", Action: "create_note", Params: []byte(`{}`), Meta: domain.CallMeta{Rule: "r", Event: "evt_1", Attempt: 2}}
	frame, send := relay(ctx, req)
	if !send || string(frame) != `{"jsonrpc":"2.0","id":"call_team_1","result":{"id":"n_1"}}` {
		t.Errorf("relay = %s, %t, want the app's answer", frame, send)
	}
	sent := h.caller.requests()
	if len(sent) != 1 || sent[0].App != "notes" || sent[0].ID != "call_team_1" || sent[0].Meta.Attempt != 2 {
		t.Errorf("the local call = %+v, want notes with the team hub's id and attempt", sent)
	}
	// An action the app doesn't have wasn't delivered.
	frame, send = relay(ctx, domain.CallRequest{ID: "call_team_2", Action: "nope", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}})
	var answer struct {
		Error struct {
			Code int `json:"code"`
			Data struct {
				Outcome string `json:"outcome"`
			} `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(frame, &answer); err != nil || !send || answer.Error.Code != domain.RelayNotDelivered || answer.Error.Data.Outcome != "refused" {
		t.Errorf("relay of an unknown action = %s, %t", frame, send)
	}
	// Once notes isn't shared, its calls aren't delivered.
	if _, err := h.upstream.Set(ctx, h.operator, domain.UpstreamRequest{Hub: teamHub, Apps: []domain.AppID{}}); err != nil {
		t.Logf("Set with no apps: %v", err)
	}
	if _, err := h.upstream.Unlink(ctx, h.operator, true); err != nil {
		t.Fatal(err)
	}
	frame, _ = relay(ctx, domain.CallRequest{ID: "call_team_3", Action: "create_note", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}})
	if !strings.Contains(string(frame), `"reason":"not_shared"`) || len(h.caller.requests()) != 1 {
		t.Errorf("relay once not shared = %s", frame)
	}
}

// forwarded is an event the fake team hub took.
type forwarded struct {
	App     domain.AppID
	Message string
	Key     string
}

// fakeTeam is the team hub, as core.UpstreamClient.
type fakeTeam struct {
	mu        sync.Mutex
	fails     map[string]error
	once      map[string]error
	gotCodes  []string
	manifests []string
	events    []forwarded
	sessions  []*fakeSession
	revokes   []domain.LinkName
}

func newFakeTeam() *fakeTeam {
	return &fakeTeam{fails: map[string]error{}, once: map[string]error{}}
}

// fail makes every call of method fail with err; nil ends it.
func (f *fakeTeam) fail(method string, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fails[method] = err
}

func (f *fakeTeam) failOnce(method string, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.once[method] = err
}

// failing returns the error method fails with now. f.mu is held.
func (f *fakeTeam) failing(method string) error {
	if err, ok := f.once[method]; ok {
		delete(f.once, method)
		return err
	}
	return f.fails[method]
}

func (f *fakeTeam) Link(_ context.Context, _, code string) (core.UpstreamCredential, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.failing("link"); err != nil {
		return core.UpstreamCredential{}, err
	}
	f.gotCodes = append(f.gotCodes, code)
	return core.UpstreamCredential{Secret: domain.Secret("kpl_hub_" + strings.Repeat("ab", 32)), Link: "ada", Token: "tok_00000000000000a1"}, nil
}

func (f *fakeTeam) Publish(_ context.Context, _ string, _ domain.Secret, manifest []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.failing("publish"); err != nil {
		return err
	}
	f.manifests = append(f.manifests, string(manifest))
	return nil
}

func (f *fakeTeam) Forward(_ context.Context, _ string, _ domain.Secret, app domain.AppID, message []byte, key string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.failing("forward"); err != nil {
		return err
	}
	f.events = append(f.events, forwarded{App: app, Message: string(message), Key: key})
	return nil
}

func (f *fakeTeam) Revoke(_ context.Context, _ string, _ domain.Secret, link domain.LinkName) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.failing("revoke"); err != nil {
		return err
	}
	f.revokes = append(f.revokes, link)
	return nil
}

func (f *fakeTeam) Open(_ context.Context, _ string, _ domain.Secret, app domain.AppID, relay core.Relay) (core.UpstreamSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.failing("open"); err != nil {
		return nil, err
	}
	s := &fakeSession{app: app, relay: relay, done: make(chan struct{})}
	f.sessions = append(f.sessions, s)
	return s, nil
}

func (f *fakeTeam) codes() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.gotCodes)
}

func (f *fakeTeam) published() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.manifests)
}

func (f *fakeTeam) forwarded() []forwarded {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.events)
}

func (f *fakeTeam) revoked() []domain.LinkName {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.revokes)
}

// opened lists the apps of every session opened, in order.
func (f *fakeTeam) opened() []domain.AppID {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]domain.AppID, len(f.sessions))
	for i, s := range f.sessions {
		out[i] = s.app
	}
	return out
}

// closed counts the sessions closed from the local side.
func (f *fakeTeam) closed() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, s := range f.sessions {
		if s.closedHere() {
			n++
		}
	}
	return n
}

// drop ends app's open session from the team's side with err.
func (f *fakeTeam) drop(app domain.AppID, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.sessions {
		if s.app == app {
			s.end(err, false)
		}
	}
}

// relayFor returns the relay of app's last session.
func (f *fakeTeam) relayFor(app domain.AppID) core.Relay {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := len(f.sessions) - 1; i >= 0; i-- {
		if f.sessions[i].app == app {
			return f.sessions[i].relay
		}
	}
	return nil
}

type fakeSession struct {
	app   domain.AppID
	relay core.Relay
	done  chan struct{}

	mu   sync.Mutex
	err  error
	here bool
	over bool
}

func (s *fakeSession) end(err error, here bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.over {
		return
	}
	s.err, s.here, s.over = err, here, true
	close(s.done)
}

func (s *fakeSession) closedHere() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.here
}

func (s *fakeSession) Done() <-chan struct{} { return s.done }

func (s *fakeSession) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

func (s *fakeSession) Close(context.Context) { s.end(nil, true) }
