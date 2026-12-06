package domain

import (
	"encoding/json"
	"fmt"
	"time"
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
	AuditByApp      AuditActor = "app"
	AuditByHub      AuditActor = "hub"
)

// AuditAction is what an audit entry records, as a dotted name. Each action
// shapes its own Detail.
type AuditAction string

// The actions. BORG-411 adds the others.
const (
	AuditRulesApplied    AuditAction = "rules.applied"
	AuditRulesRolledBack AuditAction = "rules.rolled_back"
)

// AuditEntry is one entry of the audit log. Entries are only ever added
// (ADR-0017 §7).
type AuditEntry struct {
	ID    AuditID
	At    time.Time
	Actor AuditActor
	// Token is the id of the credential the actor used; empty for the hub.
	Token TokenID
	// App is the app, for an app actor.
	App    AppID
	Action AuditAction
	// Detail is a JSON object shaped by the action.
	Detail []byte
}

// NewRulesAuditEntry is the entry of an apply or a rollback that stored
// plan's revision. restores is the revision a rollback restored, and nil
// for an apply. who must be the operator or an app.
func NewRulesAuditEntry(id AuditID, who Principal, plan RulePlan, commit string, restores *int) (AuditEntry, error) {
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
	doc, err := json.Marshal(detail)
	if err != nil {
		return AuditEntry{}, fmt.Errorf("encode the audit detail: %w", err)
	}
	e := AuditEntry{ID: id, At: plan.AppliedAt, Token: who.Token, Action: AuditRulesApplied, Detail: doc}
	if restores != nil {
		e.Action = AuditRulesRolledBack
	}
	switch who.Kind {
	case PrincipalOperator:
		e.Actor = AuditByOperator
	case PrincipalApp:
		e.Actor, e.App = AuditByApp, who.App
	default:
		return AuditEntry{}, fmt.Errorf("audit: %w", &ForbiddenError{})
	}
	return e, nil
}
