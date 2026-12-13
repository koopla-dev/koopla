package httpapi

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The team hub's side of links (ADR-0035 §4, §10): the exchange of a link
// code, the operator's list, and revoking a link.

// link answers POST /api/v1/links, the second public route: the link code
// in the body is the credential (ADR-0007 §6).
func (a *api) link(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code string `json:"code"`
	}
	if !a.readJSON(w, r, &req) {
		return
	}
	created, err := a.access.Link(r.Context(), req.Code)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, linkCreatedBody{Secret: created.Secret, Link: linkBody(created.Link)})
}

func (a *api) links(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	links, err := a.access.Links(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := linkListBody{Links: make([]linkStatusBody, 0, len(links))}
	for _, l := range links {
		out.Links = append(out.Links, linkBody(l))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) revokeLink(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	if err := a.access.RevokeLink(r.Context(), who, domain.LinkName(r.PathValue("name"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type linkStatusBody struct {
	Name       string   `json:"name"`
	TokenID    string   `json:"tokenId"`
	Prefix     string   `json:"prefix"`
	CreatedAt  string   `json:"createdAt"`
	LastUsedAt *string  `json:"lastUsedAt"`
	Apps       []string `json:"apps"`
	Connected  int      `json:"connected"`
}

type linkCreatedBody struct {
	Secret string         `json:"secret"`
	Link   linkStatusBody `json:"link"`
}

type linkListBody struct {
	Links []linkStatusBody `json:"links"`
}

func linkBody(l core.LinkStatus) linkStatusBody {
	body := linkStatusBody{
		Name: string(l.Name), TokenID: string(l.Token.ID), Prefix: l.Token.Prefix,
		CreatedAt: timestamp(l.Token.CreatedAt), Apps: make([]string, len(l.Apps)), Connected: l.Connected,
	}
	if !l.Token.LastUsedAt.IsZero() {
		used := timestamp(l.Token.LastUsedAt)
		body.LastUsedAt = &used
	}
	for i, app := range l.Apps {
		body.Apps[i] = string(app)
	}
	return body
}

// linkProblem maps the errors of links and of the Idempotency-Key
// (ADR-0035 §10).
func linkProblem(err error) (problem, bool) {
	var (
		name      *domain.InvalidLinkNameError
		taken     *domain.LinkNameTakenError
		reserved  *domain.AppIDReservedError
		missing   *domain.LinkNotFoundError
		transport *domain.LinkTransportError
		full      *domain.TooManyLinkedAppsError
		kind      *domain.WrongCodeKindError
		reused    *domain.IdempotencyKeyReusedError
		key       *domain.InvalidIdempotencyKeyError
	)
	switch {
	case errors.As(err, &name):
		return newProblem(http.StatusUnprocessableEntity, "link_name_invalid",
			"The link name is not valid",
			fmt.Sprintf("%q isn't a valid link name. A link name is lower-case letters and digits, starting with a letter, up to %d characters: ada, bo, ci2.", name.Name, domain.MaxLinkNameLength)), true
	case errors.As(err, &taken):
		p := newProblem(http.StatusConflict, "link_name_taken",
			"The link name is taken",
			fmt.Sprintf("This hub has the app %q, which a link named %q would own. Choose another name.", taken.App, taken.Name))
		p.App = string(taken.App)
		return p, true
	case errors.As(err, &reserved):
		p := newProblem(http.StatusUnprocessableEntity, "app_id_reserved",
			"The app id is reserved",
			fmt.Sprintf("App ids that start with %s- belong to the link %q: only its local hub can create them. Pair the app under another id.", reserved.Link, reserved.Link))
		p.App = string(reserved.App)
		return p, true
	case errors.As(err, &missing):
		return newProblem(http.StatusNotFound, "link_not_found",
			"Link not found",
			fmt.Sprintf("This hub never had a link named %q.", missing.Name)), true
	case errors.As(err, &transport):
		p := newProblem(http.StatusForbidden, "forbidden", "Forbidden",
			fmt.Sprintf("A link publishes only websocket apps, and the manifest of %s has the %s transport.", transport.App, transport.Kind))
		p.App = string(transport.App)
		return p, true
	case errors.As(err, &full):
		return newProblem(http.StatusForbidden, "forbidden", "Forbidden",
			fmt.Sprintf("The link %q already has %d apps on this hub, the most a link may have.", full.Link, domain.MaxLinkedApps)), true
	case errors.As(err, &kind):
		detail := "This is a pairing code for an app. Linking takes a link code, made with koopla links code. The code isn't spent."
		if kind.Link {
			detail = "This is a link code. Pairing an app takes a pairing code for an app; a link code links a local hub, with koopla daemon link. The code isn't spent."
		}
		p := newProblem(http.StatusBadRequest, "pairing_code_invalid", "The pairing code is not valid", detail)
		p.Reason = "wrong_kind"
		return p, true
	case errors.As(err, &reused):
		p := newProblem(http.StatusConflict, "idempotency_key_reused",
			"The Idempotency-Key was used for another event",
			fmt.Sprintf("The app published the event %s with this Idempotency-Key and another body. Send a new key for a new event.", reused.Event))
		p.ID = string(reused.Event)
		return p, true
	case errors.As(err, &key):
		return newProblem(http.StatusBadRequest, "idempotency_key_invalid",
			"The Idempotency-Key is not valid",
			fmt.Sprintf("An Idempotency-Key is 1 to %d visible ASCII characters. The event wasn't recorded.", domain.MaxIdempotencyKeyLength)), true
	default:
		return problem{}, false
	}
}
