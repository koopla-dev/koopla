package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The response bodies of ADR-0005 §7, ADR-0008 §3–4 and ADR-0012 §1, §3.
// Each is a definition in spec/hub-api.schema.json; the golden tests pin
// them and check each one against the schema.

type appList struct {
	Apps []appBody `json:"apps"`
}

type appBody struct {
	App string `json:"app"`
	// Group is the current manifest's, left out when it has none.
	Group       string          `json:"group,omitempty"`
	FirstSeenAt string          `json:"firstSeenAt"`
	Transport   transportBody   `json:"transport"`
	Presence    presenceBody    `json:"presence"`
	Current     manifestSummary `json:"current"`
	// Contract is left out until the app has changed version once.
	Contract *appContractBody `json:"contract,omitempty"`
}

// appContractBody is the check of an app's current version (ADR-0022 §9).
type appContractBody struct {
	Version  string   `json:"version"`
	Against  string   `json:"against"`
	Breaking int      `json:"breaking"`
	Paused   []string `json:"paused"`
}

type transportBody struct {
	Kind string `json:"kind"`
	URL  string `json:"url,omitempty"`
}

type presenceBody struct {
	Status     string `json:"status"` // "online" or "offline"
	LastSeenAt string `json:"lastSeenAt"`
}

type manifestList struct {
	Manifests []manifestSummary `json:"manifests"`
}

type manifestSummary struct {
	App         string `json:"app"`
	Version     string `json:"version"`
	Digest      string `json:"digest"`
	PublishedAt string `json:"publishedAt"`
	Actions     int    `json:"actions"`
	Events      int    `json:"events"`
}

type manifestDetail struct {
	manifestSummary
	// Manifest is the canonical document, sent as it is stored.
	Manifest json.RawMessage `json:"manifest"`
}

type hubBody struct {
	Name    string     `json:"name"`
	Version string     `json:"version"`
	Health  healthBody `json:"health"`
	You     youBody    `json:"you"`
}

// youBody is who is asking: the operator, which acts as an owner, or a
// member.
type youBody struct {
	Kind   string      `json:"kind"`
	Role   string      `json:"role"`
	Member *memberBody `json:"member"`
}

type healthBody struct {
	Status string      `json:"status"` // "ok" or "degraded"
	Checks []checkBody `json:"checks"`
}

type checkBody struct {
	Name   string `json:"name"`
	Status string `json:"status"` // "ok" or "failing"
	Detail string `json:"detail,omitempty"`
	Since  string `json:"since,omitempty"`
}

// callKeyList is the body of GET /api/v1/call-keys (ADR-0009 §8).
type callKeyList struct {
	Keys []callKeyBody `json:"keys"`
}

type callKeyBody struct {
	// PublicKey is "whpk_" and the base64 of the Ed25519 public key.
	PublicKey string `json:"publicKey"`
	CreatedAt string `json:"createdAt"`
}

// The bodies of ADR-0010 §9.

type eventReceipt struct {
	ID         string `json:"id"`
	ReceivedAt string `json:"receivedAt"`
}

type rulePlanBody struct {
	BasedOn int `json:"basedOn"`
	// Revision is set by an apply only, and AppliedAt when the hub then
	// has a rule set.
	Revision  *int              `json:"revision,omitempty"`
	AppliedAt *string           `json:"appliedAt,omitempty"`
	Rules     []plannedRuleBody `json:"rules"`
}

type plannedRuleBody struct {
	Rule   string `json:"rule"`
	Change string `json:"change"`
	// The check is left out for a removed rule.
	From      string   `json:"from,omitempty"`
	To        string   `json:"to,omitempty"`
	Fields    []string `json:"fields,omitzero"`
	Unchecked []string `json:"unchecked,omitzero"`
	// The activity is left out for an added rule. LastRanAt is null for a
	// rule that never ran.
	LastRanAt json.RawMessage `json:"lastRanAt,omitempty"`
	Queued    *int            `json:"queued,omitempty"`
	Held      *int            `json:"held,omitempty"`
	// Paused, Resumes and Pinned are sent only when set (ADR-0022 §8).
	// Problems replace the check for an unchanged paused rule that fails it.
	Paused   bool           `json:"paused,omitempty"`
	PausedBy []pausedByBody `json:"pausedBy,omitempty"`
	Resumes  bool           `json:"resumes,omitempty"`
	Pinned   []string       `json:"pinned,omitempty"`
	Problems []problemItem  `json:"problems,omitempty"`
}

// pausedByBody is one pause that keeps a planned rule paused: a contract
// one names the app and the version that broke the rule.
type pausedByBody struct {
	Cause   string `json:"cause"`
	App     string `json:"app,omitempty"`
	Version string `json:"version,omitempty"`
}

type ruleSetBody struct {
	Revision  int              `json:"revision"`
	AppliedAt *string          `json:"appliedAt"`
	Commit    string           `json:"commit"`
	Rules     []activeRuleBody `json:"rules"`
}

type activeRuleBody struct {
	Rule       string          `json:"rule"`
	On         string          `json:"on"`
	Call       string          `json:"call"`
	Source     string          `json:"source"`
	Digest     string          `json:"digest"`
	Definition json.RawMessage `json:"definition"`
}

// rulePlan is the body of a plan, or of an apply when applied is set.
func rulePlan(p domain.RulePlan, applied bool) rulePlanBody {
	out := rulePlanBody{BasedOn: p.BasedOn, Rules: make([]plannedRuleBody, 0, len(p.Rules))}
	if applied {
		out.Revision = &p.Revision
		out.AppliedAt = optionalTimestamp(p.AppliedAt)
	}
	for _, r := range p.Rules {
		body := plannedRuleBody{Rule: string(r.ID), Change: string(r.Change), Paused: r.Paused, Resumes: r.Resumes}
		for _, p := range r.PausedBy {
			by := pausedByBody{Cause: string(p.Cause)}
			if p.Cause == domain.PauseContract {
				by.App, by.Version = string(p.App), p.Broken.String()
			}
			body.PausedBy = append(body.PausedBy, by)
		}
		switch {
		case len(r.Problems) > 0:
			body.Problems = problemItems(r.Problems)
		case r.Change != domain.RuleRemoved:
			body.From = r.Check.From.String()
			body.To = r.Check.To.String()
			// Empty lists are sent, so only a removed rule lacks them.
			body.Fields = append([]string{}, r.Check.Fields...)
			body.Unchecked = append([]string{}, r.Check.Unchecked...)
			for _, app := range r.Pinned {
				body.Pinned = append(body.Pinned, string(app))
			}
		}
		if a := r.Activity; a != nil {
			body.LastRanAt, body.Queued, body.Held = json.RawMessage("null"), &a.Queued, &a.Held
			if !a.LastRanAt.IsZero() {
				body.LastRanAt = json.RawMessage(`"` + timestamp(a.LastRanAt) + `"`)
			}
		}
		out.Rules = append(out.Rules, body)
	}
	return out
}

func ruleSet(s domain.RuleSetRecord) (ruleSetBody, error) {
	out := ruleSetBody{Revision: s.Revision, Commit: s.Commit, Rules: make([]activeRuleBody, 0, len(s.Rules))}
	if s.Revision > 0 {
		out.AppliedAt = optionalTimestamp(s.AppliedAt)
	}
	for _, r := range s.Rules {
		var addresses struct {
			On   string `json:"on"`
			Call string `json:"call"`
		}
		if err := json.Unmarshal(r.Document, &addresses); err != nil {
			return ruleSetBody{}, fmt.Errorf("decode rule %s: %w", r.ID, err)
		}
		out.Rules = append(out.Rules, activeRuleBody{
			Rule: string(r.ID), On: addresses.On, Call: addresses.Call,
			Source: r.Source, Digest: r.Digest, Definition: r.Definition(),
		})
	}
	return out, nil
}

func optionalTimestamp(t time.Time) *string {
	if t.IsZero() {
		return nil
	}
	s := timestamp(t)
	return &s
}

// trafficBody is the body of GET /api/v1/traffic (ADR-0012 §1).
type trafficBody struct {
	At    string            `json:"at"`
	Hub   hubTrafficBody    `json:"hub"`
	Apps  []appTrafficBody  `json:"apps"`
	Rules []ruleTrafficBody `json:"rules"`
}

type hubTrafficBody struct {
	CallsPerMinute float64    `json:"callsPerMinute"`
	LastHour       seriesBody `json:"lastHour"`
}

type appTrafficBody struct {
	App            string     `json:"app"`
	CallsPerMinute float64    `json:"callsPerMinute"`
	LastHour       seriesBody `json:"lastHour"`
	FailingCalls   int        `json:"failingCalls"`
	// LastFailure and LastCallAt are null when there is none.
	LastFailure *callFailureBody `json:"lastFailure"`
	LastCallAt  *string          `json:"lastCallAt"`
}

type ruleTrafficBody struct {
	Rule           string  `json:"rule"`
	CallsPerMinute float64 `json:"callsPerMinute"`
	// LastCall is null when the rule has no calls in the log.
	LastCall *ruleCallBody `json:"lastCall"`
}

type ruleCallBody struct {
	Outcome string `json:"outcome"`
	At      string `json:"at"`
	// DurationMs is null when nothing was sent.
	DurationMs *int64 `json:"durationMs"`
	Retrying   bool   `json:"retrying"`
}

type seriesBody struct {
	BucketSeconds int   `json:"bucketSeconds"`
	Counts        []int `json:"counts"`
}

type callFailureBody struct {
	Action  string `json:"action"`
	Outcome string `json:"outcome"`
	At      string `json:"at"`
}

// The messages of GET /api/v1/stream.

type hubMessage struct {
	Type string  `json:"type"` // "hub"
	Hub  hubBody `json:"hub"`
}

type invalidateMessage struct {
	Type   string   `json:"type"` // "invalidate"
	Topics []string `json:"topics"`
}

func hub(name, version string, h core.Health, you youBody) hubBody {
	status := "ok"
	if h.Degraded() {
		status = "degraded"
	}
	checks := make([]checkBody, 0, len(h.Checks))
	for _, c := range h.Checks {
		body := checkBody{Name: c.Name, Status: "ok"}
		if c.Failing {
			body.Status, body.Detail, body.Since = "failing", c.Detail, timestamp(c.Since)
		}
		checks = append(checks, body)
	}
	return hubBody{Name: name, Version: version, Health: healthBody{Status: status, Checks: checks}, You: you}
}

func app(s core.AppStatus) appBody {
	presence := "offline"
	if s.Online {
		presence = "online"
	}
	out := appBody{
		App:         string(s.App.ID),
		Group:       s.Current.Group,
		FirstSeenAt: timestamp(s.App.FirstSeen),
		Transport:   transportBody{Kind: string(s.Current.Transport.Kind), URL: s.Current.Transport.URL},
		Presence:    presenceBody{Status: presence, LastSeenAt: timestamp(s.App.LastSeen)},
		Current:     summary(s.Current),
	}
	if c := s.Contract; c != nil {
		out.Contract = &appContractBody{
			Version: s.Current.Version.String(), Against: c.Against.String(), Breaking: c.Breaking,
			Paused: ruleIDs(c.Paused),
		}
	}
	return out
}

func traffic(t domain.Traffic) trafficBody {
	out := trafficBody{
		At: timestamp(t.At),
		Hub: hubTrafficBody{
			CallsPerMinute: t.Hub.CallsPerMinute,
			LastHour:       series(t.Hub.LastHour),
		},
		Apps:  make([]appTrafficBody, 0, len(t.Apps)),
		Rules: make([]ruleTrafficBody, 0, len(t.Rules)),
	}
	for _, a := range t.Apps {
		body := appTrafficBody{
			App:            string(a.App),
			CallsPerMinute: a.CallsPerMinute,
			LastHour:       series(a.LastHour),
			FailingCalls:   a.FailingCalls,
		}
		if f := a.LastFailure; f != nil {
			body.LastFailure = &callFailureBody{Action: f.Action, Outcome: string(f.Outcome), At: timestamp(f.StartedAt)}
		}
		if !a.LastCallAt.IsZero() {
			last := timestamp(a.LastCallAt)
			body.LastCallAt = &last
		}
		out.Apps = append(out.Apps, body)
	}
	for _, r := range t.Rules {
		body := ruleTrafficBody{Rule: string(r.Rule), CallsPerMinute: r.CallsPerMinute}
		if c := r.LastCall; c != nil {
			body.LastCall = &ruleCallBody{Outcome: string(c.Outcome), At: timestamp(c.StartedAt), Retrying: r.Retrying}
			if c.Outcome.Attempted() {
				ms := c.Duration.Milliseconds()
				body.LastCall.DurationMs = &ms
			}
		}
		out.Rules = append(out.Rules, body)
	}
	return out
}

func series(s domain.Series) seriesBody {
	return seriesBody{BucketSeconds: int(s.Bucket / time.Second), Counts: s.Counts}
}

func summary(m domain.ManifestRecord) manifestSummary {
	return manifestSummary{
		App:         string(m.App),
		Version:     m.Version.String(),
		Digest:      m.Digest,
		PublishedAt: timestamp(m.PublishedAt),
		Actions:     len(m.Actions),
		Events:      len(m.Events),
	}
}

// timestamp formats a time as RFC 3339 in UTC with milliseconds.
func timestamp(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z07:00")
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	writeBody(w, status, "application/json", body)
}

func writeBody(w http.ResponseWriter, status int, contentType string, body any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	// Keep the stored manifest's bytes as they are: no < for '<'.
	enc.SetEscapeHTML(false)
	if err := enc.Encode(body); err != nil {
		// Every body type here encodes; reaching this is a bug.
		http.Error(w, `{"code":"internal"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(status)
	_, _ = w.Write(buf.Bytes()) // the client went away; nothing left to tell it
}

// The bodies of ADR-0007 §4 and §9. pairingCodeBody is PairingCode,
// tokenList and tokenBody are TokenList and Token, and pairedBody is
// Pairing, in hub-api.schema.json (ADR-0007 §12, ADR-0016 §4).

type pairingCodeBody struct {
	ID string `json:"id"`
	// Code is set only in the response that creates the code.
	Code string `json:"code,omitempty"`
	// Scopes are an app's code's; a link code has Link instead.
	Scopes    []string `json:"scopes,omitempty"`
	Link      string   `json:"link,omitempty"`
	CreatedAt string   `json:"createdAt"`
	ExpiresAt string   `json:"expiresAt"`
	Status    string   `json:"status"` // "active", "used" or "expired"
	// UsedAt, App and TokenID are set once the code is used.
	UsedAt  string `json:"usedAt,omitempty"`
	App     string `json:"app,omitempty"`
	TokenID string `json:"tokenId,omitempty"`
}

type tokenList struct {
	Tokens []tokenBody `json:"tokens"`
}

type tokenBody struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"`
	App       string   `json:"app"`
	Prefix    string   `json:"prefix"`
	Scopes    []string `json:"scopes"`
	CreatedAt string   `json:"createdAt"`
	// LastUsedAt is null until the token authenticates a request.
	LastUsedAt *string `json:"lastUsedAt"`
	// ServerCredential is null when the hub presents none under the token
	// (ADR-0030 §7).
	ServerCredential *serverCredentialBody `json:"serverCredential"`
}

// serverCredentialBody is ServerCredential: never its value.
type serverCredentialBody struct {
	Kind   string `json:"kind"`
	Origin string `json:"origin"`
	SetAt  string `json:"setAt"`
	State  string `json:"state"`
	// grantBody is an oauth grant's members; nil, and absent, for a
	// bearer token.
	*grantBody
}

// grantBody is the members ServerCredential adds for an oauth grant
// (ADR-0034 §8).
type grantBody struct {
	Issuer string `json:"issuer"`
	// ExpiresAt is null when the authorization server didn't say.
	ExpiresAt *string `json:"expiresAt"`
	// RefreshFailure is null when the last refresh worked.
	RefreshFailure *refreshFailureBody `json:"refreshFailure"`
}

// refreshFailureBody is RefreshFailure.
type refreshFailureBody struct {
	At      string `json:"at"`
	Failure string `json:"failure"`
	// Error is the authorization server's error code, for refused.
	Error *string `json:"error"`
}

func serverCredential(c domain.ServerCredentialStatus) *serverCredentialBody {
	out := &serverCredentialBody{Kind: string(c.Kind), Origin: c.Origin, SetAt: timestamp(c.SetAt), State: string(c.State)}
	g := c.Grant
	if g == nil {
		return out
	}
	out.grantBody = &grantBody{Issuer: g.Issuer}
	if !g.ExpiresAt.IsZero() {
		at := timestamp(g.ExpiresAt)
		out.ExpiresAt = &at
	}
	if f := g.Failure; f != nil {
		out.RefreshFailure = &refreshFailureBody{At: timestamp(f.At), Failure: string(f.Failure)}
		if f.Error != "" {
			code := f.Error
			out.RefreshFailure.Error = &code
		}
	}
	return out
}

type pairedBody struct {
	// Secret is the app token, shown only here, and only for a manifest:
	// nothing presents an MCP server's (ADR-0025 §7).
	Secret   string          `json:"secret,omitempty"`
	Token    tokenBody       `json:"token"`
	Manifest manifestSummary `json:"manifest"`
	Hub      pairedHub       `json:"hub"`
	Rules    appRules        `json:"rules"`
	// MCP is the sync that published an MCP server's tools.
	MCP *mcpSyncBody `json:"mcp,omitempty"`
}

// pairedHub names the hub, which an app token can't read otherwise.
type pairedHub struct {
	Name string `json:"name"`
}

type appRules struct {
	Using  int          `json:"using"`
	Paused []pausedRule `json:"paused"`
}

type pausedRule struct {
	Rule     string        `json:"rule"`
	On       string        `json:"on"`
	Call     string        `json:"call"`
	Findings []findingBody `json:"findings"`
}

func pairedResponse(p core.Paired, hubName string) pairedBody {
	out := pairedBody{
		Secret:   p.Secret,
		Token:    token(p.Token),
		Manifest: summary(p.Published.Record),
		Hub:      pairedHub{Name: hubName},
		Rules:    appRulesBody(p.Rules),
	}
	if p.MCP != nil {
		s := mcpSync(*p.MCP)
		out.MCP = &s
	}
	return out
}

func appRulesBody(r domain.AppRules) appRules {
	out := appRules{Using: r.Using, Paused: make([]pausedRule, len(r.Paused))}
	for i, b := range r.Paused {
		out.Paused[i] = pausedRule{
			Rule: string(b.Rule), On: b.On.String(), Call: b.Call.String(), Findings: findings(b.Findings),
		}
	}
	return out
}

// createdTokenBody is CreatedToken: a new CI token, its secret shown only
// here.
type createdTokenBody struct {
	Secret string    `json:"secret"`
	Token  tokenBody `json:"token"`
}

// signInLinkBody is SignInLink: a one-time link's secret, shown only here,
// and when it expires (ADR-0036 §9).
type signInLinkBody struct {
	Secret    string `json:"secret"`
	ExpiresAt string `json:"expiresAt"`
}

// contractCheckBody is ContractCheck (ADR-0021 §2).
type contractCheckBody struct {
	App         string              `json:"app"`
	Version     string              `json:"version"`
	Hub         pairedHub           `json:"hub"`
	Live        *manifestSummary    `json:"live"`
	Publish     string              `json:"publish"`
	NextVersion *string             `json:"nextVersion"`
	Using       int                 `json:"using"`
	Report      compatReportBody    `json:"report"`
	Rules       []contractCheckRule `json:"rules"`
}

type contractCheckRule struct {
	Rule string            `json:"rule"`
	On   string            `json:"on"`
	Call string            `json:"call"`
	Map  map[string]string `json:"map"`
}

func contractCheck(c domain.ContractCheck, hubName string) contractCheckBody {
	body := contractCheckBody{
		App:     string(c.App),
		Version: c.Version.String(),
		Hub:     pairedHub{Name: hubName},
		Publish: string(c.Publish),
		Using:   c.Using,
		Report:  compatReport(c.Report),
		Rules:   make([]contractCheckRule, len(c.Rules)),
	}
	if c.Live != nil {
		live := summary(*c.Live)
		body.Live = &live
	}
	if next := c.NextVersion.String(); next != "" {
		body.NextVersion = &next
	}
	for i, r := range c.Rules {
		body.Rules[i] = contractCheckRule{Rule: string(r.ID), On: r.On.String(), Call: r.Call.String(), Map: r.Entries}
	}
	return body
}

func pairingCode(s core.CodeStatus) pairingCodeBody {
	c := s.Code
	body := pairingCodeBody{
		ID:        string(c.ID),
		Scopes:    scopes(c.Scopes),
		Link:      string(c.Link),
		CreatedAt: timestamp(c.CreatedAt),
		ExpiresAt: timestamp(c.ExpiresAt),
		Status:    string(s.Status),
	}
	if !c.UsedAt.IsZero() {
		body.UsedAt, body.App, body.TokenID = timestamp(c.UsedAt), string(c.App), string(c.Token)
	}
	return body
}

func token(listed core.ListedToken) tokenBody {
	t := listed.Token
	body := tokenBody{
		ID:        string(t.ID),
		Kind:      string(t.Kind),
		App:       string(t.App),
		Prefix:    t.Prefix,
		Scopes:    scopes(t.Scopes),
		CreatedAt: timestamp(t.CreatedAt),
	}
	if !t.LastUsedAt.IsZero() {
		used := timestamp(t.LastUsedAt)
		body.LastUsedAt = &used
	}
	if c := listed.Credential; c != nil {
		body.ServerCredential = serverCredential(*c)
	}
	return body
}

func scopes(in []domain.Scope) []string {
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = string(s)
	}
	return out
}
