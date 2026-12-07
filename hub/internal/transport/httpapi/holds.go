package httpapi

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes of paused and pinned rules and of an app's contract check
// (ADR-0022 §9). Each is the operator's: core checks that.

func (a *api) ruleStates(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	states, err := a.rules.States(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := ruleStatesBody{Rules: make([]ruleStateBody, 0, len(states))}
	for _, s := range states {
		out.Rules = append(out.Rules, ruleState(s))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) pauseRule(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	a.writeRuleState(w, r)(a.rules.Pause(r.Context(), who, domain.RuleID(r.PathValue("rule"))))
}

func (a *api) resumeRule(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	a.writeRuleState(w, r)(a.rules.Resume(r.Context(), who, domain.RuleID(r.PathValue("rule"))))
}

func (a *api) pinRule(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	var req struct {
		Version string `json:"version"`
	}
	if !a.readJSON(w, r, &req) {
		return
	}
	a.writeRuleState(w, r)(a.rules.Pin(r.Context(), who,
		domain.RuleID(r.PathValue("rule")), domain.AppID(r.PathValue("app")), req.Version))
}

func (a *api) unpinRule(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	a.writeRuleState(w, r)(a.rules.Unpin(r.Context(), who,
		domain.RuleID(r.PathValue("rule")), domain.AppID(r.PathValue("app"))))
}

// writeRuleState answers a write with the rule's state after it.
func (a *api) writeRuleState(w http.ResponseWriter, r *http.Request) func(domain.RuleState, error) {
	return func(s domain.RuleState, err error) {
		if err != nil {
			a.fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, ruleState(s))
	}
}

func (a *api) appCheck(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	c, err := a.registry.Check(r.Context(), who, domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := appCheckBody{App: string(c.App), Version: c.Version.String(), Report: compatReport(c.Report)}
	if c.Checked() {
		against := c.Against.String()
		out.Against = &against
	}
	writeJSON(w, http.StatusOK, out)
}

type ruleStatesBody struct {
	Rules []ruleStateBody `json:"rules"`
}

type ruleStateBody struct {
	Rule   string          `json:"rule"`
	State  string          `json:"state"` // "running" or "paused"
	Pauses []rulePauseBody `json:"pauses"`
	Pins   []rulePinBody   `json:"pins"`
	Held   int             `json:"held"`
}

// rulePauseBody is one pause. App, Good, Broken and Findings are sent for a
// contract pause only; By is null when the hub paused the rule.
type rulePauseBody struct {
	Cause    string        `json:"cause"`
	App      string        `json:"app,omitempty"`
	Good     string        `json:"good,omitempty"`
	Broken   string        `json:"broken,omitempty"`
	Findings []findingBody `json:"findings,omitempty"`
	At       string        `json:"at"`
	By       *string       `json:"by"`
}

type rulePinBody struct {
	App     string `json:"app"`
	Version string `json:"version"`
	At      string `json:"at"`
	By      string `json:"by"`
}

type appCheckBody struct {
	App     string           `json:"app"`
	Version string           `json:"version"`
	Against *string          `json:"against"`
	Report  compatReportBody `json:"report"`
}

type compatReportBody struct {
	Breaking bool          `json:"breaking"`
	Affected []string      `json:"affected"`
	Findings []findingBody `json:"findings"`
}

// findingBody is a CompatFinding, with ADR-0020 §6's names.
type findingBody struct {
	Code   string    `json:"code"`
	Effect string    `json:"effect"`
	At     string    `json:"at"`
	Path   []string  `json:"path"`
	Reason string    `json:"reason"`
	Rules  []useBody `json:"rules"`
}

type useBody struct {
	Rule   string   `json:"rule"`
	Fields []string `json:"fields"`
}

func ruleState(s domain.RuleState) ruleStateBody {
	out := ruleStateBody{
		Rule: string(s.Rule), State: "running", Held: s.Held,
		Pauses: make([]rulePauseBody, 0, len(s.Pauses)), Pins: make([]rulePinBody, 0, len(s.Pins)),
	}
	if s.Paused() {
		out.State = "paused"
	}
	for _, p := range s.Pauses {
		body := rulePauseBody{Cause: string(p.Cause), At: timestamp(p.At)}
		if p.By != "" {
			by := string(p.By)
			body.By = &by
		}
		if p.Cause == domain.PauseContract {
			body.App, body.Good, body.Broken = string(p.App), p.Good.String(), p.Broken.String()
			body.Findings = findings(p.Findings)
		}
		out.Pauses = append(out.Pauses, body)
	}
	for _, p := range s.Pins {
		out.Pins = append(out.Pins, rulePinBody{App: string(p.App), Version: p.Version.String(), At: timestamp(p.At), By: string(p.By)})
	}
	return out
}

func compatReport(r domain.CompatReport) compatReportBody {
	return compatReportBody{Breaking: r.Breaking(), Affected: append([]string{}, r.Affected()...), Findings: findings(r.Findings)}
}

// findings sends every list as an array, never null.
func findings(in []domain.CompatFinding) []findingBody {
	out := make([]findingBody, 0, len(in))
	for _, f := range in {
		body := findingBody{
			Code: string(f.Code), Effect: string(f.Effect), At: f.At, Path: append([]string{}, f.Path...),
			Reason: f.Reason, Rules: make([]useBody, 0, len(f.Rules)),
		}
		for _, u := range f.Rules {
			body.Rules = append(body.Rules, useBody{Rule: u.Rule, Fields: append([]string{}, u.Fields...)})
		}
		out = append(out, body)
	}
	return out
}

func ruleIDs(in []domain.RuleID) []string {
	out := make([]string, len(in))
	for i, id := range in {
		out[i] = string(id)
	}
	return out
}

// holdProblem maps the errors of pausing, resuming and pinning a rule
// (README "Paused and pinned rules").
func holdProblem(err error) (problem, bool) {
	var (
		missing      *domain.RuleNotFoundError
		unused       *domain.PinAppUnusedError
		current      *domain.PinCurrentError
		incompatible *domain.RuleIncompatibleError
	)
	switch {
	case errors.As(err, &missing):
		p := newProblem(http.StatusNotFound, "rule_not_found",
			"Rule not found",
			fmt.Sprintf("The active rule set has no rule %q.", missing.ID))
		p.Rule = string(missing.ID)
		return p, true
	case errors.As(err, &unused):
		p := newProblem(http.StatusUnprocessableEntity, "pin_app_unused",
			"The rule doesn't use this app",
			fmt.Sprintf("%s neither waits for an event of %s nor calls it, so it can't be pinned to it.", unused.Rule, unused.App))
		p.Rule, p.App = string(unused.Rule), string(unused.App)
		return p, true
	case errors.As(err, &current):
		p := newProblem(http.StatusUnprocessableEntity, "pin_current",
			"This is the current version",
			fmt.Sprintf("%s %s is already current, and every rule is held to it. Pin %s to an earlier version.", current.App, current.Version, current.Rule))
		p.Rule, p.App, p.Version = string(current.Rule), string(current.App), current.Version.String()
		return p, true
	case errors.As(err, &incompatible):
		p := newProblem(http.StatusUnprocessableEntity, "rule_incompatible",
			"The rule doesn't work with these contracts",
			fmt.Sprintf("%s has %d %s against the contracts it would be held to. Nothing was changed.",
				incompatible.Rule, len(incompatible.Problems), plural(len(incompatible.Problems), "problem", "problems")))
		p.Rule, p.Problems = string(incompatible.Rule), problemItems(incompatible.Problems)
		return p, true
	default:
		return problem{}, false
	}
}
