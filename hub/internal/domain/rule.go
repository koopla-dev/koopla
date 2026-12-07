package domain

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/mapping"
	"github.com/koopla-dev/koopla/spec/validate"
)

// RuleID is a rule's id, unique on the hub: "invoice-on-order".
type RuleID string

// CodeRuleDuplicate means two rules of one set have the same id. It is the
// hub's own code: only a set can break it, and sets exist only on the hub.
const CodeRuleDuplicate validate.Code = "rule_duplicate"

// RuleRecord is one rule as a revision stores it.
type RuleRecord struct {
	ID RuleID
	// Source is the file the rule came from, as the CLI sent it.
	Source string
	// Document is the rule in canonical form, and Digest identifies it.
	Document []byte
	Digest   string
	// Sent is the rule as the CLI sent it, compacted, with its key order
	// kept (ADR-0026 §6), for people to read. Nil for a rule stored before
	// the hub kept it.
	Sent []byte
}

// Definition returns the rule as people wrote it: Sent, or Document for a
// rule stored before the hub kept Sent.
func (rec RuleRecord) Definition() []byte {
	if rec.Sent != nil {
		return rec.Sent
	}
	return rec.Document
}

// Rule is a parsed rule, with its map compiled. It is safe for concurrent
// use.
type Rule struct {
	RuleRecord
	On    EventAddress
	Call  ActionAddress
	Retry Retry
	Map   *mapping.Mapping
	// Expressions are the map's entries as the rule writes them, by the
	// input field each sets.
	Expressions map[string]string
}

// EventAddress is a rule's "on": an app's event.
type EventAddress struct {
	App   AppID
	Event string
}

func (a EventAddress) String() string { return string(a.App) + "." + a.Event }

// ActionAddress is a rule's "call": an app's action.
type ActionAddress struct {
	App    AppID
	Action string
}

func (a ActionAddress) String() string { return string(a.App) + "." + a.Action }

// Retry is a rule's "retry": how many attempts a delivery gets, the first
// included, and how long the hub waits between them (ADR-0013 §4).
type Retry struct {
	Attempts int
	Backoff  string
}

// DefaultRetry is the retry of a rule that sets none.
var DefaultRetry = Retry{Attempts: 5, Backoff: "exponential"}

// ParseRule checks a rule document with spec/validate and compiles its map.
// It returns the rule in canonical form, or an *InvalidRuleError whose
// problems point into the document.
func ParseRule(source string, doc []byte) (Rule, error) {
	if err := validate.Rule(doc); err != nil {
		var invalid *validate.InvalidError
		if errors.As(err, &invalid) {
			return Rule{}, &InvalidRuleError{Problems: invalid.Problems}
		}
		return Rule{}, fmt.Errorf("check the rule: %w", err)
	}
	canonical, err := canonicalize(doc)
	if err != nil {
		return Rule{}, err
	}
	var sent bytes.Buffer
	if err := json.Compact(&sent, doc); err != nil {
		return Rule{}, fmt.Errorf("compact the rule: %w", err)
	}
	r, err := decodeRule(RuleRecord{Source: source, Document: canonical, Digest: digest(canonical), Sent: sent.Bytes()})
	var invalid *validate.InvalidError
	if errors.As(err, &invalid) {
		return Rule{}, &InvalidRuleError{Problems: invalid.Problems}
	}
	return r, err
}

// DecodeRule decodes a stored rule that already passed ParseRule, and
// compiles its map. It does not check the document again.
func DecodeRule(rec RuleRecord) (Rule, error) {
	r, err := decodeRule(rec)
	if err != nil {
		return Rule{}, fmt.Errorf("decode rule %s: %w", rec.ID, err)
	}
	return r, nil
}

func decodeRule(rec RuleRecord) (Rule, error) {
	var d struct {
		Rule  string            `json:"rule"`
		On    string            `json:"on"`
		Call  string            `json:"call"`
		Map   map[string]string `json:"map"`
		Retry struct {
			Attempts *int    `json:"attempts"`
			Backoff  *string `json:"backoff"`
		} `json:"retry"`
	}
	if err := json.Unmarshal(rec.Document, &d); err != nil {
		return Rule{}, fmt.Errorf("decode the rule: %w", err)
	}
	m, err := mapping.Compile(d.Map)
	if err != nil {
		return Rule{}, err
	}
	// rule.schema.json's patterns put exactly one dot after the app id.
	onApp, event, _ := strings.Cut(d.On, ".")
	callApp, action, _ := strings.Cut(d.Call, ".")
	retry := DefaultRetry
	if d.Retry.Attempts != nil {
		retry.Attempts = *d.Retry.Attempts
	}
	if d.Retry.Backoff != nil {
		retry.Backoff = *d.Retry.Backoff
	}
	rec.ID = RuleID(d.Rule)
	return Rule{
		RuleRecord:  rec,
		On:          EventAddress{App: AppID(onApp), Event: event},
		Call:        ActionAddress{App: AppID(callApp), Action: action},
		Retry:       retry,
		Map:         m,
		Expressions: d.Map,
	}, nil
}

// Apps returns the apps a stored rule's on and call name, without
// compiling its map.
func (rec RuleRecord) Apps() (on, call AppID, err error) {
	var d struct {
		On   string `json:"on"`
		Call string `json:"call"`
	}
	if err := json.Unmarshal(rec.Document, &d); err != nil {
		return "", "", fmt.Errorf("decode rule %s: %w", rec.ID, err)
	}
	onApp, _, _ := strings.Cut(d.On, ".")
	callApp, _, _ := strings.Cut(d.Call, ".")
	return AppID(onApp), AppID(callApp), nil
}

func digest(doc []byte) string {
	sum := sha256.Sum256(doc)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// Uses reports whether the rule's on or its call names app (ADR-0016 §4).
func (r Rule) Uses(app AppID) bool { return r.On.App == app || r.Call.App == app }

// AppRules is what a publish found for the active rules that use the app
// (ADR-0022 §3). It is advice: a rule applied after the publish isn't in
// it.
type AppRules struct {
	// Using is how many rules use the app.
	Using int
	// Paused are the rules the app's contract pauses after the publish, by
	// id.
	Paused []PausedRule
}

// RuleCheck is what checking a rule against its apps found.
type RuleCheck struct {
	// From and To are the manifests checked against: the event's app and
	// the action's.
	From, To AppVersion
	mapping.Report
}

// AppVersion names one version of an app's manifest.
type AppVersion struct {
	App     AppID
	Version Version
}

// String returns the app and version as the CLI prints them: shop@4.0.1.
func (v AppVersion) String() string { return string(v.App) + "@" + v.Version.String() }

// CheckRule checks a rule against the contracts of its two apps (spec README
// §9). A nil contract is an app the hub doesn't have. It returns the check,
// or an *InvalidRuleError whose problems point into the rule.
func CheckRule(ctx context.Context, r Rule, from, to *Contract) (RuleCheck, error) {
	var problems []validate.Problem
	if from == nil {
		problems = append(problems, validate.Problem{
			Code: validate.CodeAppNotFound, At: "/on", Message: fmt.Sprintf("the hub has no app %q", r.On.App),
		})
	}
	if to == nil {
		problems = append(problems, validate.Problem{
			Code: validate.CodeAppNotFound, At: "/call", Message: fmt.Sprintf("the hub has no app %q", r.Call.App),
		})
	}
	if len(problems) > 0 {
		return RuleCheck{}, &InvalidRuleError{Problems: problems}
	}
	report, err := r.Map.Check(ctx, from.checked, r.On.Event, to.checked, r.Call.Action)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		return RuleCheck{}, &InvalidRuleError{Problems: invalid.Problems}
	case err != nil:
		return RuleCheck{}, fmt.Errorf("check rule %s: %w", r.ID, err)
	}
	return RuleCheck{
		From:   AppVersion{App: r.On.App, Version: from.Manifest().Version},
		To:     AppVersion{App: r.Call.App, Version: to.Manifest().Version},
		Report: report,
	}, nil
}

// RuleSetRecord is one revision of the hub's rule set. It never changes once
// stored. Revision 0, with no rules, is the set before any apply.
type RuleSetRecord struct {
	Revision  int
	AppliedAt time.Time
	// AppliedBy is the token id of the principal that applied it.
	AppliedBy TokenID
	// Commit is what the CLI sent, such as main@4f2a91c.
	Commit string
	Rules  []RuleRecord // sorted by id
}

// RuleSetRequest is a whole rule set to plan or apply (ADR-0010 §9), or a
// revision to restore (ADR-0017 §4).
type RuleSetRequest struct {
	Commit string
	// BasedOn is the revision the plan was made against, 0 when the hub
	// had no rules. Apply requires it to still be the active one.
	BasedOn int
	// Restore is the revision whose rules and commit to apply again, in
	// place of Rules and Commit: 0 is the empty set. Nil for an apply.
	Restore *int
	Rules   []RuleSource
}

// ErrRulesNotJSON is returned when a rule set request is not one JSON
// value. Errors that match it also match validate.ErrNotJSON.
var ErrRulesNotJSON = errors.New("the rule set is not JSON")

// ParseRuleSetRequest checks the body of a plan or an apply against
// RuleSetRequest in hub-api.schema.json and decodes it. It returns an
// *InvalidRulesError, or an error matching ErrRulesNotJSON. The rules
// themselves are checked by ParseRuleSet.
func ParseRuleSetRequest(doc []byte) (RuleSetRequest, error) {
	if err := validate.HubAPI("RuleSetRequest", doc); err != nil {
		return RuleSetRequest{}, requestError("the rule set", err)
	}
	var d struct {
		Commit  string `json:"commit"`
		BasedOn int    `json:"basedOn"`
		Restore *int   `json:"restore"`
		Rules   []struct {
			Source string          `json:"source"`
			Rule   json.RawMessage `json:"rule"`
		} `json:"rules"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return RuleSetRequest{}, fmt.Errorf("decode the rule set: %w", err)
	}
	req := RuleSetRequest{Commit: d.Commit, BasedOn: d.BasedOn, Restore: d.Restore, Rules: make([]RuleSource, len(d.Rules))}
	for i, r := range d.Rules {
		req.Rules[i] = RuleSource{Source: r.Source, Document: r.Rule}
	}
	return req, nil
}

// RuleSource is one rule of a request, as the CLI read it from a file.
type RuleSource struct {
	Source   string
	Document []byte
}

// ParseRuleSet parses every rule of a request, which ParseRuleSetRequest
// made. Problems point into the request, such as /rules/3/rule/map/billTo.
// It returns the rules in the request's order, or an *InvalidRulesError with
// every problem.
func ParseRuleSet(req RuleSetRequest) ([]Rule, error) {
	var problems []validate.Problem
	rules := make([]Rule, 0, len(req.Rules))
	seen := map[RuleID]bool{}
	for i, src := range req.Rules {
		at := fmt.Sprintf("/rules/%d", i)
		r, err := ParseRule(src.Source, src.Document)
		var invalid *InvalidRuleError
		switch {
		case errors.As(err, &invalid):
			problems = append(problems, invalid.At(at+"/rule")...)
			continue
		case err != nil:
			return nil, err
		}
		if seen[r.ID] {
			problems = append(problems, validate.Problem{
				Code: CodeRuleDuplicate, At: at + "/rule/rule",
				Message: fmt.Sprintf("another rule in the set is %q too", r.ID),
			})
		}
		seen[r.ID] = true
		rules = append(rules, r)
	}
	if len(problems) > 0 {
		return nil, &InvalidRulesError{Problems: problems}
	}
	return rules, nil
}

// RuleChange is how a plan changes one rule.
type RuleChange string

// The changes, in the order of ADR-0010 §9.
const (
	RuleAdded     RuleChange = "added"
	RuleChanged   RuleChange = "changed"
	RuleRemoved   RuleChange = "removed"
	RuleUnchanged RuleChange = "unchanged"
)

// PlannedRule is one rule of a plan. Check is zero for a removed rule, and
// for an unchanged paused rule that fails its check, which has Problems
// instead. Activity is set for every rule of the active set: changed,
// unchanged and removed (ADR-0017 §6).
type PlannedRule struct {
	ID       RuleID
	Change   RuleChange
	Check    RuleCheck
	Activity *RuleActivity
	// Paused means the rule is paused and stays paused after the apply.
	// Resumes means the apply resumes it: it changed, which ends its
	// contract pauses and pins, and it has no manual pause (ADR-0022 §8).
	Paused, Resumes bool
	// PausedBy are the pauses that keep a paused rule paused, sorted as
	// RuleState sorts them: all of an unchanged rule's, and only the
	// manual one of a changed rule, since a change ends the others.
	PausedBy []RulePause
	// Pinned are the apps the rule is pinned at, sorted. Check then names
	// the pinned version.
	Pinned []AppID
	// Problems are why an unchanged paused rule fails its check against
	// the contracts it is held to. They point into the rule, and don't
	// refuse the set.
	Problems []validate.Problem
}

// RuleActivity is what a rule of the active set did: when it last ran, and
// how many of its calls are still to go out (ADR-0017 §6).
type RuleActivity struct {
	// LastRanAt is when the newest event it matched was received, across
	// revisions; zero if it never matched one.
	LastRanAt time.Time
	// Queued counts its pending and sending deliveries.
	Queued int
	// Held counts its paused deliveries (ADR-0022 §8).
	Held int
}

// RulePlan is what applying a set would change, or did.
type RulePlan struct {
	BasedOn int
	// Revision and AppliedAt are set once the set is applied. Revision is
	// BasedOn when the set changed nothing.
	Revision  int
	AppliedAt time.Time
	Rules     []PlannedRule // sorted by id
}

// Changed reports whether the plan changes any rule.
func (p RulePlan) Changed() bool {
	return slices.ContainsFunc(p.Rules, func(r PlannedRule) bool { return r.Change != RuleUnchanged })
}

// ClassifyRules compares the rules of a set with the active ones by id. A
// rule is changed when its document's digest or its source differs. The
// result is sorted by id, with no Check filled in.
func ClassifyRules(active []RuleRecord, next []Rule) []PlannedRule {
	before := map[RuleID]RuleRecord{}
	for _, r := range active {
		before[r.ID] = r
	}
	var out []PlannedRule
	for _, r := range next {
		change := RuleAdded
		if old, ok := before[r.ID]; ok {
			change = RuleUnchanged
			if old.Digest != r.Digest || old.Source != r.Source {
				change = RuleChanged
			}
			delete(before, r.ID)
		}
		out = append(out, PlannedRule{ID: r.ID, Change: change})
	}
	for id := range before {
		out = append(out, PlannedRule{ID: id, Change: RuleRemoved})
	}
	slices.SortFunc(out, func(a, b PlannedRule) int { return cmp.Compare(a.ID, b.ID) })
	return out
}

// InvalidRuleError reports a rule that breaks rule.schema.json, or whose map
// doesn't compile or doesn't fit its apps. Problems point into the rule.
type InvalidRuleError struct {
	Problems []validate.Problem
}

func (e *InvalidRuleError) Error() string {
	return "rule " + e.Unwrap().Error()
}

// Unwrap returns the checker's error, as InvalidManifestError does.
func (e *InvalidRuleError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// At returns the problems with prefix, a JSON Pointer to the rule, before
// each location.
func (e *InvalidRuleError) At(prefix string) []validate.Problem {
	out := make([]validate.Problem, len(e.Problems))
	for i, p := range e.Problems {
		p.At = prefix + p.At
		out[i] = p
	}
	return out
}

// InvalidRulesError reports a rule set that can't be applied. Problems point
// into the request, such as /rules/3/rule/map/billTo.
type InvalidRulesError struct {
	Problems []validate.Problem
}

func (e *InvalidRulesError) Error() string {
	return "rules " + e.Unwrap().Error()
}

// Unwrap returns the checker's error, as InvalidManifestError does.
func (e *InvalidRulesError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// RulesChangedError reports an apply based on a revision that is no longer
// the active one: someone applied after the plan. Revision is the active
// one.
type RulesChangedError struct {
	BasedOn, Revision int
}

func (e *RulesChangedError) Error() string {
	return fmt.Sprintf("the rules changed: the plan was based on revision %d, and %d is active", e.BasedOn, e.Revision)
}

// ErrContractsChanged is returned when an app published a manifest while a
// rule set was being checked, so the check is stale.
var ErrContractsChanged = errors.New("an app's contract changed during the check")

// RevisionNotFoundError reports a revision of the rule set that the hub
// doesn't have.
type RevisionNotFoundError struct {
	Revision int
}

func (e *RevisionNotFoundError) Error() string {
	return fmt.Sprintf("the rule set has no revision %d", e.Revision)
}

// RuleNotFoundError reports a rule that a revision of the rule set doesn't
// hold.
type RuleNotFoundError struct {
	Revision int
	ID       RuleID
}

func (e *RuleNotFoundError) Error() string {
	return fmt.Sprintf("revision %d of the rule set has no rule %q", e.Revision, e.ID)
}
