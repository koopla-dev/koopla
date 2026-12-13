package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/compat"
)

// AuditRandomBytes is how many random bytes an audit entry's id holds.
const AuditRandomBytes = EventRandomBytes

// AuditID names one audit entry: "aud_" and a ULID, like an event id, so
// entries sort by time (ADR-0017 §7).
type AuditID string

// NewAuditID makes an audit entry's id from when it happened and random
// bytes.
func NewAuditID(at time.Time, random [AuditRandomBytes]byte) AuditID {
	return AuditID("aud_" + ulid(at, random))
}

// AuditActor is the kind of actor an audit entry names: the People, Apps
// and Hub filters of the Audit artboard.
type AuditActor string

// The actors.
const (
	AuditByOperator AuditActor = "operator"
	AuditByMember   AuditActor = "member"
	AuditByApp      AuditActor = "app"
	AuditByHub      AuditActor = "hub"
	// AuditByLink is a link to a local hub, for its own lifecycle only: as
	// one of its apps it is that app (ADR-0035 §12).
	AuditByLink AuditActor = "link"
)

// AuditActors are the actors, in the Audit page's order.
var AuditActors = []AuditActor{AuditByOperator, AuditByMember, AuditByApp, AuditByHub, AuditByLink}

// AuditAction is what an audit entry records, as <kind>.<verb>. Each action
// shapes its own Detail (ADR-0019 §2).
type AuditAction string

// The actions BORG-411 writes. Later issues add theirs with the same
// pattern: a constant here and a constructor below.
//
//nolint:gosec // G101: action names, not credentials
const (
	AuditRuleApplied          AuditAction = "rule.applied"
	AuditRuleRolledBack       AuditAction = "rule.rolled_back"
	AuditContractPublished    AuditAction = "contract.published"
	AuditAppPaired            AuditAction = "app.paired"
	AuditTokenCodeCreated     AuditAction = "token.code_created"
	AuditTokenCICreated       AuditAction = "token.ci_created"
	AuditTokenRevoked         AuditAction = "token.revoked"
	AuditTokenOperatorCreated AuditAction = "token.operator_created"
	// AuditTokenCredentialSet is a server credential set or replaced for
	// an MCP app's serving token (ADR-0030 §7).
	AuditTokenCredentialSet AuditAction = "token.credential_set"
	// AuditTokenConsentLapsed is an oauth grant whose refresh the
	// authorization server refused, or that had no refresh token when its
	// access token was refused: someone has to sign in again (ADR-0034 §9).
	AuditTokenConsentLapsed AuditAction = "token.consent_lapsed"
	AuditSettingsChanged    AuditAction = "settings.changed"
	// AuditReplayStarted is a replay that started. How it turns out is
	// traffic, not a change, so it has no entry (ADR-0024 §6).
	AuditReplayStarted AuditAction = "replay.started"
	// AuditLinkCreated is a link code exchanged by a local hub, and
	// AuditLinkRevoked a link's tokens revoked (ADR-0035 §12).
	AuditLinkCreated AuditAction = "link.created"
	AuditLinkRevoked AuditAction = "link.revoked"
)

// Kind is the action's first segment: the Audit page's tag and its "kind
// of change" filter. It is never stored apart from the action.
func (a AuditAction) Kind() string {
	kind, _, _ := strings.Cut(string(a), ".")
	return kind
}

// AuditEntry is one entry of the audit log. Entries are only ever added
// (ADR-0017 §7), and each one is chained to the one before (ADR-0019 §3).
// A constructor below builds it unsealed; SealAuditEntry sets Seq, Prev
// and Hash.
type AuditEntry struct {
	// Seq is its place in the chain: 1, 2, 3 and so on, with no gaps.
	Seq int64
	ID  AuditID
	// At is when the change was made, in UTC to the millisecond.
	At    time.Time
	Actor AuditActor
	// Token is the id of the credential the actor used; empty for the hub.
	Token TokenID
	// App is the acting app, for an app actor.
	App AppID
	// Apps is every app the change involves, sorted and without repeats,
	// the acting app included.
	Apps   []AppID
	Action AuditAction
	// Detail is a JSON object shaped by the action: the bytes that are
	// hashed, stored and served, never encoded again.
	Detail []byte
	// Member names the member behind a member entry, when the store reads
	// it. It is not hashed, like Kind.
	Member *AuditMember
	// Prev is the hash of entry Seq − 1, or ZeroHash for entry 1.
	Prev string
	// Hash is AuditHash of the entry.
	Hash string
}

// ReadableDetail returns the entry's detail when it is a JSON object, and
// nil when the stored text no longer is one: the API and the webhook then
// send null, and verify names the entry (ADR-0019 §6).
func (e AuditEntry) ReadableDetail() json.RawMessage {
	detail := bytes.TrimSpace(e.Detail)
	if !json.Valid(detail) || !bytes.HasPrefix(detail, []byte("{")) {
		return nil
	}
	return detail
}

// AuditActor is the actor an entry made by the principal names: the
// operator, a member or an app. The zero Principal and a CI token, which
// change nothing, have none.
func (p Principal) AuditActor() (AuditActor, bool) {
	switch p.Kind {
	case PrincipalOperator:
		return AuditByOperator, true
	case PrincipalMember:
		return AuditByMember, true
	case PrincipalApp:
		return AuditByApp, true
	case PrincipalCI, PrincipalLink:
		return "", false
	default:
		return "", false
	}
}

// newAuditEntry starts an entry made by who at at, with its detail encoded
// once. who is the operator, a member, an app or a link; the hub's own
// entries are built by their constructor.
func newAuditEntry(id AuditID, at time.Time, who Principal, action AuditAction, apps []AppID, detail any) (AuditEntry, error) {
	e := AuditEntry{ID: id, At: auditTime(at), Token: who.Token, Action: action, Apps: sortedApps(apps)}
	switch who.Kind {
	case PrincipalOperator:
		e.Actor = AuditByOperator
	case PrincipalApp:
		e.Actor, e.App = AuditByApp, who.App
		e.Apps = sortedApps(append(e.Apps, who.App))
	case PrincipalMember:
		e.Actor = AuditByMember
	case PrincipalLink:
		e.Actor = AuditByLink
	case PrincipalCI:
		// A CI token only checks contracts, which changes nothing.
		return AuditEntry{}, fmt.Errorf("audit: %w", &ForbiddenError{})
	default:
		return AuditEntry{}, fmt.Errorf("audit: %w", &ForbiddenError{})
	}
	return withDetail(e, detail)
}

func withDetail(e AuditEntry, detail any) (AuditEntry, error) {
	doc, err := json.Marshal(detail)
	if err != nil {
		return AuditEntry{}, fmt.Errorf("encode the audit detail: %w", err)
	}
	e.Detail = doc
	return e, nil
}

// auditTime is t as entries keep it: UTC, to the millisecond.
func auditTime(t time.Time) time.Time {
	return t.UTC().Truncate(time.Millisecond)
}

// sortedApps sorts apps and drops repeats and empty ids. It never returns
// nil, so an entry's Apps encodes as [].
func sortedApps(apps []AppID) []AppID {
	out := slices.DeleteFunc(slices.Clone(apps), func(a AppID) bool { return a == "" })
	slices.Sort(out)
	return append([]AppID{}, slices.Compact(out)...)
}

// NewRulesAuditEntry is the entry of an apply or a rollback that stored
// plan's revision. restores is the revision a rollback restored, and nil
// for an apply. apps are the apps of the rules the plan added, changed or
// removed (RuleSetApps). who must be the operator or an app.
func NewRulesAuditEntry(id AuditID, who Principal, plan RulePlan, commit string, restores *int, apps []AppID) (AuditEntry, error) {
	detail := struct {
		Revision  int      `json:"revision"`
		BasedOn   int      `json:"basedOn"`
		Commit    string   `json:"commit"`
		Restores  *int     `json:"restores,omitempty"`
		Added     []RuleID `json:"added"`
		Changed   []RuleID `json:"changed"`
		Removed   []RuleID `json:"removed"`
		Unchanged int      `json:"unchanged"`
	}{
		Revision: plan.Revision, BasedOn: plan.BasedOn, Commit: commit, Restores: restores,
		Added: []RuleID{}, Changed: []RuleID{}, Removed: []RuleID{},
	}
	for _, r := range plan.Rules {
		switch r.Change {
		case RuleAdded:
			detail.Added = append(detail.Added, r.ID)
		case RuleChanged:
			detail.Changed = append(detail.Changed, r.ID)
		case RuleRemoved:
			detail.Removed = append(detail.Removed, r.ID)
		case RuleUnchanged:
			detail.Unchanged++
		}
	}
	action := AuditRuleApplied
	if restores != nil {
		action = AuditRuleRolledBack
	}
	return newAuditEntry(id, plan.AppliedAt, who, action, apps, detail)
}

// RuleSetApps returns the apps a plan's changes involve: the on and call
// apps of every rule it adds or changes, from next, and of every rule it
// removes, from active.
func RuleSetApps(plan RulePlan, active, next []RuleRecord) ([]AppID, error) {
	byID := func(rules []RuleRecord) map[RuleID]RuleRecord {
		out := make(map[RuleID]RuleRecord, len(rules))
		for _, r := range rules {
			out[r.ID] = r
		}
		return out
	}
	before, after := byID(active), byID(next)
	var apps []AppID
	for _, p := range plan.Rules {
		var r RuleRecord
		switch p.Change {
		case RuleAdded, RuleChanged:
			r = after[p.ID]
		case RuleRemoved:
			r = before[p.ID]
		case RuleUnchanged:
			continue
		}
		on, call, err := r.Apps()
		if err != nil {
			return nil, err
		}
		apps = append(apps, on, call)
	}
	return sortedApps(apps), nil
}

// AuditFindings is how many breaking findings a contract.published entry
// lists (ADR-0022 §9).
const AuditFindings = 20

// NewContractPublishedAuditEntry is the entry of a publish that stored a
// new version of app's manifest. previous is the version it had before,
// or nil for its first, and report compares the two: breaking counts its
// breaking findings, and findings lists the first AuditFindings of them.
// who is the operator or the app itself, or nil for the hub, which publishes
// an MCP app's tools as it syncs them (ADR-0025 §5).
func NewContractPublishedAuditEntry(id AuditID, at time.Time, who *Principal, app AppID, version Version, previous *Version,
	report CompatReport,
) (AuditEntry, error) {
	type finding struct {
		At     string   `json:"at"`
		Path   []string `json:"path"`
		Code   string   `json:"code"`
		Reason string   `json:"reason"`
	}
	detail := struct {
		Version  string    `json:"version"`
		Previous *string   `json:"previous"`
		Breaking int       `json:"breaking"`
		Findings []finding `json:"findings"`
	}{Version: version.String(), Breaking: BreakingCount(report), Findings: []finding{}}
	if previous != nil {
		p := previous.String()
		detail.Previous = &p
	}
	for _, f := range report.Findings {
		if f.Effect != compat.Breaking || len(detail.Findings) == AuditFindings {
			continue
		}
		detail.Findings = append(detail.Findings, finding{At: f.At, Path: append([]string{}, f.Path...), Code: string(f.Code), Reason: f.Reason})
	}
	return hubOrWho(id, at, who, AuditContractPublished, []AppID{app}, detail)
}

// NewAppPairedAuditEntry is the entry of a pairing: the app, acting with
// the token it was just given, spent code.
func NewAppPairedAuditEntry(id AuditID, at time.Time, token Token, code PairingCodeID) (AuditEntry, error) {
	detail := struct {
		Code   PairingCodeID `json:"code"`
		Token  TokenID       `json:"token"`
		Scopes []Scope       `json:"scopes"`
	}{Code: code, Token: token.ID, Scopes: append([]Scope{}, token.Scopes...)}
	return newAuditEntry(id, at, token.Principal(), AuditAppPaired, nil, detail)
}

// NewCodeCreatedAuditEntry is the entry of a new pairing code. It names
// the code by id: its text is a secret. A link code has the link's name in
// place of scopes (ADR-0035 §12).
func NewCodeCreatedAuditEntry(id AuditID, who Principal, code PairingCode) (AuditEntry, error) {
	if code.Link != "" {
		detail := struct {
			Code      PairingCodeID `json:"code"`
			Link      LinkName      `json:"link"`
			ExpiresAt string        `json:"expiresAt"`
		}{Code: code.ID, Link: code.Link, ExpiresAt: FormatAuditTime(code.ExpiresAt)}
		return newAuditEntry(id, code.CreatedAt, who, AuditTokenCodeCreated, nil, detail)
	}
	detail := struct {
		Code      PairingCodeID `json:"code"`
		Scopes    []Scope       `json:"scopes"`
		ExpiresAt string        `json:"expiresAt"`
	}{Code: code.ID, Scopes: append([]Scope{}, code.Scopes...), ExpiresAt: FormatAuditTime(code.ExpiresAt)}
	return newAuditEntry(id, code.CreatedAt, who, AuditTokenCodeCreated, nil, detail)
}

// NewLinkCreatedAuditEntry is the entry of a link code exchanged by a local
// hub: the link, acting with the token it was just given, spent code and
// replaced the link's older active tokens (ADR-0035 §12).
func NewLinkCreatedAuditEntry(id AuditID, token Token, code PairingCodeID, replaced []TokenID) (AuditEntry, error) {
	detail := struct {
		Link     LinkName      `json:"link"`
		Code     PairingCodeID `json:"code"`
		Token    TokenID       `json:"token"`
		Prefix   string        `json:"prefix"`
		Replaced []TokenID     `json:"replaced"`
	}{Link: token.Link, Code: code, Token: token.ID, Prefix: token.Prefix, Replaced: append([]TokenID{}, replaced...)}
	return newAuditEntry(id, token.CreatedAt, token.Principal(), AuditLinkCreated, nil, detail)
}

// NewLinkRevokedAuditEntry is the entry of a link's tokens revoked, by the
// operator or by the link itself as it unlinks. apps are the link's apps on
// the hub (ADR-0035 §12).
func NewLinkRevokedAuditEntry(id AuditID, at time.Time, who Principal, link LinkName, tokens []TokenID, apps []AppID) (AuditEntry, error) {
	detail := struct {
		Link   LinkName  `json:"link"`
		Tokens []TokenID `json:"tokens"`
	}{Link: link, Tokens: append([]TokenID{}, tokens...)}
	return newAuditEntry(id, at, who, AuditLinkRevoked, apps, detail)
}

// NewCICreatedAuditEntry is the entry of a new CI token, which it names by
// id and prefix (ADR-0021 §3).
func NewCICreatedAuditEntry(id AuditID, who Principal, token Token) (AuditEntry, error) {
	detail := struct {
		App    AppID   `json:"app"`
		Token  TokenID `json:"token"`
		Prefix string  `json:"prefix"`
	}{App: token.App, Token: token.ID, Prefix: token.Prefix}
	return newAuditEntry(id, token.CreatedAt, who, AuditTokenCICreated, []AppID{token.App}, detail)
}

// NewTokenRevokedAuditEntry is the entry of revoking an app or CI token,
// which it names by id and prefix. credential is the kind of the server
// credential the revoke deleted with it, "" for none (ADR-0030 §5).
func NewTokenRevokedAuditEntry(id AuditID, at time.Time, who Principal, token Token, credential CredentialKind) (AuditEntry, error) {
	detail := struct {
		Token            TokenID        `json:"token"`
		Prefix           string         `json:"prefix"`
		ServerCredential CredentialKind `json:"serverCredential,omitempty"`
	}{Token: token.ID, Prefix: token.Prefix, ServerCredential: credential}
	return newAuditEntry(id, at, who, AuditTokenRevoked, []AppID{token.App}, detail)
}

// NewCredentialSetAuditEntry is the entry of a server credential set for a
// serving token, which it names by id and prefix, with the credential's
// kind and origin, and an oauth grant's issuer, never its value (ADR-0030
// §7, §10, ADR-0034 §14).
func NewCredentialSetAuditEntry(id AuditID, who Principal, token Token, c SealedCredential) (AuditEntry, error) {
	detail := struct {
		Token  TokenID        `json:"token"`
		Prefix string         `json:"prefix"`
		Kind   CredentialKind `json:"kind"`
		Origin string         `json:"origin"`
		Issuer string         `json:"issuer,omitempty"`
	}{Token: token.ID, Prefix: token.Prefix, Kind: c.Kind, Origin: c.Origin}
	if c.Grant != nil {
		detail.Issuer = c.Grant.Issuer
	}
	return newAuditEntry(id, c.SetAt, who, AuditTokenCredentialSet, []AppID{token.App}, detail)
}

// NewConsentLapsedAuditEntry is the hub's entry of an oauth grant that
// needs someone to sign in again, after failure (ADR-0034 §9). It names the
// token by id and prefix, with the grant's issuer, how the refresh failed
// and the authorization server's error code, null for none.
func NewConsentLapsedAuditEntry(id AuditID, token Token, issuer string, failure RefreshFailure) (AuditEntry, error) {
	detail := struct {
		Token   TokenID            `json:"token"`
		Prefix  string             `json:"prefix"`
		Issuer  string             `json:"issuer"`
		Failure RefreshFailureKind `json:"failure"`
		Error   *string            `json:"error"`
	}{Token: token.ID, Prefix: token.Prefix, Issuer: issuer, Failure: failure.Failure}
	if failure.Error != "" {
		detail.Error = &failure.Error
	}
	return withDetail(AuditEntry{
		ID: id, At: auditTime(failure.At), Actor: AuditByHub, Action: AuditTokenConsentLapsed, Apps: []AppID{token.App},
	}, detail)
}

// OperatorTokenReason is why the hub created an operator token.
type OperatorTokenReason string

// The reasons.
const (
	OperatorTokenFirstStart OperatorTokenReason = "first_start"
	OperatorTokenReset      OperatorTokenReason = "reset"
)

// NewOperatorCreatedAuditEntry is the hub's entry of a new operator token:
// on its first start, or by --reset-operator-token, which revoked
// sessionsRevoked sessions with the old token. Nobody holds a credential
// then, so the hub is the actor.
func NewOperatorCreatedAuditEntry(id AuditID, token Token, reason OperatorTokenReason, sessionsRevoked int) (AuditEntry, error) {
	detail := struct {
		Token           TokenID             `json:"token"`
		Reason          OperatorTokenReason `json:"reason"`
		SessionsRevoked int                 `json:"sessionsRevoked"`
	}{Token: token.ID, Reason: reason, SessionsRevoked: sessionsRevoked}
	return withDetail(AuditEntry{
		ID: id, At: auditTime(token.CreatedAt), Actor: AuditByHub, Action: AuditTokenOperatorCreated, Apps: []AppID{},
	}, detail)
}

// AuditWebhookSetting names the webhook's settings in a settings.changed
// entry.
const AuditWebhookSetting = "audit.webhook"

// NewWebhookChangedAuditEntry is the entry of a change to the audit
// webhook's settings. It records whether it was enabled and the URL's
// origin only: a path or query often holds a key (ADR-0019 §8).
func NewWebhookChangedAuditEntry(id AuditID, at time.Time, who Principal, before, after AuditWebhook) (AuditEntry, error) {
	type side struct {
		Enabled bool    `json:"enabled"`
		URL     *string `json:"url"`
	}
	sideOf := func(w AuditWebhook) side {
		s := side{Enabled: w.Enabled}
		if w.URL != "" {
			o := URLOrigin(w.URL)
			s.URL = &o
		}
		return s
	}
	detail := struct {
		Setting string `json:"setting"`
		Before  side   `json:"before"`
		After   side   `json:"after"`
	}{Setting: AuditWebhookSetting, Before: sideOf(before), After: sideOf(after)}
	return newAuditEntry(id, at, who, AuditSettingsChanged, nil, detail)
}

// NewReplayAuditEntry is the entry of replay r, which took calls. apps are
// the apps the replayed calls call; the detail counts the replayed calls by
// action and the skipped ones, and holds the selection as it was sent.
func NewReplayAuditEntry(id AuditID, who Principal, r ReplayRecord, calls []ReplayItem) (AuditEntry, error) {
	sel, err := EncodeReplaySelection(r.Select)
	if err != nil {
		return AuditEntry{}, err
	}
	detail := struct {
		Replay  ReplayID        `json:"replay"`
		Against Against         `json:"against"`
		Select  json.RawMessage `json:"select"`
		Count   int             `json:"count"`
		Skipped int             `json:"skipped"`
		Actions map[string]int  `json:"actions"`
	}{Replay: r.ID, Against: r.Against, Select: sel, Count: r.Count, Actions: map[string]int{}}
	var apps []AppID
	for _, c := range calls {
		if c.Skip != nil {
			detail.Skipped++
			continue
		}
		apps = append(apps, c.App)
		detail.Actions[ActionAddress{App: c.App, Action: c.Action}.String()]++
	}
	return newAuditEntry(id, r.At, who, AuditReplayStarted, apps, detail)
}

// FormatAuditTime formats t as the audit log does everywhere: RFC 3339 in
// UTC with milliseconds, such as 2026-12-07T10:12:03.114Z.
func FormatAuditTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

// The actions of pausing, resuming and pinning rules (ADR-0022 §9).
const (
	AuditRulePaused   AuditAction = "rule.paused"
	AuditRuleResumed  AuditAction = "rule.resumed"
	AuditRulePinned   AuditAction = "rule.pinned"
	AuditRuleUnpinned AuditAction = "rule.unpinned"
)

// ResumeCause says why rules resumed.
type ResumeCause string

// The causes of a resume.
const (
	// ResumeRestored means the app published a version the rules work with.
	ResumeRestored ResumeCause = "restored"
	// ResumeChanged means an apply changed the rules.
	ResumeChanged ResumeCause = "changed"
	// ResumePinned means the rule was pinned at the app that paused it.
	ResumePinned ResumeCause = "pinned"
	// ResumeManual means someone resumed the rule.
	ResumeManual ResumeCause = "manual"
)

// UnpinCause says why a pin ended.
type UnpinCause string

// The causes of an unpin.
const (
	// UnpinDeleted means someone deleted the pin.
	UnpinDeleted UnpinCause = "deleted"
	// UnpinCompatible means the app's current version works for the rule
	// again, or is the pinned one.
	UnpinCompatible UnpinCause = "compatible"
	// UnpinChanged means an apply changed the rule.
	UnpinChanged UnpinCause = "changed"
	// UnpinRemoved means an apply removed the rule.
	UnpinRemoved UnpinCause = "removed"
)

// RuleApps names the apps of each rule an audit entry about rules involves,
// so its Apps can list them (ADR-0019 §2).
type RuleApps map[RuleID][]AppID

func (a RuleApps) of(rules ...RuleID) []AppID {
	var out []AppID
	for _, r := range rules {
		out = append(out, a[r]...)
	}
	return out
}

// hubOrWho starts an entry made by who, or by the hub when who is the zero
// Principal.
func hubOrWho(id AuditID, at time.Time, who *Principal, action AuditAction, apps []AppID, detail any) (AuditEntry, error) {
	if who == nil {
		return withDetail(AuditEntry{ID: id, At: auditTime(at), Actor: AuditByHub, Action: action, Apps: sortedApps(apps)}, detail)
	}
	return newAuditEntry(id, at, *who, action, apps, detail)
}

// NewContractPausedAuditEntry is the hub's entry of the rules a new version
// of app paused: version broke them, compared with against. One publish
// that pauses several rules writes one entry naming them all.
func NewContractPausedAuditEntry(id AuditID, at time.Time, rules []RuleID, app AppID, version, against Version, apps RuleApps) (AuditEntry, error) {
	detail := struct {
		Rules   []RuleID   `json:"rules"`
		Cause   PauseCause `json:"cause"`
		App     AppID      `json:"app"`
		Version string     `json:"version"`
		Against string     `json:"against"`
	}{Rules: sortedRules(rules), Cause: PauseContract, App: app, Version: version.String(), Against: against.String()}
	return hubOrWho(id, at, nil, AuditRulePaused, append(apps.of(rules...), app), detail)
}

// NewManualPausedAuditEntry is the entry of someone pausing a rule.
func NewManualPausedAuditEntry(id AuditID, at time.Time, who Principal, rule RuleID, apps RuleApps) (AuditEntry, error) {
	detail := struct {
		Rules []RuleID   `json:"rules"`
		Cause PauseCause `json:"cause"`
	}{Rules: []RuleID{rule}, Cause: PauseManual}
	return newAuditEntry(id, at, who, AuditRulePaused, apps.of(rule), detail)
}

// NewResumedAuditEntry is the entry of rules resuming, which released
// released paused deliveries. who is nil when the hub resumed them, as
// when an app restored what they use.
func NewResumedAuditEntry(id AuditID, at time.Time, who *Principal, rules []RuleID, cause ResumeCause, released int, apps RuleApps) (AuditEntry, error) {
	detail := struct {
		Rules    []RuleID    `json:"rules"`
		Cause    ResumeCause `json:"cause"`
		Released int         `json:"released"`
	}{Rules: sortedRules(rules), Cause: cause, Released: released}
	return hubOrWho(id, at, who, AuditRuleResumed, apps.of(rules...), detail)
}

// NewPinnedAuditEntry is the entry of someone pinning a rule to a version
// of app, in place of previous, or nil when it wasn't pinned there.
func NewPinnedAuditEntry(id AuditID, at time.Time, who Principal, pin RulePin, previous *Version, apps RuleApps) (AuditEntry, error) {
	detail := struct {
		Rule     RuleID  `json:"rule"`
		App      AppID   `json:"app"`
		Version  string  `json:"version"`
		Previous *string `json:"previous"`
	}{Rule: pin.Rule, App: pin.App, Version: pin.Version.String()}
	if previous != nil {
		p := previous.String()
		detail.Previous = &p
	}
	return newAuditEntry(id, at, who, AuditRulePinned, append(apps.of(pin.Rule), pin.App), detail)
}

// NewUnpinnedAuditEntry is the entry of a pin ending. who is nil when the
// hub ended it.
func NewUnpinnedAuditEntry(id AuditID, at time.Time, who *Principal, pin RulePin, cause UnpinCause, apps RuleApps) (AuditEntry, error) {
	detail := struct {
		Rule    RuleID     `json:"rule"`
		App     AppID      `json:"app"`
		Version string     `json:"version"`
		Cause   UnpinCause `json:"cause"`
	}{Rule: pin.Rule, App: pin.App, Version: pin.Version.String(), Cause: cause}
	return hubOrWho(id, at, who, AuditRuleUnpinned, append(apps.of(pin.Rule), pin.App), detail)
}

func sortedRules(rules []RuleID) []RuleID {
	out := slices.Clone(rules)
	slices.Sort(out)
	return append([]RuleID{}, slices.Compact(out)...)
}
