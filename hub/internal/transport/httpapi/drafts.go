package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes of ADR-0023 §8: the preview, one rule's revisions, and drafts.

// maxRuleBody is the largest preview or draft the API reads. A rule is
// about 1 KiB (ADR-0023 §2).
const maxRuleBody = 64 << 10

func (a *api) previewRule(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBodyUpTo(w, r, maxRuleBody)
	if !ok {
		return
	}
	req, err := domain.ParseRulePreviewRequest(body)
	if err != nil {
		a.failRule(w, r, err, "The preview request")
		return
	}
	p, err := a.rules.Preview(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rulePreview(p))
}

func (a *api) ruleRevisions(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query(), "limit")
	if err != nil {
		a.fail(w, r, err)
		return
	}
	q, err := domain.ParseRuleRevisionsQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	revisions, err := a.rules.Revisions(r.Context(), who, q)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := ruleRevisionsBody{Revisions: make([]ruleRevisionBody, len(revisions))}
	for i, rev := range revisions {
		out.Revisions[i] = ruleRevisionBody{
			Revision: rev.Revision, AppliedAt: timestamp(rev.AppliedAt), Commit: rev.Commit, Change: string(rev.Change),
			Source: optionalString(rev.Source), Digest: optionalString(rev.Digest),
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) ruleDrafts(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	drafts, err := a.drafts.List(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := ruleDraftsBody{Drafts: make([]ruleDraftBody, len(drafts))}
	for i, d := range drafts {
		out.Drafts[i] = ruleDraft(d)
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) saveRuleDraft(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBodyUpTo(w, r, maxRuleBody)
	if !ok {
		return
	}
	d, err := a.drafts.Save(r.Context(), who, domain.RuleID(r.PathValue("rule")), body)
	if err != nil {
		a.failRule(w, r, err, "The draft")
		return
	}
	writeJSON(w, http.StatusOK, ruleDraft(d))
}

func (a *api) discardRuleDraft(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.drafts.Discard(r.Context(), who, domain.RuleID(r.PathValue("rule"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// failRule is fail, with a rules_invalid problem's detail about what, a
// preview request or a draft, in place of a rule set's.
func (a *api) failRule(w http.ResponseWriter, r *http.Request, err error, what string) {
	var invalid *domain.InvalidRulesError
	if !errors.As(err, &invalid) {
		a.fail(w, r, err)
		return
	}
	p, _ := problemFor(err)
	n := len(invalid.Problems)
	p.Detail = fmt.Sprintf("%s has %d %s. Nothing was saved.", what, n, plural(n, "problem", "problems"))
	writeProblem(w, p)
}

type rulePreviewBody struct {
	Against *previewAgainstBody `json:"against,omitempty"`
	Check   previewCheckBody    `json:"check"`
	Run     *previewRunBody     `json:"run,omitempty"`
}

type previewAgainstBody struct {
	Event      string          `json:"event,omitempty"`
	Sample     string          `json:"sample,omitempty"`
	ReceivedAt string          `json:"receivedAt,omitempty"`
	Valid      *bool           `json:"valid,omitempty"`
	Version    string          `json:"version"`
	Payload    json.RawMessage `json:"payload"`
}

type previewCheckBody struct {
	Change    string        `json:"change,omitempty"`
	From      string        `json:"from,omitempty"`
	To        string        `json:"to,omitempty"`
	Fields    []string      `json:"fields,omitzero"`
	Unchecked []string      `json:"unchecked,omitzero"`
	Problems  []problemItem `json:"problems"`
}

type previewRunBody struct {
	Input    json.RawMessage `json:"input"`
	Missing  []string        `json:"missing"`
	Problems []problemItem   `json:"problems"`
}

func rulePreview(p domain.RulePreview) rulePreviewBody {
	out := rulePreviewBody{Check: previewCheckBody{Change: string(p.Check.Change), Problems: problemItems(p.Check.Problems)}}
	if c := p.Check.Passed; c != nil {
		out.Check.From, out.Check.To = c.From.String(), c.To.String()
		out.Check.Fields = append([]string{}, c.Fields...)
		out.Check.Unchecked = append([]string{}, c.Unchecked...)
	}
	if a := p.Against; a != nil {
		out.Against = &previewAgainstBody{Sample: a.Sample, Version: a.Version.String(), Payload: a.Payload}
		if a.Event != "" {
			valid := a.Valid
			out.Against.Event, out.Against.ReceivedAt, out.Against.Valid = string(a.Event), timestamp(a.ReceivedAt), &valid
		}
	}
	if run := p.Run; run != nil {
		out.Run = &previewRunBody{Input: run.Input, Missing: append([]string{}, run.Missing...), Problems: problemItems(run.Problems)}
	}
	return out
}

type ruleRevisionsBody struct {
	Revisions []ruleRevisionBody `json:"revisions"`
}

type ruleRevisionBody struct {
	Revision  int     `json:"revision"`
	AppliedAt string  `json:"appliedAt"`
	Commit    string  `json:"commit"`
	Change    string  `json:"change"`
	Source    *string `json:"source"`
	Digest    *string `json:"digest"`
}

type ruleDraftsBody struct {
	Drafts []ruleDraftBody `json:"drafts"`
}

type ruleDraftBody struct {
	Rule       string          `json:"rule"`
	Source     string          `json:"source"`
	Base       *string         `json:"base"`
	Digest     string          `json:"digest"`
	Definition json.RawMessage `json:"definition"`
	SavedAt    string          `json:"savedAt"`
	Stale      bool            `json:"stale"`
}

func ruleDraft(d core.Draft) ruleDraftBody {
	return ruleDraftBody{
		Rule: string(d.Rule), Source: d.Source, Base: optionalString(d.Base), Digest: d.Digest,
		Definition: d.Document, SavedAt: timestamp(d.SavedAt), Stale: d.Stale,
	}
}

// optionalString is nil for "", which the body sends as null.
func optionalString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// draftProblem maps the errors of the preview and of drafts (README
// "Drafts and the preview").
func draftProblem(err error) (problem, bool) {
	var (
		stale    *domain.DraftStaleError
		notFound *domain.DraftNotFoundError
		mismatch *domain.EventMismatchError
	)
	switch {
	case errors.As(err, &stale):
		p := newProblem(http.StatusConflict, "draft_stale",
			"The rule changed since the edit began",
			fmt.Sprintf("%s changed in git while it was being edited. Save again with the active digest as base to keep this version.", stale.Rule))
		if stale.Digest == "" {
			p.Detail = fmt.Sprintf("%s was removed in git while it was being edited. Save again with a null base to keep it as a new rule.", stale.Rule)
		}
		p.Rule, p.Digest = string(stale.Rule), json.RawMessage("null")
		if stale.Digest != "" {
			p.Digest, _ = json.Marshal(stale.Digest) // a string always encodes
		}
		return p, true
	case errors.Is(err, domain.ErrTooManyDrafts):
		return newProblem(http.StatusConflict, "too_many_drafts",
			"Too many drafts",
			fmt.Sprintf("The hub already holds %d drafts. Discard some, then save.", domain.MaxRuleDrafts)), true
	case errors.As(err, &notFound):
		p := newProblem(http.StatusNotFound, "draft_not_found",
			"Draft not found",
			fmt.Sprintf("The hub has no draft of %q.", notFound.Rule))
		p.Rule = string(notFound.Rule)
		return p, true
	case errors.As(err, &mismatch):
		p := newProblem(http.StatusUnprocessableEntity, "event_mismatch",
			"The event isn't the rule's",
			fmt.Sprintf("%s is a %s event, and %s runs on %s. Pick one of its own events.", mismatch.Event, mismatch.Got, mismatch.Rule, mismatch.Want))
		p.Rule = string(mismatch.Rule)
		return p, true
	case errors.Is(err, domain.ErrSampleTooLarge):
		return newProblem(http.StatusUnprocessableEntity, "sample_too_large",
			"The event's schema is too large to sample",
			"Preview the rule on a recorded event instead."), true
	default:
		return problem{}, false
	}
}
