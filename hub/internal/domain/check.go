package domain

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/validate"
)

// ContractCheck is what publishing a manifest would do, decided without
// storing anything (ADR-0021 §1, §2). koopla test reads it through
// POST /api/v1/manifests/check.
type ContractCheck struct {
	App     AppID
	Version Version
	// Live is the app's current manifest, or nil when the app has none on
	// this hub yet: then Report is empty.
	Live    *ManifestRecord
	Publish PublishOutcome
	// NextVersion is the next major version when Report is breaking and the
	// manifest's major isn't above the live one's (spec README §6), and the
	// zero Version otherwise.
	NextVersion Version
	// Using counts the active rules whose on or call names the app.
	Using  int
	Report compat.Report
	// Rules are the rules some finding of Report names, sorted by id.
	Rules []RuleUse
}

// PublishOutcome says what publishing a manifest's version would do.
type PublishOutcome string

// The outcomes of publishing a version.
const (
	// PublishNew means the version isn't stored: publishing adds it.
	PublishNew PublishOutcome = "new"
	// PublishUnchanged means the version is stored with the same contract.
	PublishUnchanged PublishOutcome = "unchanged"
	// PublishConflict means the version is stored with another contract,
	// so publishing it fails with a *VersionConflictError.
	PublishConflict PublishOutcome = "conflict"
)

// RuleUse is a rule that a finding of a check names, with the map entries
// the findings name, each as its expression is written in the rule. A rule
// used only as a whole has no entries.
type RuleUse struct {
	ID      RuleID
	On      EventAddress
	Call    ActionAddress
	Entries map[string]string
}

// CheckContract decides what publishing m would do. live is the app's
// current manifest and same the stored manifest with m's version, each nil
// when there is none. rules is the active rule set; those that name m's app
// at either end are compared (ADR-0020 §5). It is the one decision the check
// endpoint and the publish step share (ADR-0021 §1). Pure.
//
// The contract of same and m is compared without transport, whose URL a
// deploy sets: equal is PublishUnchanged, different is PublishConflict.
func CheckContract(m Manifest, live, same *ManifestRecord, rules []Rule) (ContractCheck, error) {
	out := ContractCheck{App: m.App, Version: m.Version, Live: live, Publish: PublishNew}
	var using []compat.Rule
	for _, r := range rules {
		if r.Uses(m.App) {
			using = append(using, compat.Rule{
				ID:   string(r.ID),
				On:   compat.Ref{App: string(r.On.App), Name: r.On.Event},
				Call: compat.Ref{App: string(r.Call.App), Name: r.Call.Action},
				Map:  r.Map,
			})
		}
	}
	out.Using = len(using)
	if same != nil {
		equal, err := sameContract(same.Document, m.Document)
		if err != nil {
			return ContractCheck{}, err
		}
		out.Publish = PublishConflict
		if equal {
			out.Publish = PublishUnchanged
		}
	}
	if live == nil {
		return out, nil
	}

	before, err := validate.Manifest(live.Document)
	if err != nil {
		return ContractCheck{}, fmt.Errorf("check the contract: the live manifest: %w", err)
	}
	after, err := validate.Manifest(m.Document)
	if err != nil {
		return ContractCheck{}, fmt.Errorf("check the contract: %w", err)
	}
	report, err := compat.Compare(before, after, using)
	if err != nil {
		return ContractCheck{}, fmt.Errorf("check the contract: %w", err)
	}
	out.Report = report
	if report.Breaking() && m.Version.CompareMajor(live.Version) <= 0 {
		out.NextVersion = live.Version.NextMajor()
	}
	out.Rules = ruleUses(report, rules)
	return out, nil
}

// ruleUses returns each rule some finding names, with the map entries the
// findings' fields name, sorted by id.
func ruleUses(report compat.Report, rules []Rule) []RuleUse {
	byID := map[RuleID]Rule{}
	for _, r := range rules {
		byID[r.ID] = r
	}
	uses := map[RuleID]*RuleUse{}
	for _, f := range report.Findings {
		for _, u := range f.Rules {
			id := RuleID(u.Rule)
			r := byID[id]
			use, ok := uses[id]
			if !ok {
				use = &RuleUse{ID: id, On: r.On, Call: r.Call, Entries: map[string]string{}}
				uses[id] = use
			}
			for _, field := range u.Fields {
				use.Entries[field] = r.Expressions[field]
			}
		}
	}
	out := make([]RuleUse, 0, len(uses))
	for _, u := range uses {
		out = append(out, *u)
	}
	slices.SortFunc(out, func(x, y RuleUse) int { return cmp.Compare(x.ID, y.ID) })
	return out
}

// sameContract reports whether two canonical manifest documents are equal
// apart from their transport.
func sameContract(a, b []byte) (bool, error) {
	x, err := withoutTransport(a)
	if err != nil {
		return false, err
	}
	y, err := withoutTransport(b)
	if err != nil {
		return false, err
	}
	return bytes.Equal(x, y), nil
}

// withoutTransport re-encodes a manifest document without its transport,
// with sorted keys and numbers as written, so equal contracts give equal
// bytes.
func withoutTransport(doc []byte) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(doc))
	dec.UseNumber()
	var v map[string]any
	if err := dec.Decode(&v); err != nil {
		return nil, fmt.Errorf("compare the contract: %w", err)
	}
	delete(v, "transport")
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, fmt.Errorf("compare the contract: %w", err)
	}
	return buf.Bytes(), nil
}
