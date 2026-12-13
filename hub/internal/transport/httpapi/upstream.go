package httpapi

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The local hub's link to a team hub (ADR-0035 §8): GET, PUT and DELETE
// /api/v1/upstream. Only a hub started with --home has an Upstream; on any
// other the routes answer not_found.

func (a *api) upstreamState(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if a.upstream == nil {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	state, err := a.upstream.State(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, upstreamBody(state))
}

func (a *api) setUpstream(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if a.upstream == nil {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		a.fail(w, r, err)
		return
	}
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseUpstreamRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	state, err := a.upstream.Set(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, upstreamBody(state))
}

func (a *api) unlink(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if a.upstream == nil {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	force := false
	if raw := r.URL.Query().Get("force"); raw != "" {
		var err error
		if force, err = strconv.ParseBool(raw); err != nil {
			writeProblem(w, newProblem(http.StatusBadRequest, "query_invalid",
				"The query is not valid", "force is true or false."))
			return
		}
	}
	out, err := a.upstream.Unlink(r.Context(), who, force)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	body := upstreamUnlinkedBody{
		Apps: make([]string, len(out.Apps)), Sent: out.Sent, Dropped: out.Dropped, Forced: out.Forced, Revoked: out.Revoked,
	}
	if out.Hub != "" {
		body.Hub, body.Link = &out.Hub, ptr(string(out.Link))
	}
	for i, app := range out.Apps {
		body.Apps[i] = string(app)
	}
	writeJSON(w, http.StatusOK, body)
}

type upstreamStateBody struct {
	State   string             `json:"state"`
	Since   *string            `json:"since"`
	Hub     *string            `json:"hub"`
	Link    *string            `json:"link"`
	Apps    []upstreamAppBody  `json:"apps"`
	Outbox  upstreamOutboxBody `json:"outbox"`
	Reason  *string            `json:"reason"`
	Error   *upstreamErrorBody `json:"error"`
	RetryAt *string            `json:"retryAt"`
}

type upstreamAppBody struct {
	App     string `json:"app"`
	As      string `json:"as"`
	Online  bool   `json:"online"`
	Session bool   `json:"session"`
}

type upstreamOutboxBody struct {
	Waiting int `json:"waiting"`
	Failed  int `json:"failed"`
}

type upstreamErrorBody struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

type upstreamUnlinkedBody struct {
	Hub     *string  `json:"hub"`
	Link    *string  `json:"link"`
	Apps    []string `json:"apps"`
	Sent    int      `json:"sent"`
	Dropped int      `json:"dropped"`
	Forced  bool     `json:"forced"`
	Revoked bool     `json:"revoked"`
}

func upstreamBody(s domain.UpstreamStatus) upstreamStateBody {
	out := upstreamStateBody{
		State: string(s.State), Apps: make([]upstreamAppBody, len(s.Apps)),
		Outbox: upstreamOutboxBody{Waiting: s.Waiting, Failed: s.Failed},
	}
	if !s.Since.IsZero() {
		out.Since = ptr(timestamp(s.Since))
	}
	if s.Hub != "" {
		out.Hub, out.Link = ptr(s.Hub), ptr(string(s.Link))
	}
	if s.Revoked {
		out.Reason = ptr("revoked")
	}
	if s.Error != nil {
		out.Error = &upstreamErrorBody{Code: string(s.Error.Code), Detail: s.Error.Detail}
	}
	if !s.RetryAt.IsZero() {
		out.RetryAt = ptr(timestamp(s.RetryAt))
	}
	for i, app := range s.Apps {
		out.Apps[i] = upstreamAppBody{App: string(app.App), As: string(app.As), Online: app.Online, Session: app.Session}
	}
	return out
}

func ptr[T any](v T) *T { return &v }

// upstreamProblem maps the errors of the local hub's link (ADR-0035 §8).
// The team hub's own problems come back with their status and code, and a
// detail that names the team hub.
func upstreamProblem(err error) (problem, bool) {
	var (
		invalid     *domain.InvalidUpstreamRequestError
		exists      *domain.UpstreamExistsError
		unreachable *domain.UpstreamUnreachableError
		upstream    *domain.UpstreamProblemError
	)
	switch {
	case errors.As(err, &invalid):
		p := newProblem(http.StatusUnprocessableEntity, "upstream_request_invalid",
			"The link request is invalid",
			"The request breaks UpstreamRequest in hub-api.schema.json, or names what this hub can't share. Nothing was sent to the team hub, so the code isn't spent.")
		p.Problems = problemItems(invalid.Problems)
		return p, true
	case errors.Is(err, domain.ErrNotLinked):
		return newProblem(http.StatusUnprocessableEntity, "upstream_request_invalid",
			"The link request is invalid",
			"This hub isn't linked to a team hub, so linking takes a code from the team hub's operator."), true
	case errors.As(err, &exists):
		return newProblem(http.StatusConflict, "upstream_exists",
			"This hub is linked to another team hub",
			fmt.Sprintf("This hub is linked to %s, and links to one team hub at a time. Unlink first.", exists.Hub)), true
	case errors.As(err, &unreachable):
		return newProblem(http.StatusBadGateway, "upstream_unreachable",
			"The team hub can't be reached",
			unreachable.Cause.Detail+"."), true
	case errors.Is(err, domain.ErrUpstreamUnsupported):
		return newProblem(http.StatusBadGateway, "upstream_unsupported",
			"The team hub can't take links",
			"It answers as a Koopla hub, but its koopla-hub is from before links."), true
	case errors.As(err, &upstream):
		return teamProblem(upstream), true
	default:
		return problem{}, false
	}
}

// teamProblem passes the team hub's refusal of a link code through, with
// its code and a detail that names the team hub (ADR-0035 §8). Any other
// refusal is upstream_unreachable: the team hub didn't do what was asked.
func teamProblem(e *domain.UpstreamProblemError) problem {
	detail := domain.UpstreamHost(e.Hub) + " answered: " + e.Detail
	var p problem
	switch e.Code {
	case "pairing_code_invalid":
		p = newProblem(http.StatusBadRequest, "pairing_code_invalid", "The team hub refused the link code", detail)
		p.Reason = e.Reason
	case "pairing_code_expired":
		p = newProblem(http.StatusGone, "pairing_code_expired", "The team hub refused the link code", detail)
	case "pairing_code_used":
		p = newProblem(http.StatusGone, "pairing_code_used", "The team hub refused the link code", detail)
	case "too_many_attempts":
		p = newProblem(http.StatusTooManyRequests, "too_many_attempts", "The team hub refuses links for now", detail)
		p.retryAfter = int(math.Ceil(e.RetryAfter.Seconds()))
	default:
		p = newProblem(http.StatusBadGateway, "upstream_unreachable", "The team hub refused the request",
			fmt.Sprintf("%s answered %d %s: %s", domain.UpstreamHost(e.Hub), e.Status, e.Code, e.Detail))
	}
	return p
}
