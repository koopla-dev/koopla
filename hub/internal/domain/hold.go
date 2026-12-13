package domain

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/validate"
)

// Pauses and pins hold a rule while an app's change breaks it (ADR-0022).
// A rule is paused while it has at least one pause; a pin holds it to an
// earlier version of one app it uses. Both are hub state, keyed by rule id
// across revisions, never part of the rule document.

// CompatReport is every change from one version of a manifest to another,
// with the rules that use each (ADR-0020 §2). core names it through this
// alias, since only domain imports spec.
type CompatReport = compat.Report

// CompatFinding is one change of a CompatReport.
type CompatFinding = compat.Finding

// PauseCause says why a rule is paused.
type PauseCause string

// The causes of a pause.
const (
	// PauseContract means a new version of an app breaks the rule.
	PauseContract PauseCause = "contract"
	// PauseManual means someone paused the rule.
	PauseManual PauseCause = "manual"
)

// RulePause is one reason a rule is paused. A rule has at most one per app
// it uses, and one manual.
type RulePause struct {
	Rule  RuleID
	Cause PauseCause
	// App, Good, Broken and Findings are set for a contract pause. Good is
	// the version the rule last worked with, Broken the app's current one,
	// and Findings the breaking findings the rule uses, each with only this
	// rule's Use.
	App      AppID
	Good     Version
	Broken   Version
	Findings []CompatFinding
	At       time.Time
	// By is the token of who paused it; empty when the hub did.
	By TokenID
}

// RulePin holds a rule to an earlier version of one app it uses. A rule has
// at most one per app.
type RulePin struct {
	Rule    RuleID
	App     AppID
	Version Version
	At      time.Time
	By      TokenID
}

// RuleState is one rule of the active set with what holds it: its pauses,
// contract ones by app then the manual one, its pins by app, and how many
// of its deliveries are paused.
type RuleState struct {
	Rule   RuleID
	Pauses []RulePause
	Pins   []RulePin
	Held   int
}

// Paused reports whether the rule has a pause.
func (s RuleState) Paused() bool { return len(s.Pauses) > 0 }

// Pin returns the rule's pin at app, if it has one.
func (s RuleState) Pin(app AppID) (RulePin, bool) {
	i := slices.IndexFunc(s.Pins, func(p RulePin) bool { return p.App == app })
	if i < 0 {
		return RulePin{}, false
	}
	return s.Pins[i], true
}

// RuleStates groups pauses and pins by rule, for the rules ids names. Each
// rule's pauses and pins are sorted as RuleState says, and held counts its
// paused deliveries.
func RuleStates(ids []RuleID, pauses []RulePause, pins []RulePin, held map[RuleID]int) []RuleState {
	out := make([]RuleState, 0, len(ids))
	for _, id := range ids {
		s := RuleState{Rule: id, Pauses: []RulePause{}, Pins: []RulePin{}, Held: held[id]}
		for _, p := range pauses {
			if p.Rule == id {
				s.Pauses = append(s.Pauses, p)
			}
		}
		for _, p := range pins {
			if p.Rule == id {
				s.Pins = append(s.Pins, p)
			}
		}
		slices.SortFunc(s.Pauses, comparePauses)
		slices.SortFunc(s.Pins, func(a, b RulePin) int { return cmp.Compare(a.App, b.App) })
		out = append(out, s)
	}
	return out
}

// comparePauses orders a rule's pauses: contract ones by app, then the
// manual one, whose app is empty.
func comparePauses(a, b RulePause) int {
	manual := func(p RulePause) int {
		if p.Cause == PauseManual {
			return 1
		}
		return 0
	}
	return cmp.Or(cmp.Compare(manual(a), manual(b)), cmp.Compare(a.App, b.App))
}

// compatRule is what compat reads of a rule.
func compatRule(r Rule) compat.Rule {
	return compat.Rule{
		ID:   string(r.ID),
		On:   compat.Ref{App: string(r.On.App), Name: r.On.Event},
		Call: compat.Ref{App: string(r.Call.App), Name: r.Call.Action},
		Map:  r.Map,
	}
}

// CompareContracts compares two versions of one app's contract with the
// rules that use the app (ADR-0020 §2). It is pure and bounded.
func CompareContracts(before, after *Contract, rules []Rule) (CompatReport, error) {
	in := make([]compat.Rule, 0, len(rules))
	for _, r := range rules {
		in = append(in, compatRule(r))
	}
	report, err := compat.Compare(before.checked, after.checked, in)
	if err != nil {
		return CompatReport{}, fmt.Errorf("compare %s %s with %s: %w",
			after.manifest.App, before.manifest.Version, after.manifest.Version, err)
	}
	return report, nil
}

// FindingsOf returns the breaking findings of report that rule uses, each
// with only that rule's Use, in the report's order.
func FindingsOf(report CompatReport, rule RuleID) []CompatFinding {
	var out []CompatFinding
	for _, f := range report.Findings {
		if f.Effect != compat.Breaking {
			continue
		}
		i := slices.IndexFunc(f.Rules, func(u compat.Use) bool { return u.Rule == string(rule) })
		if i < 0 {
			continue
		}
		f.Rules = []compat.Use{f.Rules[i]}
		out = append(out, f)
	}
	return out
}

// BreakingCount counts a report's breaking findings, used or not.
func BreakingCount(report CompatReport) int {
	n := 0
	for _, f := range report.Findings {
		if f.Effect == compat.Breaking {
			n++
		}
	}
	return n
}

// HoldOutcome is what an app's new current version does to the pauses and
// pins of the rules that use it (ADR-0022 §3). Each list is sorted by rule.
type HoldOutcome struct {
	// Pause holds new contract pauses, and pauses whose Broken and Findings
	// moved.
	Pause []RulePause
	// Restore holds the contract pauses that end: the app restored what the
	// rule uses.
	Restore []RulePause
	// Unpin holds the pins that end: the app's current version works for
	// the rule again, or is the pinned one.
	Unpin []RulePin
}

// Changed reports whether the outcome changes any pause or pin.
func (o HoldOutcome) Changed() bool {
	return len(o.Pause) > 0 || len(o.Restore) > 0 || len(o.Unpin) > 0
}

// HoldChanges decides what an app's new current version, next, does to the
// pauses and pins of the active rules that use it. prev is the version that
// was current, pauses and pins are every rule's, and version returns the
// contract of a stored version of the app. Each rule is compared from its
// own baseline: the version it is pinned to, the version its pause last
// worked with, or prev (ADR-0022 §3). A new pause is made at now, by the
// hub.
//
// It is pure: the caller reads every input in its transaction and writes
// the outcome there.
func HoldChanges(prev Version, next *Contract, rules []Rule, pauses []RulePause, pins []RulePin,
	version func(Version) (*Contract, error), now time.Time,
) (HoldOutcome, error) {
	app, n := next.manifest.App, next.manifest.Version
	type held struct {
		rule  Rule
		pause *RulePause
		pin   *RulePin
	}
	byBaseline := map[string][]held{}
	var out HoldOutcome
	for _, r := range rules {
		if !r.Uses(app) {
			continue
		}
		h := held{rule: r}
		if i := slices.IndexFunc(pins, func(p RulePin) bool { return p.Rule == r.ID && p.App == app }); i >= 0 {
			h.pin = &pins[i]
		}
		if i := slices.IndexFunc(pauses, func(p RulePause) bool {
			return p.Rule == r.ID && p.Cause == PauseContract && p.App == app
		}); i >= 0 {
			h.pause = &pauses[i]
		}
		baseline := prev
		switch {
		case h.pin != nil:
			baseline = h.pin.Version
		case h.pause != nil:
			baseline = h.pause.Good
		}
		if baseline.String() == "" {
			continue // the app's first version: nothing to compare with
		}
		if baseline.String() == n.String() {
			// The rule is back on the version it worked with.
			switch {
			case h.pin != nil:
				out.Unpin = append(out.Unpin, *h.pin)
			case h.pause != nil:
				out.Restore = append(out.Restore, *h.pause)
			}
			continue
		}
		byBaseline[baseline.String()] = append(byBaseline[baseline.String()], h)
	}

	for _, base := range slices.Sorted(maps.Keys(byBaseline)) {
		group := byBaseline[base]
		v, err := ParseVersion(base)
		if err != nil {
			return HoldOutcome{}, fmt.Errorf("hold changes: %w", err)
		}
		before, err := version(v)
		if err != nil {
			return HoldOutcome{}, err
		}
		rs := make([]Rule, len(group))
		for i, h := range group {
			rs[i] = h.rule
		}
		report, err := CompareContracts(before, next, rs)
		if err != nil {
			return HoldOutcome{}, err
		}
		for _, h := range group {
			findings := FindingsOf(report, h.rule.ID)
			affected := len(findings) > 0
			switch {
			case h.pin != nil:
				if !affected {
					out.Unpin = append(out.Unpin, *h.pin)
				}
			case h.pause != nil:
				if !affected {
					out.Restore = append(out.Restore, *h.pause)
					continue
				}
				moved := *h.pause
				moved.Broken, moved.Findings = n, findings
				out.Pause = append(out.Pause, moved)
			case affected:
				out.Pause = append(out.Pause, RulePause{
					Rule: h.rule.ID, Cause: PauseContract, App: app, Good: v, Broken: n, Findings: findings, At: now,
				})
			}
		}
	}
	byRule := func(a, b RulePause) int { return cmp.Compare(a.Rule, b.Rule) }
	slices.SortFunc(out.Pause, byRule)
	slices.SortFunc(out.Restore, byRule)
	slices.SortFunc(out.Unpin, func(a, b RulePin) int { return cmp.Compare(a.Rule, b.Rule) })
	return out, nil
}

// PausedRule is a rule an app's contract pauses, with the breaking findings
// it uses (ADR-0022 §3): what koopla pair prints.
type PausedRule struct {
	Rule     RuleID
	On       EventAddress
	Call     ActionAddress
	Findings []CompatFinding
}

// AppCheck is an app's current version compared with the version that
// was current before it (ADR-0022 §11). Against is zero, and Report empty,
// while the app has had one current version.
type AppCheck struct {
	App     AppID
	Version Version
	Against Version
	Report  CompatReport
}

// Checked reports whether the app's current version was compared with
// another.
func (c AppCheck) Checked() bool { return c.Against.String() != "" }

// The errors of pausing, resuming and pinning a rule.

// PinAppUnusedError reports a pin at an app the rule doesn't use.
type PinAppUnusedError struct {
	Rule RuleID
	App  AppID
}

func (e *PinAppUnusedError) Error() string {
	return fmt.Sprintf("rule %s doesn't use %s, so it can't be pinned to it", e.Rule, e.App)
}

// PinCurrentError reports a pin to an app's current version, which every
// rule is held to already.
type PinCurrentError struct {
	Rule    RuleID
	App     AppID
	Version Version
}

func (e *PinCurrentError) Error() string {
	return fmt.Sprintf("%s %s is the current version: a pin holds rule %s to an earlier one", e.App, e.Version, e.Rule)
}

// RuleIncompatibleError reports a rule that fails README §9's check against
// the contracts a resume or a pin would hold it to. Problems point into
// the rule.
type RuleIncompatibleError struct {
	Rule     RuleID
	Problems []validate.Problem
}

func (e *RuleIncompatibleError) Error() string {
	return fmt.Sprintf("rule %s doesn't work with the contracts it would be held to: %s", e.Rule, e.Unwrap())
}

// Unwrap returns the checker's error, as InvalidRuleError does.
func (e *RuleIncompatibleError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// BreakingFindings counts the report's breaking changes, whether or not a
// rule uses them.
func BreakingFindings(r CompatReport) int {
	n := 0
	for _, f := range r.Findings {
		if f.Effect == compat.Breaking {
			n++
		}
	}
	return n
}
