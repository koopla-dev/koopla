package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestGoldenUpstream pins GET, PUT and DELETE /api/v1/upstream (ADR-0035
// §8) on a hub with notes published and a fake team hub.
func TestGoldenUpstream(t *testing.T) {
	t.Parallel()

	unreachable := &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{
		Code: domain.UpstreamUnreachable, Detail: "Can't reach hub.team.dev: no such host",
	}}
	tests := []struct {
		name, def string
		req       func(t *testing.T, e *upstreamEnv) request
	}{
		{"upstream-unlinked", "Upstream", func(_ *testing.T, _ *upstreamEnv) request {
			return get("/api/v1/upstream")
		}},
		{"upstream-set", "Upstream", func(_ *testing.T, _ *upstreamEnv) request {
			return put("/api/v1/upstream", link)
		}},
		{"upstream-linked", "Upstream", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			e.upstream.Pass(t.Context())
			e.clock.Advance(time.Minute)
			return get("/api/v1/upstream")
		}},
		{"upstream-reconnecting", "Upstream", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			e.team.setErr("publish", unreachable)
			e.upstream.Pass(t.Context())
			return get("/api/v1/upstream")
		}},
		{"upstream-revoked", "Upstream", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			e.team.setErr("publish", &domain.UpstreamProblemError{Hub: "https://hub.team.dev", Status: 401, Code: "unauthenticated"})
			e.upstream.Pass(t.Context())
			e.clock.Advance(time.Hour)
			return get("/api/v1/upstream")
		}},
		{"upstream-request-invalid", "Problem", func(_ *testing.T, _ *upstreamEnv) request {
			return put("/api/v1/upstream", `{"hub":"http://hub.team.dev","code":"KPL-7Q4-M2X","apps":["notes","nope"]}`)
		}},
		{"upstream-request-schema", "Problem", func(_ *testing.T, _ *upstreamEnv) request {
			return put("/api/v1/upstream", `{"hub":"https://hub.team.dev","apps":[]}`)
		}},
		{"upstream-not-json", "Problem", func(_ *testing.T, _ *upstreamEnv) request {
			return put("/api/v1/upstream", `{"hub":`)
		}},
		{"upstream-not-linked", "Problem", func(_ *testing.T, _ *upstreamEnv) request {
			return put("/api/v1/upstream", `{"hub":"https://hub.team.dev","apps":["notes"]}`)
		}},
		{"upstream-exists", "Problem", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			return put("/api/v1/upstream", `{"hub":"https://other.team.dev","code":"KPL-7Q4-M2X","apps":["notes"]}`)
		}},
		{"upstream-unreachable", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", unreachable)
			return put("/api/v1/upstream", link)
		}},
		{"upstream-unsupported", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", domain.ErrUpstreamUnsupported)
			return put("/api/v1/upstream", link)
		}},
		{"upstream-code-used", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", &domain.UpstreamProblemError{
				Hub: "https://hub.team.dev", Status: 410, Code: "pairing_code_used", Detail: "A code works once. Create a new one in the hub's Settings.",
			})
			return put("/api/v1/upstream", link)
		}},
		{"upstream-code-wrong-kind", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", &domain.UpstreamProblemError{
				Hub: "https://hub.team.dev", Status: 400, Code: "pairing_code_invalid", Reason: "wrong_kind",
				Detail: "This is a pairing code for an app. Linking takes a link code, made with koopla links code. The code isn't spent.",
			})
			return put("/api/v1/upstream", link)
		}},
		{"upstream-too-many-attempts", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", &domain.UpstreamProblemError{
				Hub: "https://hub.team.dev", Status: 429, Code: "too_many_attempts", Detail: "Try again in 2 seconds.", RetryAfter: 1500 * time.Millisecond,
			})
			return put("/api/v1/upstream", link)
		}},
		{"upstream-team-refused", "Problem", func(_ *testing.T, e *upstreamEnv) request {
			e.team.setErr("link", &domain.UpstreamProblemError{Hub: "https://hub.team.dev", Status: 403, Code: "cross_origin", Detail: "No."})
			return put("/api/v1/upstream", link)
		}},
		{"upstream-unlink", "UpstreamUnlinked", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			return del("/api/v1/upstream")
		}},
		{"upstream-unlink-forced", "UpstreamUnlinked", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			return del("/api/v1/upstream?force=true")
		}},
		{"upstream-unlink-unreachable", "Problem", func(t *testing.T, e *upstreamEnv) request {
			e.link(t)
			e.team.setErr("revoke", unreachable)
			return del("/api/v1/upstream")
		}},
		{"upstream-unlink-nothing", "UpstreamUnlinked", func(_ *testing.T, _ *upstreamEnv) request {
			return del("/api/v1/upstream")
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newUpstreamEnv(t)
			checkGolden(t, tt.name, tt.def, e.do(tt.req(t, e).as(e.operator)))
		})
	}
}

// TestUpstreamNeedsHome checks that a hub without --home has no upstream,
// and that only its operator reads one.
func TestUpstreamNeedsHome(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	for _, r := range []request{get("/api/v1/upstream"), put("/api/v1/upstream", `{}`), del("/api/v1/upstream")} {
		if rec := e.do(r.as(e.operator)); rec.Code != http.StatusNotFound || problemCode(t, rec) != "not_found" {
			t.Errorf("%s %s without --home: %d %s, want 404 not_found", r.method, r.path, rec.Code, rec.Body)
		}
	}
	h := newUpstreamEnv(t)
	code, _ := h.createCode(t)
	app := h.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret
	for _, r := range []request{get("/api/v1/upstream"), put("/api/v1/upstream", `{}`), del("/api/v1/upstream")} {
		if rec := h.do(r.as(app)); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s as an app: %d %s, want 403", r.method, r.path, rec.Code, rec.Body)
		}
	}
}

type upstreamEnv struct {
	*env
	team     *fakeTeam
	upstream *core.Upstream
}

func newUpstreamEnv(t *testing.T) *upstreamEnv {
	t.Helper()
	u := &upstreamEnv{team: &fakeTeam{errs: map[string]error{}}}
	u.env = buildEnv(t, nil, func(store core.Store, calls *core.Calls, feed *core.Feed, now func() time.Time) *core.Upstream {
		u.upstream = core.NewUpstream(core.UpstreamOptions{
			Store: store, Calls: calls, Feed: feed, Client: u.team, Key: testSealingKey, Now: now,
			Random: streamRandom(9), Jitter: func() float64 { return 1 },
		})
		return u.upstream
	})
	u.publish(t, `{"koopla":"0.1","app":"notes","version":"0.1.0","transport":{"kind":"websocket"}}`)
	return u
}

// link is the request that links notes to the fake team hub as ada.
const link = `{"hub":"https://hub.team.dev","code":"KPL-7Q4-M2X","apps":["notes"]}`

func (e *upstreamEnv) link(t *testing.T) {
	t.Helper()
	if rec := e.do(put("/api/v1/upstream", link).as(e.operator)); rec.Code != http.StatusOK {
		t.Fatalf("link: %d %s", rec.Code, rec.Body)
	}
}

// fakeTeam is the team hub as core.UpstreamClient: it takes everything,
// except what setErr makes fail.
type fakeTeam struct {
	mu   sync.Mutex
	errs map[string]error
}

func (f *fakeTeam) setErr(method string, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.errs[method] = err
}

func (f *fakeTeam) err(method string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.errs[method]
}

func (f *fakeTeam) Link(context.Context, string, string) (core.UpstreamCredential, error) {
	if err := f.err("link"); err != nil {
		return core.UpstreamCredential{}, err
	}
	return core.UpstreamCredential{Secret: domain.Secret("kpl_hub_" + strings.Repeat("0", 64)), Link: "ada", Token: "tok_00000000000000a1"}, nil
}

func (f *fakeTeam) Publish(context.Context, string, domain.Secret, []byte) error {
	return f.err("publish")
}

func (f *fakeTeam) Forward(context.Context, string, domain.Secret, domain.AppID, []byte, string) error {
	return f.err("forward")
}

func (f *fakeTeam) Revoke(context.Context, string, domain.Secret, domain.LinkName) error {
	return f.err("revoke")
}

func (f *fakeTeam) Open(context.Context, string, domain.Secret, domain.AppID, core.Relay) (core.UpstreamSession, error) {
	return nil, f.err("open")
}
