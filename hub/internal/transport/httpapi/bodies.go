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

// The response bodies of ADR-0005 §7 and ADR-0008 §3–4. Each is a definition
// in spec/hub-api.schema.json; the golden tests pin them and check each one
// against the schema.

type appList struct {
	Apps []appBody `json:"apps"`
}

type appBody struct {
	App       string          `json:"app"`
	Transport transportBody   `json:"transport"`
	Presence  presenceBody    `json:"presence"`
	Current   manifestSummary `json:"current"`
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
	// The rest is left out for a removed rule.
	From      string   `json:"from,omitempty"`
	To        string   `json:"to,omitempty"`
	Fields    []string `json:"fields,omitzero"`
	Unchecked []string `json:"unchecked,omitzero"`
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
		App:       string(s.App.ID),
		Transport: transportBody{Kind: string(s.Current.Transport.Kind), URL: s.Current.Transport.URL},
		Presence:  presenceBody{Status: presence, LastSeenAt: timestamp(s.App.LastSeen)},
		Current:   summary(s.Current),
	}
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

// The bodies of ADR-0007 §4 and §9. pairingCodeBody is PairingCode, and
// tokenList and tokenBody are TokenList and Token, in hub-api.schema.json
// (BORG-438). BORG-401 moves the pairing exchange's body into spec/
// (ADR-0007 §12).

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
