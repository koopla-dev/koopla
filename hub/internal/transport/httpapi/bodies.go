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
		body := plannedRuleBody{Rule: string(r.ID), Change: string(r.Change)}
		if r.Change != domain.RuleRemoved {
			body.From = r.Check.From.String()
			body.To = r.Check.To.String()
			// Empty lists are sent, so only a removed rule lacks them.
			body.Fields = append([]string{}, r.Check.Fields...)
			body.Unchecked = append([]string{}, r.Check.Unchecked...)
		}
		if a := r.Activity; a != nil {
			body.LastRanAt, body.Queued = json.RawMessage("null"), &a.Queued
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
			Source: r.Source, Digest: r.Digest, Definition: r.Document,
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

func hub(name, version string, h core.Health) hubBody {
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
	return hubBody{Name: name, Version: version, Health: healthBody{Status: status, Checks: checks}}
}

func app(s core.AppStatus) appBody {
	presence := "offline"
	if s.Online {
		presence = "online"
	}
	return appBody{
		App:         string(s.App.ID),
		Group:       s.Current.Group,
		FirstSeenAt: timestamp(s.App.FirstSeen),
		Transport:   transportBody{Kind: string(s.Current.Transport.Kind), URL: s.Current.Transport.URL},
		Presence:    presenceBody{Status: presence, LastSeenAt: timestamp(s.App.LastSeen)},
		Current:     summary(s.Current),
	}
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
	Code      string   `json:"code,omitempty"`
	Scopes    []string `json:"scopes"`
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
}

type pairedBody struct {
	// Secret is the app token, shown only here.
	Secret   string          `json:"secret"`
	Token    tokenBody       `json:"token"`
	Manifest manifestSummary `json:"manifest"`
	Hub      pairedHub       `json:"hub"`
	Rules    appRules        `json:"rules"`
}

// pairedHub names the hub, which an app token can't read otherwise.
type pairedHub struct {
	Name string `json:"name"`
}

type appRules struct {
	Using  int          `json:"using"`
	Broken []brokenRule `json:"broken"`
}

type brokenRule struct {
	Rule     string        `json:"rule"`
	On       string        `json:"on"`
	Call     string        `json:"call"`
	Problems []problemItem `json:"problems"`
}

func pairedResponse(p core.Paired, hubName string) pairedBody {
	rules := appRules{Using: p.Rules.Using, Broken: make([]brokenRule, len(p.Rules.Broken))}
	for i, b := range p.Rules.Broken {
		rules.Broken[i] = brokenRule{
			Rule: string(b.Rule), On: b.On.String(), Call: b.Call.String(), Problems: problemItems(b.Problems),
		}
	}
	return pairedBody{
		Secret:   p.Secret,
		Token:    token(p.Token),
		Manifest: summary(p.Published.Record),
		Hub:      pairedHub{Name: hubName},
		Rules:    rules,
	}
}

// createdTokenBody is CreatedToken: a new CI token, its secret shown only
// here.
type createdTokenBody struct {
	Secret string    `json:"secret"`
	Token  tokenBody `json:"token"`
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

type compatReportBody struct {
	Breaking bool                `json:"breaking"`
	Affected []string            `json:"affected"`
	Findings []compatFindingBody `json:"findings"`
}

type compatFindingBody struct {
	Code   string          `json:"code"`
	Effect string          `json:"effect"`
	At     string          `json:"at"`
	Path   []string        `json:"path"`
	Reason string          `json:"reason"`
	Rules  []compatUseBody `json:"rules"`
}

type compatUseBody struct {
	Rule   string   `json:"rule"`
	Fields []string `json:"fields"`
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
		Report: compatReportBody{
			Breaking: c.Report.Breaking(),
			Affected: c.Report.Affected(),
			Findings: make([]compatFindingBody, len(c.Report.Findings)),
		},
		Rules: make([]contractCheckRule, len(c.Rules)),
	}
	if c.Live != nil {
		live := summary(*c.Live)
		body.Live = &live
	}
	if next := c.NextVersion.String(); next != "" {
		body.NextVersion = &next
	}
	for i, f := range c.Report.Findings {
		uses := make([]compatUseBody, len(f.Rules))
		for j, u := range f.Rules {
			uses[j] = compatUseBody{Rule: u.Rule, Fields: append([]string{}, u.Fields...)}
		}
		body.Report.Findings[i] = compatFindingBody{
			Code: string(f.Code), Effect: string(f.Effect), At: f.At,
			Path: append([]string{}, f.Path...), Reason: f.Reason, Rules: uses,
		}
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
		CreatedAt: timestamp(c.CreatedAt),
		ExpiresAt: timestamp(c.ExpiresAt),
		Status:    string(s.Status),
	}
	if !c.UsedAt.IsZero() {
		body.UsedAt, body.App, body.TokenID = timestamp(c.UsedAt), string(c.App), string(c.Token)
	}
	return body
}

func token(t domain.Token) tokenBody {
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
	return body
}

func scopes(in []domain.Scope) []string {
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = string(s)
	}
	return out
}
