package domain

import (
	"encoding/json"
	"fmt"
	"time"
)

// RuleAt is one rule as one revision of the set holds it.
type RuleAt struct {
	Source string
	Digest string
}

// RuleRevision is a revision of the rule set that added, changed or removed
// one rule (ADR-0023 §6). Source and Digest are empty when it was removed.
type RuleRevision struct {
	Revision  int
	AppliedAt time.Time
	Commit    string
	Change    RuleChange
	RuleAt
}

// DefaultRuleRevisions and MaxRuleRevisions bound a read of one rule's
// revisions.
const (
	DefaultRuleRevisions = 20
	MaxRuleRevisions     = 100
)

// RuleChangeBetween says how a rule changed from one revision to the next,
// given what each held of it, nil for nothing. ok is false when it didn't
// change: a rule is changed when its digest or its source differs, as
// ClassifyRules decides.
func RuleChangeBetween(prev, cur *RuleAt) (change RuleChange, ok bool) {
	switch {
	case prev == nil && cur == nil:
		return "", false
	case prev == nil:
		return RuleAdded, true
	case cur == nil:
		return RuleRemoved, true
	case *prev != *cur:
		return RuleChanged, true
	default:
		return RuleUnchanged, false
	}
}

// RuleRevisionsQuery asks for the revisions that changed one rule, newest
// first.
type RuleRevisionsQuery struct {
	Rule RuleID
	// Limit is from 1 to MaxRuleRevisions.
	Limit int
}

// ParseRuleRevisionsQuery checks a query, as a JSON object with one member
// per parameter, against RuleRevisionsQuery in hub-api.schema.json. It
// returns an *InvalidQueryError for a query that breaks it.
func ParseRuleRevisionsQuery(doc []byte) (RuleRevisionsQuery, error) {
	if err := checkQuery("RuleRevisionsQuery", doc); err != nil {
		return RuleRevisionsQuery{}, err
	}
	var d struct {
		Rule  string `json:"rule"`
		Limit *int   `json:"limit"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return RuleRevisionsQuery{}, fmt.Errorf("decode the query: %w", err)
	}
	q := RuleRevisionsQuery{Rule: RuleID(d.Rule), Limit: DefaultRuleRevisions}
	if d.Limit != nil {
		q.Limit = *d.Limit
	}
	return q, nil
}
