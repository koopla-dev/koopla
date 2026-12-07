package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The hub's own codes for drafts (ADR-0023 §8). Only a draft can break
// them, and drafts exist only on the hub.
const (
	// CodeRuleMismatch means a draft's rule isn't the id in its path.
	CodeRuleMismatch validate.Code = "rule_mismatch"
	// CodeDraftUnchanged means a draft equals the active rule, so it has
	// nothing to export.
	CodeDraftUnchanged validate.Code = "draft_unchanged"
)

// MaxRuleDrafts is the most drafts a hub holds (ADR-0023 §2).
const MaxRuleDrafts = 1000

// RuleDraft is one rule the operator saved from the dashboard: an edit of an
// active rule, or a new rule (ADR-0023 §2). It runs nothing until it reaches
// git and an apply lands it. There is at most one per rule id.
type RuleDraft struct {
	Rule RuleID
	// Source is the file it exports to.
	Source string
	// Base is the digest of the active rule it was edited from, or empty
	// for a new rule.
	Base string
	// Digest is the digest of the rule's canonical form, as for an applied
	// rule.
	Digest string
	// Document is the rule as the dashboard sent it, compacted, with its
	// key order kept.
	Document []byte
	SavedAt  time.Time
	// SavedBy is the token id that saved it: the operator in v0.1.
	SavedBy TokenID
}

// StaleAgainst reports whether the draft is out of date, given the digest
// of the active rule with its id, or "" when the active set has none: the
// rule changed or was removed in git since the draft was saved, or, for a
// new rule, git now has its id.
func (d RuleDraft) StaleAgainst(active string) bool { return active != d.Base }

// Lands reports whether an active rule with digest lands the draft: an
// apply that brings exactly the draft's change.
func (d RuleDraft) Lands(digest string) bool { return d.Digest == digest }

// ParseRuleDraft checks the body of PUT /api/v1/rule-drafts/{id} against
// RuleDraftRequest in hub-api.schema.json, then its rule as ParseRule does.
// Problems point into the body: /source, /base, /rule/map/billTo, and
// rule_mismatch at /rule/rule when the rule's id isn't id. It returns the
// draft saved at at by who, an *InvalidRulesError, or an error matching
// ErrRulesNotJSON.
//
// Whether the draft equals the active rule, and whether its base is still
// the active one, are the caller's to check, in the transaction that saves
// it.
func ParseRuleDraft(id RuleID, doc []byte, at time.Time, who TokenID) (RuleDraft, error) {
	if err := validate.HubAPI("RuleDraftRequest", doc); err != nil {
		return RuleDraft{}, plainSource(doc, requestError("the draft", err))
	}
	var d struct {
		Source string          `json:"source"`
		Base   *string         `json:"base"`
		Rule   json.RawMessage `json:"rule"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return RuleDraft{}, fmt.Errorf("decode the draft: %w", err)
	}
	r, err := ParseRule(d.Source, d.Rule)
	var invalid *InvalidRuleError
	switch {
	case errors.As(err, &invalid):
		return RuleDraft{}, &InvalidRulesError{Problems: invalid.At("/rule")}
	case err != nil:
		return RuleDraft{}, err
	}
	if r.ID != id {
		return RuleDraft{}, &InvalidRulesError{Problems: []validate.Problem{{
			Code: CodeRuleMismatch, At: "/rule/rule",
			Message: fmt.Sprintf("the draft is saved as %q, and its rule is %q", id, r.ID),
		}}}
	}
	out := RuleDraft{Rule: id, Source: d.Source, Digest: r.Digest, Document: r.Sent, SavedAt: at, SavedBy: who}
	if d.Base != nil {
		out.Base = *d.Base
	}
	return out, nil
}

// sourceMessage is what a source that breaks RuleDraftRequest's pattern
// is told, in place of the pattern itself.
const sourceMessage = "the file must be a path inside the repository with / separators, " +
	"no empty, . or .. folder, ending in .yaml, .yml or .json"

// plainSource gives a problem at /source a message for people when the
// source breaks the pattern, rather than the validator's, which quotes the
// regular expression.
func plainSource(doc []byte, err error) error {
	var invalid *InvalidRulesError
	if !errors.As(err, &invalid) {
		return err
	}
	var d struct {
		Source any `json:"source"`
	}
	if json.Unmarshal(doc, &d) != nil {
		return err
	}
	source, ok := d.Source.(string)
	if !ok || source == "" || len(source) > 1024 {
		return err
	}
	for i, p := range invalid.Problems {
		if p.At == "/source" && p.Code == validate.CodeSchema {
			invalid.Problems[i].Message = sourceMessage
		}
	}
	return err
}

// DraftUnchanged is the *InvalidRulesError of a draft that equals the
// active rule with its id.
func DraftUnchanged(id RuleID) error {
	return &InvalidRulesError{Problems: []validate.Problem{{
		Code: CodeDraftUnchanged, At: "/rule",
		Message: fmt.Sprintf("the draft is the same as the deployed %s, so there is nothing to save", id),
	}}}
}

// requestError turns the checker's answer on a request body about rules
// into an *InvalidRulesError, or an error matching ErrRulesNotJSON.
func requestError(what string, err error) error {
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		return &InvalidRulesError{Problems: invalid.Problems}
	case errors.Is(err, validate.ErrNotJSON):
		return fmt.Errorf("%w: %w", ErrRulesNotJSON, err)
	default:
		return fmt.Errorf("check %s: %w", what, err)
	}
}

// DraftStaleError reports a draft saved against a base that is no longer
// the active rule's digest: an apply landed while it was being edited.
// Digest is the active one, or empty when the active set has no rule with
// the draft's id.
type DraftStaleError struct {
	Rule   RuleID
	Digest string
}

func (e *DraftStaleError) Error() string {
	if e.Digest == "" {
		return fmt.Sprintf("the draft of %s is out of date: the rule was removed", e.Rule)
	}
	return fmt.Sprintf("the draft of %s is out of date: the active rule is now %s", e.Rule, e.Digest)
}

// ErrTooManyDrafts is returned when a new draft would pass MaxRuleDrafts.
var ErrTooManyDrafts = fmt.Errorf("the hub already holds %d drafts", MaxRuleDrafts)

// DraftNotFoundError reports a draft the hub doesn't have.
type DraftNotFoundError struct {
	Rule RuleID
}

func (e *DraftNotFoundError) Error() string {
	return fmt.Sprintf("no draft of %q", e.Rule)
}
