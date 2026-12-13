package httpapi

import (
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Access is who a route lets in. It restates what the use cases behind the
// route check, so a test can run each route as every kind of caller and fail
// when the two disagree (ADR-0038 §4). `core` still makes the decision.
type Access uint8

// The ways a route lets callers in.
const (
	// AccessPublic needs no credential: the route reads its own, from the
	// body or the query.
	AccessPublic Access = iota + 1
	// AccessPersonal is open to any credential, and acts on that credential
	// only: it signs the caller out.
	AccessPersonal
	// AccessOperator needs the operator token itself.
	AccessOperator
	// AccessCredential is open to the operator, any member and any app.
	AccessCredential
	// AccessAppToken is an app's own socket: its token with the scope, and
	// nobody else, the operator included.
	AccessAppToken
	// AccessApp is an app's own route: its token with the scope the route
	// needs, or an editor or an owner for any app. Viewers get 403.
	AccessApp
	// AccessViewer, AccessEditor and AccessOwner need that role at least, as
	// a member, or the operator.
	AccessViewer
	AccessEditor
	AccessOwner
)

// Role returns the least role the access asks of a member, and whether it
// names one.
func (a Access) Role() (domain.Role, bool) {
	switch a {
	case AccessViewer:
		return domain.RoleViewer, true
	case AccessEditor, AccessApp:
		return domain.RoleEditor, true
	case AccessOwner:
		return domain.RoleOwner, true
	case AccessPublic, AccessPersonal, AccessOperator, AccessCredential, AccessAppToken:
		return "", false
	default:
		return "", false
	}
}

// Route is one route of the API, as the route table declares it.
type Route struct {
	// Pattern is a net/http pattern: the method, a space and the path.
	Pattern string
	Access  Access
}

// route is a Route with the handler that serves it.
type route struct {
	pattern string
	access  Access
	handler func(*api) http.Handler
}

// authed adapts an endpoint that needs a credential.
func authed(h func(*api, http.ResponseWriter, *http.Request, domain.Principal)) func(*api) http.Handler {
	return func(a *api) http.Handler {
		return a.authenticated(func(w http.ResponseWriter, r *http.Request, who domain.Principal) {
			h(a, w, r, who)
		})
	}
}

// open adapts an endpoint that reads its own credential.
func open(h func(*api, http.ResponseWriter, *http.Request)) func(*api) http.Handler {
	return func(a *api) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h(a, w, r) })
	}
}

// routeTable is every route of the API except the catch-all that answers
// not_found, declared once so a test can run each one (ADR-0038 §4). The
// public and personal routes are listed here and nowhere else: adding one
// means updating ADR-0007 §6.
var routeTable = []route{
	// Public: the pairing code in the body is the credential, and the OAuth
	// state in the callback's query (ADR-0034 §5).
	{"POST /api/v1/pairings", AccessPublic, open((*api).pair)},
	// The link code in the body is the credential (ADR-0035 §4).
	{"POST /api/v1/links", AccessPublic, open((*api).link)},
	{"GET /api/v1/oauth/callback", AccessPublic, open((*api).oauthCallback)},
	// Not public, though it authenticates on its own: it takes the operator
	// token, or a sign-in link, which only this route redeems (ADR-0036 §9).
	{"POST /api/v1/session", AccessPersonal, open((*api).signIn)},
	{"DELETE /api/v1/session", AccessPersonal, authed((*api).signOut)},
	// The invite's secret in the bearer header is the credential, as a
	// sign-in link is (ADR-0038 §3).
	{"POST /api/v1/invites/accept", AccessPublic, open((*api).acceptInvite)},

	{"GET /api/v1/hub", AccessViewer, authed((*api).hub)},
	{"GET /api/v1/call-keys", AccessCredential, authed((*api).callKeys)},
	{"GET /api/v1/stream", AccessViewer, authed((*api).stream)},
	{"POST /api/v1/manifests", AccessApp, authed((*api).publish)},
	{"POST /api/v1/manifests/check", AccessApp, authed((*api).checkManifest)},
	{"POST /api/v1/apps/{app}/heartbeat", AccessApp, authed((*api).heartbeat)},
	{"POST /api/v1/apps/{app}/events", AccessApp, authed((*api).publishEvent)},
	{"GET /api/v1/apps/{app}/socket", AccessAppToken, authed((*api).socket)},
	{"GET /api/v1/rules", AccessViewer, authed((*api).activeRules)},
	{"GET /api/v1/rules/revisions", AccessViewer, authed((*api).ruleRevisions)},
	{"GET /api/v1/rules/revisions/{revision}", AccessViewer, authed((*api).ruleRevision)},
	{"POST /api/v1/rules/preview", AccessViewer, authed((*api).previewRule)},
	{"POST /api/v1/rules/plan", AccessEditor, authed((*api).planRules)},
	{"PUT /api/v1/rules", AccessEditor, authed((*api).applyRules)},
	{"GET /api/v1/rules/state", AccessViewer, authed((*api).ruleStates)},
	{"POST /api/v1/rules/{rule}/pause", AccessEditor, authed((*api).pauseRule)},
	{"POST /api/v1/rules/{rule}/resume", AccessEditor, authed((*api).resumeRule)},
	{"PUT /api/v1/rules/{rule}/pins/{app}", AccessEditor, authed((*api).pinRule)},
	{"DELETE /api/v1/rules/{rule}/pins/{app}", AccessEditor, authed((*api).unpinRule)},
	{"GET /api/v1/rule-drafts", AccessViewer, authed((*api).ruleDrafts)},
	{"PUT /api/v1/rule-drafts/{rule}", AccessEditor, authed((*api).saveRuleDraft)},
	{"DELETE /api/v1/rule-drafts/{rule}", AccessEditor, authed((*api).discardRuleDraft)},
	{"GET /api/v1/apps", AccessViewer, authed((*api).apps)},
	{"GET /api/v1/apps/{app}", AccessViewer, authed((*api).app)},
	{"GET /api/v1/apps/{app}/check", AccessViewer, authed((*api).appCheck)},
	{"GET /api/v1/apps/{app}/compare", AccessViewer, authed((*api).compareApp)},
	{"POST /api/v1/apps/{app}/sync", AccessEditor, authed((*api).syncApp)},
	{"GET /api/v1/apps/{app}/manifests", AccessViewer, authed((*api).manifests)},
	{"GET /api/v1/apps/{app}/manifests/{version}", AccessViewer, authed((*api).manifest)},
	{"GET /api/v1/traffic", AccessViewer, authed((*api).readTraffic)},
	{"GET /api/v1/events", AccessViewer, authed((*api).listEvents)},
	{"GET /api/v1/events/{id}", AccessViewer, authed((*api).readEvent)},
	{"GET /api/v1/event-stats", AccessViewer, authed((*api).eventStats)},
	{"POST /api/v1/replays/plan", AccessEditor, authed((*api).planReplay)},
	{"POST /api/v1/replays", AccessEditor, authed((*api).startReplay)},
	{"GET /api/v1/replays/{id}", AccessViewer, authed((*api).readReplay)},
	{"GET /api/v1/audit", AccessViewer, authed((*api).listAudit)},
	{"GET /api/v1/audit/stats", AccessViewer, authed((*api).auditStats)},
	{"GET /api/v1/audit/export", AccessViewer, authed((*api).exportAudit)},
	{"GET /api/v1/audit/verify", AccessViewer, authed((*api).verifyAudit)},
	{"GET /api/v1/audit/webhook", AccessOwner, authed((*api).auditWebhook)},
	{"PUT /api/v1/audit/webhook", AccessOwner, authed((*api).setAuditWebhook)},
	{"POST /api/v1/pairing-codes", AccessEditor, authed((*api).createPairingCode)},
	{"GET /api/v1/pairing-codes/{id}", AccessViewer, authed((*api).pairingCode)},
	{"GET /api/v1/tokens", AccessViewer, authed((*api).tokens)},
	{"POST /api/v1/tokens", AccessEditor, authed((*api).createToken)},
	{"DELETE /api/v1/tokens/{id}", AccessEditor, authed((*api).revokeToken)},
	{"PUT /api/v1/tokens/{id}/server-credential", AccessEditor, authed((*api).setServerCredential)},
	{"POST /api/v1/sign-in-links", AccessOperator, authed((*api).createSignInLink)},
	{"POST /api/v1/tokens/{id}/consents", AccessEditor, authed((*api).startConsent)},
	{"GET /api/v1/consents/{id}", AccessEditor, authed((*api).readConsent)},
	{"GET /api/v1/upstream", AccessViewer, authed((*api).upstreamState)},
	{"PUT /api/v1/upstream", AccessOwner, authed((*api).setUpstream)},
	{"DELETE /api/v1/upstream", AccessOwner, authed((*api).unlink)},
	{"GET /api/v1/links", AccessViewer, authed((*api).links)},
	{"DELETE /api/v1/links/{name}", AccessOwner, authed((*api).revokeLink)},
	{"GET /api/v1/members", AccessViewer, authed((*api).listMembers)},
	{"POST /api/v1/invites", AccessOwner, authed((*api).createInvite)},
	{"DELETE /api/v1/invites/{id}", AccessOwner, authed((*api).revokeInvite)},
	{"PUT /api/v1/members/{id}/role", AccessOwner, authed((*api).setMemberRole)},
	{"DELETE /api/v1/members/{id}", AccessOwner, authed((*api).removeMember)},
	{"POST /api/v1/members/{id}/sign-in-reset", AccessOwner, authed((*api).resetSignIn)},
	{"GET /api/v1/settings", AccessViewer, authed((*api).readSettings)},
	{"PUT /api/v1/settings", AccessOwner, authed((*api).updateSettings)},
	{"GET /api/v1/notifications", AccessViewer, authed((*api).readNotifications)},
	{"PUT /api/v1/notifications/{channel}", AccessOwner, authed((*api).setNotificationChannel)},
}

// Routes lists the API's routes, for tests that run every one.
func Routes() []Route {
	out := make([]Route, len(routeTable))
	for i, r := range routeTable {
		out[i] = Route{Pattern: r.pattern, Access: r.access}
	}
	return out
}
