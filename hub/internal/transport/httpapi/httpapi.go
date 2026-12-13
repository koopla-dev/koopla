// Package httpapi is the hub's own HTTP API under /api/v1: publish a
// manifest, send a heartbeat, read apps and their manifest versions
// (ADR-0005 §7), pair apps, manage their tokens and sign the dashboard in
// (ADR-0007 §9), check a manifest against the live one and create CI tokens
// (ADR-0021), read the hub's name and health, follow changes on a
// Server-Sent Events stream (ADR-0008 §3, §4), read the keys the hub signs
// its calls with (ADR-0009 §8), publish events, read, plan and apply the
// rule set (ADR-0010 §9), read the apps' traffic (ADR-0012 §1), read the
// Events feed, whose rows also stream as activity messages (ADR-0015),
// preview rules, keep drafts of them and read one rule's revisions
// (ADR-0026), read, verify and export the audit log and set its webhook
// (ADR-0019), pair MCP servers and sync MCP apps' tools (ADR-0025 §8), sign
// the hub in to MCP servers' authorization servers (ADR-0034 §11),
// admit websocket apps' sessions, which transport/websocket then runs
// (ADR-0031 §6), and create the one-time links that sign the dashboard in
// (ADR-0036 §9).
//
// Bodies are JSON with camelCase members, described by hub-api.schema.json
// in spec/. Errors are RFC 9457 problem details with a stable "code".
//
// The package authenticates and never authorises: it turns the request's
// credential into a domain.Principal and hands it to core, whose use cases
// check it (ADR-0007 §6).
package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// maxBody is the largest request body the API reads.
const maxBody = 1 << 20

// sessionCookie holds a dashboard session's secret.
const sessionCookie = "koopla_session"

// defaultKeepAlive is how often an idle stream sends a comment.
const defaultKeepAlive = 15 * time.Second

// defaultReauthenticate is how often an open stream checks that its
// credential still works (ADR-0007 §7: at least every 5 seconds).
const defaultReauthenticate = 5 * time.Second

// Config is what the API serves.
type Config struct {
	Registry  *core.Registry
	Access    *core.Access
	Contracts *core.Contracts
	Events    *core.Events
	Rules     *core.Rules
	Drafts    *core.Drafts
	Traffic   *core.Traffic
	EventLog  *core.EventLog
	Audit     *core.Audit
	Replays   *core.Replays
	// MCP pairs MCP servers and syncs MCP apps (ADR-0025 §8).
	MCP *core.MCP
	// Consents pairs MCP servers, with or without an OAuth sign-in, and
	// runs the sign-ins and their callback (ADR-0034 §11).
	Consents *core.Consents
	// Upstream is the hub's link to a team hub, only with --home (ADR-0035
	// §8). With none, /api/v1/upstream answers not_found.
	Upstream *core.Upstream
	// Sessions admits websocket apps' sessions, and Sockets runs them
	// (ADR-0031 §6). With no Sockets, the socket route answers not_found.
	Sessions *core.Sessions
	Sockets  Sockets
	// Now is the hub's clock, which names the audit export's file. Nil
	// means time.Now.
	Now func() time.Time
	// Feed tells open streams what changed.
	Feed *core.Feed
	// Monitor holds the hub's health.
	Monitor *core.Monitor
	// Name and Version are the hub's, as GET /api/v1/hub reports them.
	Name, Version string
	// KeepAlive is how often an idle stream sends a comment. Zero means 15
	// seconds.
	KeepAlive time.Duration
	// Reauthenticate is how often an open stream checks its credential, and
	// closes once it stops working. Zero means 5 seconds.
	Reauthenticate time.Duration
	Log            *slog.Logger
}

type api struct {
	registry      *core.Registry
	access        *core.Access
	contracts     *core.Contracts
	events        *core.Events
	rules         *core.Rules
	drafts        *core.Drafts
	traffic       *core.Traffic
	eventLog      *core.EventLog
	audit         *core.Audit
	replays       *core.Replays
	mcp           *core.MCP
	consents      *core.Consents
	sessions      *core.Sessions
	sockets       Sockets
	upstream      *core.Upstream
	now           func() time.Time
	feed          *core.Feed
	monitor       *core.Monitor
	name, version string
	keepAlive     time.Duration
	reauth        time.Duration
	log           *slog.Logger
}

// New returns the API's handler. Mount it at "/api/": it answers every path
// under /api/, and unknown ones with a not_found problem once the request is
// authenticated.
//
// The handler refuses cross-origin writes from browsers with a cross_origin
// problem (http.CrossOriginProtection). It never logs a credential or a
// request body.
func New(cfg Config) http.Handler {
	a := &api{
		registry:  cfg.Registry,
		access:    cfg.Access,
		contracts: cfg.Contracts,
		events:    cfg.Events,
		rules:     cfg.Rules,
		drafts:    cfg.Drafts,
		traffic:   cfg.Traffic,
		eventLog:  cfg.EventLog,
		audit:     cfg.Audit,
		replays:   cfg.Replays,
		mcp:       cfg.MCP,
		consents:  cfg.Consents,
		sessions:  cfg.Sessions,
		sockets:   cfg.Sockets,
		upstream:  cfg.Upstream,
		now:       cfg.Now,
		feed:      cfg.Feed,
		monitor:   cfg.Monitor,
		name:      cfg.Name,
		version:   cfg.Version,
		keepAlive: cmp.Or(cfg.KeepAlive, defaultKeepAlive),
		reauth:    cmp.Or(cfg.Reauthenticate, defaultReauthenticate),
		log:       cfg.Log,
	}
	if a.now == nil {
		a.now = time.Now
	}
	mux := http.NewServeMux()

	// The only public routes: the pairing or link code in the body is the
	// credential, and the OAuth state in the callback's query (ADR-0034 §5,
	// ADR-0035 §4). Adding a public route means updating ADR-0007 §6.
	mux.HandleFunc("POST /api/v1/pairings", a.pair)
	mux.HandleFunc("POST /api/v1/links", a.link)
	mux.HandleFunc("GET /api/v1/oauth/callback", a.oauthCallback)
	// Not public, though it authenticates on its own: it takes the operator
	// token, or a sign-in link, which only this route redeems (ADR-0036 §9).
	mux.HandleFunc("POST /api/v1/session", a.signIn)

	mux.Handle("GET /api/v1/hub", a.authenticated(a.hub))
	mux.Handle("GET /api/v1/call-keys", a.authenticated(a.callKeys))
	mux.Handle("GET /api/v1/stream", a.authenticated(a.stream))
	mux.Handle("POST /api/v1/manifests", a.authenticated(a.publish))
	mux.Handle("POST /api/v1/manifests/check", a.authenticated(a.checkManifest))
	mux.Handle("POST /api/v1/apps/{app}/heartbeat", a.authenticated(a.heartbeat))
	mux.Handle("POST /api/v1/apps/{app}/events", a.authenticated(a.publishEvent))
	mux.Handle("GET /api/v1/apps/{app}/socket", a.authenticated(a.socket))
	mux.Handle("GET /api/v1/rules", a.authenticated(a.activeRules))
	mux.Handle("GET /api/v1/rules/revisions", a.authenticated(a.ruleRevisions))
	mux.Handle("GET /api/v1/rules/revisions/{revision}", a.authenticated(a.ruleRevision))
	mux.Handle("POST /api/v1/rules/preview", a.authenticated(a.previewRule))
	mux.Handle("POST /api/v1/rules/plan", a.authenticated(a.planRules))
	mux.Handle("PUT /api/v1/rules", a.authenticated(a.applyRules))
	mux.Handle("GET /api/v1/rules/state", a.authenticated(a.ruleStates))
	mux.Handle("POST /api/v1/rules/{rule}/pause", a.authenticated(a.pauseRule))
	mux.Handle("POST /api/v1/rules/{rule}/resume", a.authenticated(a.resumeRule))
	mux.Handle("PUT /api/v1/rules/{rule}/pins/{app}", a.authenticated(a.pinRule))
	mux.Handle("DELETE /api/v1/rules/{rule}/pins/{app}", a.authenticated(a.unpinRule))
	mux.Handle("GET /api/v1/rule-drafts", a.authenticated(a.ruleDrafts))
	mux.Handle("PUT /api/v1/rule-drafts/{rule}", a.authenticated(a.saveRuleDraft))
	mux.Handle("DELETE /api/v1/rule-drafts/{rule}", a.authenticated(a.discardRuleDraft))
	mux.Handle("GET /api/v1/apps", a.authenticated(a.apps))
	mux.Handle("GET /api/v1/apps/{app}", a.authenticated(a.app))
	mux.Handle("GET /api/v1/apps/{app}/check", a.authenticated(a.appCheck))
	mux.Handle("GET /api/v1/apps/{app}/compare", a.authenticated(a.compareApp))
	mux.Handle("POST /api/v1/apps/{app}/sync", a.authenticated(a.syncApp))
	mux.Handle("GET /api/v1/apps/{app}/manifests", a.authenticated(a.manifests))
	mux.Handle("GET /api/v1/apps/{app}/manifests/{version}", a.authenticated(a.manifest))
	mux.Handle("GET /api/v1/traffic", a.authenticated(a.readTraffic))
	mux.Handle("GET /api/v1/events", a.authenticated(a.listEvents))
	mux.Handle("GET /api/v1/events/{id}", a.authenticated(a.readEvent))
	mux.Handle("GET /api/v1/event-stats", a.authenticated(a.eventStats))
	mux.Handle("POST /api/v1/replays/plan", a.authenticated(a.planReplay))
	mux.Handle("POST /api/v1/replays", a.authenticated(a.startReplay))
	mux.Handle("GET /api/v1/replays/{id}", a.authenticated(a.readReplay))
	mux.Handle("GET /api/v1/audit", a.authenticated(a.listAudit))
	mux.Handle("GET /api/v1/audit/stats", a.authenticated(a.auditStats))
	mux.Handle("GET /api/v1/audit/export", a.authenticated(a.exportAudit))
	mux.Handle("GET /api/v1/audit/verify", a.authenticated(a.verifyAudit))
	mux.Handle("GET /api/v1/audit/webhook", a.authenticated(a.auditWebhook))
	mux.Handle("PUT /api/v1/audit/webhook", a.authenticated(a.setAuditWebhook))
	mux.Handle("POST /api/v1/pairing-codes", a.authenticated(a.createPairingCode))
	mux.Handle("GET /api/v1/pairing-codes/{id}", a.authenticated(a.pairingCode))
	mux.Handle("GET /api/v1/upstream", a.authenticated(a.upstreamState))
	mux.Handle("PUT /api/v1/upstream", a.authenticated(a.setUpstream))
	mux.Handle("DELETE /api/v1/upstream", a.authenticated(a.unlink))
	mux.Handle("GET /api/v1/links", a.authenticated(a.links))
	mux.Handle("DELETE /api/v1/links/{name}", a.authenticated(a.revokeLink))
	mux.Handle("GET /api/v1/tokens", a.authenticated(a.tokens))
	mux.Handle("POST /api/v1/tokens", a.authenticated(a.createToken))
	mux.Handle("DELETE /api/v1/tokens/{id}", a.authenticated(a.revokeToken))
	mux.Handle("PUT /api/v1/tokens/{id}/server-credential", a.authenticated(a.setServerCredential))
	mux.Handle("POST /api/v1/sign-in-links", a.authenticated(a.createSignInLink))
	mux.Handle("POST /api/v1/tokens/{id}/consents", a.authenticated(a.startConsent))
	mux.Handle("GET /api/v1/consents/{id}", a.authenticated(a.readConsent))
	mux.Handle("DELETE /api/v1/session", a.authenticated(a.signOut))
	mux.Handle("/api/", a.authenticated(a.notFound))

	protection := http.NewCrossOriginProtection()
	protection.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeProblem(w, problemCrossOrigin())
	}))
	return protection.Handler(mux)
}

// handler is an endpoint that needs a credential.
type handler func(w http.ResponseWriter, r *http.Request, who domain.Principal)

// authenticated resolves the request's credential to a principal before h
// runs, and answers unauthenticated when it can't.
func (a *api) authenticated(h handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secret, _ := credential(r)
		who, err := a.access.Authenticate(r.Context(), secret)
		if err != nil {
			a.fail(w, r, err)
			return
		}
		h(w, r, who)
	})
}

// credential returns the secret from Authorization: Bearer, or else from the
// session cookie, and whether it came from the cookie. A malformed
// Authorization header yields no secret, never the cookie's.
func credential(r *http.Request) (secret string, fromCookie bool) {
	if header := r.Header.Get("Authorization"); header != "" {
		scheme, value, ok := strings.Cut(header, " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") {
			return "", false
		}
		return strings.TrimSpace(value), false
	}
	if c, err := r.Cookie(sessionCookie); err == nil {
		return c.Value, true
	}
	return "", false
}

func (a *api) publish(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	published, err := a.registry.Publish(r.Context(), who, body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	status := http.StatusOK
	if published.Created {
		status = http.StatusCreated
		w.Header().Set("Location", manifestPath(published.Record.App, published.Record.Version.String()))
	}
	writeJSON(w, status, summary(published.Record))
}

// checkManifest is the dry run of publish: what publishing the body would
// do, with nothing stored (ADR-0021 §1).
func (a *api) checkManifest(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	check, err := a.contracts.Check(r.Context(), who, body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, contractCheck(check, a.name))
}

func (a *api) heartbeat(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if _, ok := a.readBody(w, r); !ok {
		return
	}
	if err := a.registry.Heartbeat(r.Context(), who, domain.AppID(r.PathValue("app"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// publishEvent takes in an event (ADR-0010 §2). 202: the event and its
// deliveries are stored, and no call waits for the answer.
func (a *api) publishEvent(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	var key string
	if values := r.Header.Values("Idempotency-Key"); len(values) > 0 {
		var err error
		if key, err = domain.ParseIdempotencyKey(strings.Join(values, ",")); err != nil {
			a.fail(w, r, err)
			return
		}
	}
	receipt, err := a.events.PublishOnce(r.Context(), who, domain.AppID(r.PathValue("app")), body, key)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, eventReceipt{ID: string(receipt.ID), ReceivedAt: timestamp(receipt.ReceivedAt)})
}

func (a *api) activeRules(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	set, err := a.rules.Active(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body, err := ruleSet(set)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *api) ruleRevision(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	text := r.PathValue("revision")
	revision, err := strconv.Atoi(text)
	if err != nil || revision < 0 || strconv.Itoa(revision) != text {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	set, err := a.rules.Revision(r.Context(), who, revision)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body, err := ruleSet(set)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *api) planRules(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	a.rulePlan(w, r, who, a.rules.Plan, false)
}

func (a *api) applyRules(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	a.rulePlan(w, r, who, a.rules.Apply, true)
}

// rulePlan answers a plan or an apply, which take the same body and answer
// with a RulePlan (ADR-0010 §9).
func (a *api) rulePlan(w http.ResponseWriter, r *http.Request, who domain.Principal,
	use func(context.Context, domain.Principal, domain.RuleSetRequest) (domain.RulePlan, error), applied bool,
) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseRuleSetRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	plan, err := use(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rulePlan(plan, applied))
}

func (a *api) apps(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	apps, err := a.registry.Apps(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := appList{Apps: make([]appBody, 0, len(apps))}
	for _, s := range apps {
		out.Apps = append(out.Apps, app(s))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) app(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	s, err := a.registry.App(r.Context(), who, domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, app(s))
}

func (a *api) manifests(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	records, err := a.registry.Manifests(r.Context(), who, domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := manifestList{Manifests: make([]manifestSummary, 0, len(records))}
	for _, m := range records {
		out.Manifests = append(out.Manifests, summary(m))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) manifest(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	m, err := a.registry.Manifest(r.Context(), who, domain.AppID(r.PathValue("app")), r.PathValue("version"))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, manifestDetail{manifestSummary: summary(m), Manifest: m.Document})
}

func (a *api) readTraffic(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	t, err := a.traffic.Read(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, traffic(t))
}

func (a *api) createPairingCode(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	var req struct {
		Scopes []string `json:"scopes"`
		Link   *string  `json:"link"`
	}
	if !a.readJSON(w, r, &req) {
		return
	}
	var (
		created core.CreatedCode
		err     error
	)
	switch {
	case req.Link != nil && req.Scopes != nil:
		// A link's scopes are fixed (ADR-0035 §4).
		writeProblem(w, newProblem(http.StatusUnprocessableEntity, "scope_invalid",
			"The scope is not valid",
			"A link code grants no scopes: a link may publish its apps' contracts and events and serve their actions, and nothing else. Send link or scopes, not both."))
		return
	case req.Link != nil:
		created, err = a.access.CreateLinkCode(r.Context(), who, *req.Link)
	default:
		created, err = a.access.CreatePairingCode(r.Context(), who, req.Scopes)
	}
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body := pairingCode(core.CodeStatus{Code: created.PairingCode, Status: domain.PairingCodeActive})
	body.Code = created.Code
	w.Header().Set("Location", "/api/v1/pairing-codes/"+url.PathEscape(string(created.PairingCode.ID)))
	writeJSON(w, http.StatusCreated, body)
}

func (a *api) pairingCode(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	s, err := a.access.PairingCode(r.Context(), who, domain.PairingCodeID(r.PathValue("id")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, pairingCode(s))
}

func (a *api) tokens(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	tokens, err := a.access.Tokens(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := tokenList{Tokens: make([]tokenBody, 0, len(tokens))}
	for _, t := range tokens {
		out.Tokens = append(out.Tokens, token(t))
	}
	writeJSON(w, http.StatusOK, out)
}

// createToken creates a CI token (ADR-0021 §3). Its secret is in this
// answer only.
func (a *api) createToken(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseTokenRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	created, err := a.access.CreateToken(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, createdTokenBody{Secret: created.Secret, Token: token(core.ListedToken{Token: created.Token})})
}

func (a *api) revokeToken(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.access.RevokeToken(r.Context(), who, domain.TokenID(r.PathValue("id"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// signIn creates a dashboard session and sets its cookie. A sign-in link in
// Authorization: Bearer is redeemed for it; any other credential is
// authenticated, and must be the operator token (ADR-0007 §9, ADR-0036 §9).
// A link in the cookie is never redeemed.
func (a *api) signIn(w http.ResponseWriter, r *http.Request) {
	secret, fromCookie := credential(r)
	if !fromCookie && domain.IsSignInLink(secret) {
		session, _, err := a.access.SignInWithLink(r.Context(), secret)
		if err != nil {
			a.fail(w, r, err)
			return
		}
		setSessionCookie(w, r, session)
		return
	}
	a.authenticated(func(w http.ResponseWriter, r *http.Request, who domain.Principal) {
		session, _, err := a.access.SignIn(r.Context(), who)
		if err != nil {
			a.fail(w, r, err)
			return
		}
		setSessionCookie(w, r, session)
	}).ServeHTTP(w, r)
}

// setSessionCookie answers 204 with the session's cookie.
func setSessionCookie(w http.ResponseWriter, r *http.Request, secret string) {
	//nolint:gosec // G124: Secure is set when the request came over TLS; the hub serves plain HTTP on loopback by default (ADR-0007 §3)
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    secret,
		Path:     "/",
		MaxAge:   int(domain.SessionLifetime.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		// The hub doesn't terminate TLS itself; when something in front of
		// it does, the cookie is not Secure (BORG-418 decides on TLS).
		Secure: r.TLS != nil,
	})
	w.WriteHeader(http.StatusNoContent)
}

// createSignInLink answers 201 with a new SignInLink (ADR-0036 §9).
func (a *api) createSignInLink(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	secret, expires, err := a.access.CreateSignInLink(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, signInLinkBody{Secret: secret, ExpiresAt: timestamp(expires)})
}

func (a *api) signOut(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.access.SignOut(r.Context(), who); err != nil {
		a.fail(w, r, err)
		return
	}
	if _, fromCookie := credential(r); fromCookie {
		//nolint:gosec // G124: as in signIn, Secure follows the request's TLS
		http.SetCookie(w, &http.Cookie{
			Name:     sessionCookie,
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
			Secure:   r.TLS != nil,
		})
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) hub(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, err := a.hubBody(who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

// hubBody is the hub's name, version and health, which only the operator
// reads.
func (a *api) hubBody(who domain.Principal) (hubBody, error) {
	health, err := a.monitor.Health(who)
	if err != nil {
		return hubBody{}, err
	}
	return hub(a.name, a.version, health), nil
}

// callKeys lists the public keys the hub signs its calls with, for any app
// and the operator (ADR-0009 §8).
func (a *api) callKeys(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	keys, err := a.access.CallKeys(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := callKeyList{Keys: make([]callKeyBody, 0, len(keys))}
	for _, k := range keys {
		out.Keys = append(out.Keys, callKeyBody{PublicKey: k.Key.String(), CreatedAt: timestamp(k.CreatedAt)})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) notFound(w http.ResponseWriter, r *http.Request, _ domain.Principal) {
	writeProblem(w, problemNotFound(r.Method, r.URL.Path))
}

// readBody checks a write's Content-Type and reads its body, up to maxBody.
// It answers the request itself and returns false when it can't be read.
func (a *api) readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	return a.readBodyUpTo(w, r, maxBody)
}

// readBodyUpTo is readBody with a smaller limit.
func (a *api) readBodyUpTo(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, bool) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeProblem(w, problemUnsupportedMediaType())
		return nil, false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		writeProblem(w, problemTooLarge(limit))
		return nil, false
	case err != nil:
		a.fail(w, r, err)
		return nil, false
	}
	return body, true
}

// readJSON reads the body as readBody does and decodes it into v. It answers
// not_json for a body that is not one JSON value of v's shape.
func (a *api) readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	body, ok := a.readBody(w, r)
	if !ok {
		return false
	}
	if err := json.Unmarshal(body, v); err != nil {
		writeProblem(w, problemNotJSON())
		return false
	}
	return true
}

// fail answers with the problem for err. An error the API does not know is
// logged and answered with a bare internal problem. Only the method, path
// and error are logged: never a header or a body, which can hold secrets.
func (a *api) fail(w http.ResponseWriter, r *http.Request, err error) {
	p, known := problemFor(err)
	if !known {
		a.log.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	}
	writeProblem(w, p)
}

func manifestPath(id domain.AppID, version string) string {
	return "/api/v1/apps/" + url.PathEscape(string(id)) + "/manifests/" + url.PathEscape(version)
}
