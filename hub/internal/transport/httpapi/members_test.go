package httpapi_test

import (
	"cmp"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// invited is the part of InviteCreated the tests read.
type invited struct {
	Invite struct {
		ID string `json:"id"`
	} `json:"invite"`
	Link       string `json:"link"`
	Emailed    bool   `json:"emailed"`
	EmailError string `json:"emailError"`
}

// secret is the invite's secret: what follows the # of its link.
func (i invited) secret() string {
	_, secret, _ := strings.Cut(i.Link, "#")
	return secret
}

// invite invites email with role as the operator.
func (e *env) invite(t *testing.T, email, role string) invited {
	t.Helper()
	rec := e.do(post("/api/v1/invites", `{"email":"`+email+`","role":"`+role+`"}`).as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("invite %s: %d %s", email, rec.Code, rec.Body)
	}
	var out invited
	decode(t, rec, &out)
	return out
}

// accepted is the part of InviteAccepted the tests read, with the session.
type accepted struct {
	Secret string `json:"secret"`
	Member struct {
		ID   string `json:"id"`
		Role string `json:"role"`
	} `json:"member"`
	cookie string
}

func (e *env) accept(t *testing.T, invite, body string) accepted {
	t.Helper()
	rec := e.do(request{method: http.MethodPost, path: "/api/v1/invites/accept", contentType: "application/json", body: body, bearer: invite})
	if rec.Code != http.StatusCreated {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body)
	}
	var out accepted
	decode(t, rec, &out)
	if cookies := rec.Result().Cookies(); len(cookies) == 1 {
		out.cookie = cookies[0].Value
	}
	return out
}

// member makes a member with role as the operator would, and returns them.
func (e *env) member(t *testing.T, role string) accepted {
	t.Helper()
	return e.accept(t, e.invite(t, role+"@acme.io", role).secret(), `{"name":"A `+role+`"}`)
}

func TestGoldenMembers(t *testing.T) {
	t.Parallel()

	put := func(path, body string) request {
		r := post(path, body)
		r.method = http.MethodPut
		return r
	}
	accept := func(secret, body string) request {
		r := post("/api/v1/invites/accept", body)
		r.bearer = secret
		return r
	}
	tests := []struct {
		name string
		def  string
		req  func(t *testing.T, e *env) request
	}{
		{"members-empty", "MemberList", func(_ *testing.T, e *env) request { return get("/api/v1/members").as(e.operator) }},
		{"invite-created", "InviteCreated", func(_ *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":"Mira@Acme.io","role":"editor"}`).as(e.operator)
		}},
		{"invite-default-role", "InviteCreated", func(_ *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":"mira@acme.io"}`).as(e.operator)
		}},
		{"invite-invalid-role", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":"mira@acme.io","role":"admin"}`).as(e.operator)
		}},
		{"invite-invalid-email", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":"mira"}`).as(e.operator)
		}},
		{"invite-not-json", "Problem", func(_ *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":`).as(e.operator)
		}},
		{"invite-member-exists", "Problem", func(t *testing.T, e *env) request {
			e.member(t, "editor")
			return post("/api/v1/invites", `{"email":"editor@acme.io"}`).as(e.operator)
		}},
		{"invite-accepted", "InviteAccepted", func(t *testing.T, e *env) request {
			return accept(e.invite(t, "mira@acme.io", "editor").secret(), `{"name":"Mira K."}`)
		}},
		{"invite-accepted-default-name", "InviteAccepted", func(t *testing.T, e *env) request {
			return accept(e.invite(t, "mira@acme.io", "viewer").secret(), "")
		}},
		{"invite-accept-invalid", "Problem", func(_ *testing.T, _ *env) request {
			return accept("kpl_inv_"+strings.Repeat("0", 64), `{}`)
		}},
		{"invite-accept-malformed", "Problem", func(_ *testing.T, _ *env) request { return accept("kpl_op_nope", `{}`) }},
		{"invite-accept-used", "Problem", func(t *testing.T, e *env) request {
			secret := e.invite(t, "mira@acme.io", "editor").secret()
			e.accept(t, secret, `{}`)
			return accept(secret, `{}`)
		}},
		{"invite-accept-expired", "Problem", func(t *testing.T, e *env) request {
			secret := e.invite(t, "mira@acme.io", "editor").secret()
			e.clock.Advance(7*24*time.Hour + time.Second)
			return accept(secret, `{}`)
		}},
		{"invite-accept-revoked", "Problem", func(t *testing.T, e *env) request {
			first := e.invite(t, "mira@acme.io", "editor")
			e.invite(t, "mira@acme.io", "editor") // replaces the first
			return accept(first.secret(), `{}`)
		}},
		{"invite-accept-bad-name", "Problem", func(t *testing.T, e *env) request {
			return accept(e.invite(t, "mira@acme.io", "editor").secret(), `{"name":""}`)
		}},
		{"invite-revoked", "", func(t *testing.T, e *env) request {
			return del("/api/v1/invites/" + e.invite(t, "mira@acme.io", "editor").Invite.ID).as(e.operator)
		}},
		{"invite-revoked-twice", "", func(t *testing.T, e *env) request {
			id := e.invite(t, "mira@acme.io", "editor").Invite.ID
			e.do(del("/api/v1/invites/" + id).as(e.operator))
			return del("/api/v1/invites/" + id).as(e.operator)
		}},
		{"invite-not-found", "Problem", func(_ *testing.T, e *env) request {
			return del("/api/v1/invites/inv_0000000000000000").as(e.operator)
		}},
		{"members-listed", "MemberList", func(t *testing.T, e *env) request {
			e.member(t, "viewer")
			e.member(t, "owner")
			e.invite(t, "pending@acme.io", "editor")
			return get("/api/v1/members").as(e.operator)
		}},
		{"role-changed", "Member", func(t *testing.T, e *env) request {
			m := e.member(t, "viewer")
			return put("/api/v1/members/"+m.Member.ID+"/role", `{"role":"editor"}`).as(e.operator)
		}},
		{"role-unchanged", "Member", func(t *testing.T, e *env) request {
			m := e.member(t, "viewer")
			return put("/api/v1/members/"+m.Member.ID+"/role", `{"role":"viewer"}`).as(e.operator)
		}},
		{"role-invalid", "Problem", func(t *testing.T, e *env) request {
			m := e.member(t, "viewer")
			return put("/api/v1/members/"+m.Member.ID+"/role", `{"role":"admin"}`).as(e.operator)
		}},
		{"role-last-owner", "Problem", func(t *testing.T, e *env) request {
			m := e.member(t, "owner")
			return put("/api/v1/members/"+m.Member.ID+"/role", `{"role":"editor"}`).as(e.operator)
		}},
		{"member-not-found", "Problem", func(_ *testing.T, e *env) request {
			return put("/api/v1/members/mem_0000000000000000/role", `{"role":"editor"}`).as(e.operator)
		}},
		{"member-removed", "", func(t *testing.T, e *env) request {
			return del("/api/v1/members/" + e.member(t, "editor").Member.ID).as(e.operator)
		}},
		{"member-remove-last-owner", "Problem", func(t *testing.T, e *env) request {
			return del("/api/v1/members/" + e.member(t, "owner").Member.ID).as(e.operator)
		}},
		{"sign-in-reset", "InviteCreated", func(t *testing.T, e *env) request {
			return post("/api/v1/members/"+e.member(t, "editor").Member.ID+"/sign-in-reset", "").as(e.operator)
		}},
		{"forbidden-role", "Problem", func(t *testing.T, e *env) request {
			return post("/api/v1/invites", `{"email":"x@acme.io"}`).as(e.member(t, "editor").Secret)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			checkGolden(t, tt.name, tt.def, e.do(tt.req(t, e)))
		})
	}
}

// TestInviteLinkNeverReachesTheLog: the link, and so its secret, is in the
// response of the one request that creates it and nowhere else the hub
// writes (ADR-0038 §3).
func TestInviteLinkNeverReachesTheLog(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	created := e.invite(t, "mira@acme.io", "editor")
	e.accept(t, created.secret(), `{}`)
	if strings.Contains(e.logs.String(), created.secret()) || strings.Contains(e.logs.String(), "kpl_inv_") {
		t.Errorf("the hub's log holds an invite secret:\n%s", e.logs)
	}
}

// TestMemberTokenActsWithItsRole: a member token works as a bearer token
// within the member's role, and a role change, a sign-in reset and a removal
// each take effect on the very next request, through a session too.
func TestMemberTokenActsWithItsRole(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	e.publish(t, notes)
	viewer := e.member(t, "viewer")

	// The bearer token and the session the accept made are the same person.
	for name, r := range map[string]request{
		"the token":   get("/api/v1/apps").as(viewer.Secret),
		"the session": {method: http.MethodGet, path: "/api/v1/apps", cookie: viewer.cookie},
	} {
		if rec := e.do(r); rec.Code != http.StatusOK {
			t.Errorf("a viewer reads apps with %s: %d %s", name, rec.Code, rec.Body)
		}
		if got := problemRole(t, e.do(withBody(r, "/api/v1/rules/plan", `{"basedOn":0,"rules":[]}`))); got != "editor" {
			t.Errorf("a viewer plans rules with %s: forbidden role = %q, want editor", name, got)
		}
	}

	rec := e.do(get("/api/v1/hub").as(viewer.Secret))
	var hub struct {
		You struct {
			Kind   string `json:"kind"`
			Role   string `json:"role"`
			Member struct {
				ID, Email string
			} `json:"member"`
		} `json:"you"`
	}
	decode(t, rec, &hub)
	if hub.You.Kind != "member" || hub.You.Role != "viewer" || hub.You.Member.Email != "viewer@acme.io" {
		t.Errorf("you = %+v, want the viewer", hub.You)
	}

	// A role change takes effect at once.
	if rec := e.do(request{method: http.MethodPut, path: "/api/v1/members/" + viewer.Member.ID + "/role", contentType: "application/json", body: `{"role":"editor"}`, bearer: e.operator}); rec.Code != http.StatusOK {
		t.Fatalf("change the role: %d %s", rec.Code, rec.Body)
	}
	if got := problemRole(t, e.do(withBody(request{cookie: viewer.cookie}, "/api/v1/rules/plan", `{"basedOn":0,"rules":[]}`))); got == "editor" {
		t.Errorf("an editor is still refused the rules plan through the session")
	}

	// A sign-in reset revokes the token, and the session with it.
	rec = e.do(post("/api/v1/members/"+viewer.Member.ID+"/sign-in-reset", "").as(e.operator))
	if rec.Code != http.StatusCreated {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body)
	}
	var reset invited
	decode(t, rec, &reset)
	for name, r := range map[string]request{
		"the token":   get("/api/v1/apps").as(viewer.Secret),
		"the session": {method: http.MethodGet, path: "/api/v1/apps", cookie: viewer.cookie},
	} {
		if rec := e.do(r); rec.Code != http.StatusUnauthorized {
			t.Errorf("after a reset, %s answers %d, want 401", name, rec.Code)
		}
	}
	again := e.accept(t, reset.secret(), "")
	if again.Member.ID != viewer.Member.ID || again.Member.Role != "editor" {
		t.Errorf("signing in again = %+v, want the same member with their role", again.Member)
	}
	if again.Secret == viewer.Secret {
		t.Error("a sign-in reset gave back the old token")
	}
	if rec := e.do(get("/api/v1/apps").as(again.Secret)); rec.Code != http.StatusOK {
		t.Errorf("the new token: %d %s", rec.Code, rec.Body)
	}

	// Removing the member ends everything they hold.
	if rec := e.do(del("/api/v1/members/" + viewer.Member.ID).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", rec.Code, rec.Body)
	}
	for name, r := range map[string]request{
		"the token":   get("/api/v1/apps").as(again.Secret),
		"the session": {method: http.MethodGet, path: "/api/v1/apps", cookie: again.cookie},
	} {
		if rec := e.do(r); rec.Code != http.StatusUnauthorized {
			t.Errorf("after the removal, %s answers %d, want 401", name, rec.Code)
		}
	}
}

// withBody turns r into a POST of body to path, keeping its credential.
func withBody(r request, path, body string) request {
	r.method, r.path, r.contentType, r.body = http.MethodPost, path, "application/json", body
	return r
}

// problemRole is the role a 403 says it needs, or "" when the request wasn't
// refused for one.
func problemRole(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	if rec.Code != http.StatusForbidden {
		return ""
	}
	var p struct {
		Code string `json:"code"`
		Role string `json:"role"`
	}
	decode(t, rec, &p)
	if p.Code != "forbidden" {
		t.Errorf("a 403 with code %q", p.Code)
	}
	return p.Role
}

// TestMembersSignInAndOut: a member signs in with their token, gets a
// session that remembers it, and signing out ends only that session.
func TestMembersSignInAndOut(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	m := e.member(t, "editor")

	rec := e.do(request{method: http.MethodPost, path: "/api/v1/session", bearer: m.Secret})
	cookies := rec.Result().Cookies()
	if rec.Code != http.StatusNoContent || len(cookies) != 1 {
		t.Fatalf("sign in with a member token: %d %s", rec.Code, rec.Body)
	}
	session := cookies[0].Value
	if rec := e.do(request{method: http.MethodGet, path: "/api/v1/hub", cookie: session}); rec.Code != http.StatusOK {
		t.Fatalf("read with the session: %d %s", rec.Code, rec.Body)
	}
	// A session can't extend itself.
	if rec := e.do(request{method: http.MethodPost, path: "/api/v1/session", cookie: session}); rec.Code != http.StatusForbidden {
		t.Errorf("sign in with a session: %d, want 403", rec.Code)
	}
	if rec := e.do(request{method: http.MethodDelete, path: "/api/v1/session", cookie: session}); rec.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", rec.Code, rec.Body)
	}
	if rec := e.do(request{method: http.MethodGet, path: "/api/v1/hub", cookie: session}); rec.Code != http.StatusUnauthorized {
		t.Errorf("read with the signed-out session: %d, want 401", rec.Code)
	}
	if rec := e.do(get("/api/v1/hub").as(m.Secret)); rec.Code != http.StatusOK {
		t.Errorf("the member token after signing out: %d, want 200", rec.Code)
	}
	// An invite is no token.
	invite := e.invite(t, "other@acme.io", "viewer")
	if rec := e.do(get("/api/v1/hub").as(invite.secret())); rec.Code != http.StatusUnauthorized {
		t.Errorf("an invite as a bearer token: %d, want 401", rec.Code)
	}
}

// routeSamples are the requests that reach a route's use case: a route that
// parses its body or query before it asks for the role needs a valid one,
// or a caller of any role is answered 4xx before the role is checked.
var routeSamples = map[string]struct{ path, body string }{
	"GET /api/v1/rules/revisions":               {path: "/api/v1/rules/revisions?rule=a"},
	"GET /api/v1/apps/{app}/compare":            {path: "/api/v1/apps/notes/compare?from=0.1.0&to=0.1.0"},
	"GET /api/v1/audit/stats":                   {path: "/api/v1/audit/stats?since=2026-12-06T00:00:00Z"},
	"POST /api/v1/rules/preview":                {body: `{"rule":{"rule":"a","on":"notes.created","call":"notes.read","map":{}},"sample":"one"}`},
	"POST /api/v1/rules/plan":                   {body: `{"basedOn":0,"rules":[]}`},
	"PUT /api/v1/rules":                         {body: `{"basedOn":0,"rules":[]}`},
	"POST /api/v1/replays/plan":                 {body: `{"select":{"app":"notes"},"against":"original"}`},
	"POST /api/v1/replays":                      {body: `{"select":{"app":"notes"},"against":"original"}`},
	"PUT /api/v1/audit/webhook":                 {body: `{"url":"https://logs.example.com/k","enabled":false}`},
	"POST /api/v1/tokens":                       {body: `{"kind":"ci","app":"notes"}`},
	"PUT /api/v1/tokens/{id}/server-credential": {body: `{"bearer":"abc"}`},
	"POST /api/v1/invites":                      {body: `{"email":"someone@acme.io"}`},
	"PUT /api/v1/settings":                      {body: `{"eventRetentionDays":30}`},
	"PUT /api/v1/notifications/{channel}":       {body: `{"enabled":false,"kinds":[]}`},
	"PUT /api/v1/members/{id}/role":             {body: `{"role":"viewer"}`},
}

// TestRoutesByRole is the routes test of ADR-0038 §12: every route of the
// table, as every kind of caller, answers 403 exactly when the route's access
// says that caller may not use it. Only the refusal is checked: what an
// allowed caller gets depends on the request.
func TestRoutesByRole(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	notes := string(fixture(t, "manifests/valid/minimal.json"))
	e.publish(t, notes)
	code, _ := e.createCode(t)
	callers := map[string]string{
		"operator": e.operator,
		"owner":    e.member(t, "owner").Secret,
		"editor":   e.member(t, "editor").Secret,
		"viewer":   e.member(t, "viewer").Secret,
		"app":      e.pair(t, code, string(fixture(t, "manifests/valid/group.json"))).Secret,
		"ci":       e.createCIToken(t, "notes"),
	}
	people := map[string]bool{"operator": true, "owner": true, "editor": true, "viewer": true}
	allowed := map[httpapi.Access]map[string]bool{
		httpapi.AccessViewer:     people,
		httpapi.AccessEditor:     {"operator": true, "owner": true, "editor": true},
		httpapi.AccessOwner:      {"operator": true, "owner": true},
		httpapi.AccessOperator:   {"operator": true},
		httpapi.AccessCredential: {"operator": true, "owner": true, "editor": true, "viewer": true, "app": true},
		httpapi.AccessAppToken:   {},
		// An app's own route: its token is checked against the scopes and
		// the app, which depend on the request. People who may change the
		// hub pass the role check, and a viewer doesn't.
		httpapi.AccessApp: {"operator": true, "owner": true, "editor": true},
	}
	for _, route := range httpapi.Routes() {
		if route.Access == httpapi.AccessPublic || route.Access == httpapi.AccessPersonal {
			continue // they take no role
		}
		if strings.Contains(route.Pattern, "/api/v1/upstream") {
			continue // only a --home hub serves it: elsewhere it answers not_found
		}
		method, path, _ := strings.Cut(route.Pattern, " ")
		path = routeParam.ReplaceAllString(strings.ReplaceAll(strings.ReplaceAll(path, "{revision}", "1"), "{channel}", "slack"), "notes")
		body := "{}"
		if sample, ok := routeSamples[route.Pattern]; ok {
			path, body = cmp.Or(sample.path, path), cmp.Or(sample.body, body)
		}
		for name, secret := range callers {
			if route.Access == httpapi.AccessApp && (name == "app" || name == "ci") {
				continue // refused by scope or app, not by role
			}
			if route.Access == httpapi.AccessAppToken && name == "app" {
				continue // its own socket needs an upgrade
			}
			req := newRequest(request{method: method, path: path, bearer: secret, contentType: "application/json", body: body})
			if route.Pattern == "GET /api/v1/stream" {
				ctx, cancel := context.WithTimeout(req.Context(), 200*time.Millisecond)
				defer cancel()
				req = req.WithContext(ctx)
			}
			rec := serve(e.handler, req)
			refused := rec.Code == http.StatusForbidden
			if want := !allowed[route.Access][name]; refused != want {
				t.Errorf("%s as %s: status %d, refused = %t, want %t: %s", route.Pattern, name, rec.Code, refused, want, rec.Body)
			}
			// A member refused for their role is told which role it takes.
			if role, ok := route.Access.Role(); ok && refused && route.Access != httpapi.AccessApp && people[name] {
				if got := problemRole(t, rec); got != string(role) {
					t.Errorf("%s as %s: the 403 names the role %q, want %q", route.Pattern, name, got, role)
				}
			}
		}
	}
}
