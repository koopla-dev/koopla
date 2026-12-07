package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Replays (ADR-0024 §9): a plan and a start, as rules have, and a read of
// a replay's progress.

func (a *api) planReplay(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	req, ok := a.replayRequest(w, r)
	if !ok {
		return
	}
	plan, err := a.replays.Plan(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := replayPlanBody{At: timestamp(plan.At), Against: string(plan.Against), Calls: replayItems(plan.Calls), Missing: plan.Missing}
	if out.Missing == nil {
		out.Missing = []string{}
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) startReplay(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	req, ok := a.replayRequest(w, r)
	if !ok {
		return
	}
	started, err := a.replays.Start(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body, err := replay(started.Replay)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Location", "/api/v1/replays/"+string(started.Replay.Record.ID))
	writeJSON(w, http.StatusCreated, replayStartedBody{Replay: body, Calls: replayItems(started.Calls)})
}

func (a *api) readReplay(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	got, err := a.replays.Read(r.Context(), who, domain.ReplayID(r.PathValue("id")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body, err := replay(got)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

// replayRequest reads and checks the body of a plan or a start.
func (a *api) replayRequest(w http.ResponseWriter, r *http.Request) (domain.ReplayRequest, bool) {
	body, ok := a.readBody(w, r)
	if !ok {
		return domain.ReplayRequest{}, false
	}
	req, err := domain.ParseReplayRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return domain.ReplayRequest{}, false
	}
	return req, true
}

type replayPlanBody struct {
	At      string           `json:"at"`
	Against string           `json:"against"`
	Calls   []replayItemBody `json:"calls"`
	Missing []string         `json:"missing"`
}

type replayItemBody struct {
	Call       string          `json:"call"`
	Event      string          `json:"event"`
	ReceivedAt string          `json:"receivedAt"`
	Rule       string          `json:"rule"`
	App        string          `json:"app"`
	Action     string          `json:"action"`
	RuleSet    ruleSetMoveBody `json:"ruleSet"`
	Reason     string          `json:"reason"`
	Attempts   int             `json:"attempts"`
	// Last is null when the call has no recorded attempt.
	Last *attemptSummaryBody `json:"last"`
	// Skip is null for a call the replay runs.
	Skip *replaySkipBody `json:"skip"`
}

type ruleSetMoveBody struct {
	From int `json:"from"`
	To   int `json:"to"`
}

type replaySkipBody struct {
	Code     string        `json:"code"`
	Problems []problemItem `json:"problems,omitempty"`
}

type replayStartedBody struct {
	Replay replayBody       `json:"replay"`
	Calls  []replayItemBody `json:"calls"`
}

type replayBody struct {
	ID      string  `json:"id"`
	At      string  `json:"at"`
	Actor   string  `json:"actor"`
	Token   *string `json:"token"`
	Against string  `json:"against"`
	// Select is the selection as it was sent.
	Select   json.RawMessage     `json:"select"`
	Count    int                 `json:"count"`
	Progress replayProgressBody  `json:"progress"`
	Failures []replayFailureBody `json:"failures"`
}

type replayProgressBody struct {
	Pending   int `json:"pending"`
	Sending   int `json:"sending"`
	Delivered int `json:"delivered"`
	Failed    int `json:"failed"`
	Untracked int `json:"untracked"`
}

type replayFailureBody struct {
	Call   string `json:"call"`
	Event  string `json:"event"`
	App    string `json:"app"`
	Action string `json:"action"`
	Reason string `json:"reason"`
	// Last is the newest attempt without its response, or null once the
	// call log deleted it.
	Last *callAttemptBody `json:"last"`
}

// deliveryReplayBody is a delivery's latest replay, in DeliverySummary.
type deliveryReplayBody struct {
	ID      string `json:"id"`
	At      string `json:"at"`
	Actor   string `json:"actor"`
	Against string `json:"against"`
	Base    int    `json:"base"`
}

func deliveryReplay(d domain.Delivery) *deliveryReplayBody {
	if d.Replay == nil {
		return nil
	}
	return &deliveryReplayBody{
		ID: string(d.Replay.ID), At: timestamp(d.Replay.At), Actor: string(d.Replay.Actor),
		Against: string(d.Replay.Against), Base: d.Base,
	}
}

func replayItems(items []domain.ReplayItem) []replayItemBody {
	out := make([]replayItemBody, len(items))
	for i, c := range items {
		out[i] = replayItemBody{
			Call: string(c.Call), Event: string(c.Event), ReceivedAt: timestamp(c.ReceivedAt), Rule: string(c.Rule),
			App: string(c.App), Action: c.Action, RuleSet: ruleSetMoveBody{From: c.From, To: c.To},
			Reason: string(c.Reason), Attempts: c.Attempts, Last: attemptSummary(c.Last),
		}
		if c.Skip != nil {
			out[i].Skip = &replaySkipBody{Code: string(c.Skip.Code)}
			if c.Skip.Problems != nil {
				out[i].Skip.Problems = problemItems(c.Skip.Problems)
			}
		}
	}
	return out
}

func replay(r domain.Replay) (replayBody, error) {
	sel, err := domain.EncodeReplaySelection(r.Record.Select)
	if err != nil {
		return replayBody{}, err
	}
	out := replayBody{
		ID: string(r.Record.ID), At: timestamp(r.Record.At), Actor: string(r.Record.Actor),
		Against: string(r.Record.Against), Select: sel, Count: r.Record.Count,
		Progress: replayProgressBody(r.Progress), Failures: make([]replayFailureBody, len(r.Failures)),
	}
	if r.Record.Token != "" {
		token := string(r.Record.Token)
		out.Token = &token
	}
	for i, f := range r.Failures {
		out.Failures[i] = replayFailureBody{
			Call: string(f.Call), Event: string(f.Event), App: string(f.App), Action: f.Action, Reason: string(f.Reason),
		}
		if f.Last != nil {
			last := callAttempt(*f.Last)
			last.Response = nil
			out.Failures[i].Last = &last
		}
	}
	return out, nil
}

// replayProblem maps the errors of replays (ADR-0024 §9).
func replayProblem(err error) (problem, bool) {
	var (
		invalid  *domain.InvalidReplayError
		notFound *domain.ReplayNotFoundError
	)
	switch {
	case errors.As(err, &invalid):
		p := newProblem(http.StatusUnprocessableEntity, "replay_invalid",
			"The replay request is invalid",
			fmt.Sprintf("The request has %d %s. It takes a select and against: original or current. Nothing was replayed.",
				len(invalid.Problems), plural(len(invalid.Problems), "problem", "problems")))
		p.Problems = problemItems(invalid.Problems)
		return p, true
	case errors.Is(err, domain.ErrReplayTooLarge):
		return newProblem(http.StatusUnprocessableEntity, "replay_too_large",
			"Too many failed calls match",
			fmt.Sprintf("A replay takes up to %d failed calls. Narrow it by app, rule, since or until. Nothing was replayed.", domain.MaxReplayCalls)), true
	case errors.Is(err, domain.ErrNothingToReplay):
		return newProblem(http.StatusConflict, "nothing_to_replay",
			"Nothing to replay",
			"No failed call matched that could be replayed: none matched, each was skipped, or each changed first. Nothing was replayed."), true
	case errors.As(err, &notFound):
		return newProblem(http.StatusNotFound, "replay_not_found",
			"Replay not found",
			fmt.Sprintf("No replay has the id %q.", notFound.ID)), true
	default:
		return problem{}, false
	}
}
