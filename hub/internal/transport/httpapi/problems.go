package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// problem is an RFC 9457 problem details object with the API's extension
// members: code always, and app, version, scope, rule and problems for some
// codes.
type problem struct {
	Type     string        `json:"type"`
	Title    string        `json:"title"`
	Status   int           `json:"status"`
	Detail   string        `json:"detail"`
	Code     string        `json:"code"`
	App      string        `json:"app,omitempty"`
	Version  string        `json:"version,omitempty"`
	Scope    string        `json:"scope,omitempty"`
	Role     string        `json:"role,omitempty"`
	ID       string        `json:"id,omitempty"`
	Revision *int          `json:"revision,omitempty"`
	Problems []problemItem `json:"problems,omitempty"`
	Rule     string        `json:"rule,omitempty"`
	// Reason says why mcp_unreachable, oauth_unavailable or
	// consent_failed, or that a pairing_code_invalid is of the other kind
	// (wrong_kind).
	Reason string `json:"reason,omitempty"`
	// AuthorizationServer is the issuer the hub can sign in to, for
	// mcp_unreachable and oauth_unavailable (ADR-0034 §6).
	AuthorizationServer string `json:"authorizationServer,omitempty"`
	// Error is the authorization server's error code, for consent_failed
	// with the reason refused.
	Error string `json:"error,omitempty"`
	// Digest is the active rule's digest for draft_stale: a JSON string,
	// or null when there is none.
	Digest json.RawMessage `json:"digest,omitempty"`

	// retryAfter is sent as the Retry-After header, in whole seconds.
	retryAfter int
}

// problemItem is one of the checker's problems, as the fixtures write them.
type problemItem struct {
	Code    string `json:"code"`
	At      string `json:"at"`
	Message string `json:"message"`
}

func newProblem(status int, code, title, detail string) problem {
	return problem{
		Type:   "https://koopla.dev/docs/errors/" + strings.ReplaceAll(code, "_", "-"),
		Title:  title,
		Status: status,
		Detail: detail,
		Code:   code,
	}
}

func writeProblem(w http.ResponseWriter, p problem) {
	if p.Status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	if p.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(p.retryAfter))
	}
	writeBody(w, p.Status, "application/problem+json", p)
}

// problemFor maps an error from core to its problem (ADR-0005 §6, ADR-0007
// §8). known is false for errors the API has no problem for; they become
// internal.
func problemFor(err error) (p problem, known bool) {
	// Links before access: a code of the wrong kind is also an invalid one.
	if p, ok := linkProblem(err); ok {
		return p, true
	}
	if p, ok := upstreamProblem(err); ok {
		return p, true
	}
	if p, ok := accessProblem(err); ok {
		return p, true
	}
	if p, ok := membersProblem(err); ok {
		return p, true
	}
	if p, ok := rulesProblem(err); ok {
		return p, true
	}
	if p, ok := eventLogProblem(err); ok {
		return p, true
	}
	if p, ok := replayProblem(err); ok {
		return p, true
	}
	var tokenRequest *domain.InvalidTokenRequestError
	if errors.As(err, &tokenRequest) {
		p := newProblem(http.StatusUnprocessableEntity, "token_request_invalid",
			"The token request is invalid",
			`The request breaks TokenRequest in hub-api.schema.json: it takes {"kind": "ci", "app": "<app id>"}. No token was created.`)
		p.Problems = problemItems(tokenRequest.Problems)
		return p, true
	}
	if p, ok := holdProblem(err); ok {
		return p, true
	}
	if p, ok := draftProblem(err); ok {
		return p, true
	}
	if p, ok := mcpProblem(err); ok {
		return p, true
	}
	if p, ok := consentProblem(err); ok {
		return p, true
	}
	if p, ok := socketProblem(err); ok {
		return p, true
	}
	var webhook *domain.InvalidWebhookError
	if errors.As(err, &webhook) {
		p := newProblem(http.StatusUnprocessableEntity, "webhook_invalid",
			"The webhook settings are invalid",
			"The request breaks AuditWebhookRequest in hub-api.schema.json: url must be an absolute http or https URL, and enabling needs one. Nothing was changed.")
		p.Problems = problemItems(webhook.Problems)
		return p, true
	}
	var (
		invalid  *domain.InvalidManifestError
		conflict *domain.VersionConflictError
		notFound *domain.NotFoundError
	)
	switch {
	case errors.As(err, &invalid):
		return problemManifestInvalid(invalid), true
	case errors.Is(err, domain.ErrNotJSON), errors.Is(err, domain.ErrEventNotJSON), errors.Is(err, domain.ErrRulesNotJSON),
		errors.Is(err, domain.ErrWebhookNotJSON), errors.Is(err, domain.ErrRequestNotJSON), errors.Is(err, domain.ErrTokenRequestNotJSON),
		errors.Is(err, domain.ErrReplayNotJSON), errors.Is(err, domain.ErrPairingRequestNotJSON),
		errors.Is(err, domain.ErrServerCredentialRequestNotJSON), errors.Is(err, domain.ErrUpstreamRequestNotJSON):
		return problemNotJSON(), true
	case errors.As(err, &conflict):
		p := newProblem(http.StatusConflict, "version_conflict",
			"This version is already published",
			fmt.Sprintf("%s %s is already published with a different manifest. A version never changes: publish the change under a new version.", conflict.App, conflict.Version))
		p.App, p.Version = string(conflict.App), conflict.Version
		return p, true
	case errors.As(err, &notFound) && notFound.Version == "":
		p := newProblem(http.StatusNotFound, "app_not_found",
			"App not found",
			fmt.Sprintf("No app with the id %q has published a manifest to this hub.", notFound.App))
		p.App = string(notFound.App)
		return p, true
	case errors.As(err, &notFound):
		p := newProblem(http.StatusNotFound, "manifest_not_found",
			"Manifest not found",
			fmt.Sprintf("%s has not published version %q to this hub.", notFound.App, notFound.Version))
		p.App, p.Version = string(notFound.App), notFound.Version
		return p, true
	default:
		return newProblem(http.StatusInternalServerError, "internal",
			"Something went wrong",
			"The hub could not complete the request. Its log has the details."), false
	}
}

// accessProblem maps the errors of authentication, authorisation and
// pairing (ADR-0007 §8).
func accessProblem(err error) (problem, bool) {
	var (
		forbidden *domain.ForbiddenError
		tooMany   *domain.TooManyAttemptsError
		badScope  *domain.InvalidScopeError
		noToken   *domain.TokenNotFoundError
		noCode    *domain.PairingCodeNotFoundError
	)
	switch {
	case errors.Is(err, domain.ErrUnauthenticated):
		return newProblem(http.StatusUnauthorized, "unauthenticated",
			"Authentication required",
			"Send a token in the Authorization header as Bearer <token>. If the app's token was revoked, run koopla pair again."), true
	case errors.As(err, &forbidden):
		return problemForbidden(forbidden), true
	case errors.Is(err, domain.ErrPairingCodeInvalid):
		return newProblem(http.StatusBadRequest, "pairing_code_invalid",
			"The pairing code is not valid",
			"Check the code, which looks like KPL-7Q4-M2X, or create a new one in the hub's Settings."), true
	case errors.Is(err, domain.ErrPairingCodeExpired):
		return newProblem(http.StatusGone, "pairing_code_expired",
			"The pairing code has expired",
			"A code works for 10 minutes. Create a new one in the hub's Settings."), true
	case errors.Is(err, domain.ErrPairingCodeUsed):
		return newProblem(http.StatusGone, "pairing_code_used",
			"The pairing code was already used",
			"A code works once. Create a new one in the hub's Settings."), true
	case errors.As(err, &tooMany):
		seconds := int(math.Ceil(tooMany.RetryAfter.Seconds()))
		p := newProblem(http.StatusTooManyRequests, "too_many_attempts",
			"Too many pairing attempts",
			fmt.Sprintf("The hub refuses pairing for now after too many wrong codes. Try again in %d seconds.", seconds))
		p.retryAfter = seconds
		return p, true
	case errors.As(err, &badScope):
		p := newProblem(http.StatusUnprocessableEntity, "scope_invalid",
			"The scope is not valid",
			fmt.Sprintf("This hub does not grant %q. It grants contracts:publish, contracts:check, actions:serve, events:publish, and actions:call:<app> for an app it has.", badScope.Scope))
		p.Scope = badScope.Scope
		return p, true
	case errors.As(err, &noToken):
		return newProblem(http.StatusNotFound, "token_not_found",
			"Token not found",
			fmt.Sprintf("No app or CI token has the id %q.", noToken.ID)), true
	case errors.As(err, &noCode):
		return newProblem(http.StatusNotFound, "pairing_code_not_found",
			"Pairing code not found",
			fmt.Sprintf("No pairing code has the id %q. Codes are deleted a day after they expire.", noCode.ID)), true
	default:
		return problem{}, false
	}
}

// rulesProblem maps the errors of events and rules (ADR-0010 §9).
func rulesProblem(err error) (problem, bool) {
	var (
		event   *domain.InvalidEventError
		rules   *domain.InvalidRulesError
		changed *domain.RulesChangedError
		missing *domain.RevisionNotFoundError
	)
	switch {
	case errors.As(err, &event):
		detail := "The event breaks the event message schema of the Koopla spec. The hub did not record it."
		if event.ID != "" {
			detail = "The event breaks its app's contract. The hub recorded it with these problems, and it matched no rule."
		}
		p := newProblem(http.StatusUnprocessableEntity, "event_invalid", "The event is invalid", detail)
		p.ID, p.Problems = string(event.ID), problemItems(event.Problems)
		return p, true
	case errors.As(err, &rules):
		p := newProblem(http.StatusUnprocessableEntity, "rules_invalid",
			"The rules are invalid",
			fmt.Sprintf("The rule set has %d %s. Nothing was applied.", len(rules.Problems), plural(len(rules.Problems), "problem", "problems")))
		p.Problems = problemItems(rules.Problems)
		return p, true
	case errors.As(err, &changed):
		p := newProblem(http.StatusConflict, "rules_changed",
			"The rules changed since the plan",
			fmt.Sprintf("The plan was made against revision %d, and revision %d is active now. Plan again.", changed.BasedOn, changed.Revision))
		p.Revision = &changed.Revision
		return p, true
	case errors.As(err, &missing):
		p := newProblem(http.StatusNotFound, "revision_not_found",
			"Revision not found",
			fmt.Sprintf("The rule set has no revision %d.", missing.Revision))
		p.Revision = &missing.Revision
		return p, true
	case errors.Is(err, domain.ErrContractsChanged):
		return newProblem(http.StatusConflict, "contracts_changed",
			"A contract changed during the check",
			"An app published a new manifest while the rules were checked against it. Apply again."), true
	default:
		return problem{}, false
	}
}

// eventLogProblem maps the errors of the Events feed's reads (ADR-0015 §3,
// §5).
func eventLogProblem(err error) (problem, bool) {
	var (
		query    *domain.InvalidQueryError
		notFound *domain.EventNotFoundError
	)
	switch {
	case errors.As(err, &query):
		p := newProblem(http.StatusBadRequest, "query_invalid",
			"The query is invalid",
			fmt.Sprintf("The query has %d %s. Each parameter is given once, with a value hub-api.schema.json allows.",
				len(query.Problems), plural(len(query.Problems), "problem", "problems")))
		p.Problems = problemItems(query.Problems)
		return p, true
	case errors.As(err, &notFound):
		return newProblem(http.StatusNotFound, "event_not_found",
			"Event not found",
			fmt.Sprintf("No event has the id %q. Events are kept for 7 days.", notFound.ID)), true
	default:
		return problem{}, false
	}
}

func problemItems(problems []validate.Problem) []problemItem {
	out := make([]problemItem, len(problems))
	for i, p := range problems {
		out[i] = problemItem{Code: string(p.Code), At: p.At, Message: p.Message}
	}
	return out
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func problemForbidden(e *domain.ForbiddenError) problem {
	var detail string
	switch {
	case e.Scope != "":
		detail = fmt.Sprintf("This token lacks the %s scope. Pair the app again with a code that grants it.", e.Scope)
	case e.App != "":
		detail = fmt.Sprintf("This token acts for another app than %q.", e.App)
	case e.Role != "":
		detail = fmt.Sprintf("This needs the %s role, which you don't have.", e.Role)
	default:
		detail = "Only the hub's operator may do this."
	}
	p := newProblem(http.StatusForbidden, "forbidden", "Forbidden", detail)
	p.Scope, p.App, p.Role = string(e.Scope), string(e.App), string(e.Role)
	return p
}

func problemNotJSON() problem {
	return newProblem(http.StatusBadRequest, "not_json",
		"The request body is not JSON",
		"Send the request body as one JSON document of the shape the endpoint takes.")
}

func problemCrossOrigin() problem {
	return newProblem(http.StatusForbidden, "cross_origin",
		"Cross-origin request refused",
		"The hub takes writes from browsers on its own origin only.")
}

func problemManifestInvalid(e *domain.InvalidManifestError) problem {
	p := newProblem(http.StatusUnprocessableEntity, "manifest_invalid",
		"The manifest is invalid",
		fmt.Sprintf("The manifest breaks %d %s of the Koopla spec.", len(e.Problems), plural(len(e.Problems), "rule", "rules")))
	p.Problems = problemItems(e.Problems)
	return p
}

func problemUnsupportedMediaType() problem {
	return newProblem(http.StatusUnsupportedMediaType, "unsupported_media_type",
		"Unsupported media type",
		"Send the request body with Content-Type: application/json.")
}

func problemTooLarge(limit int64) problem {
	size := "1 MiB"
	if limit < maxBody {
		size = fmt.Sprintf("%d KiB", limit>>10)
	}
	return newProblem(http.StatusRequestEntityTooLarge, "too_large",
		"The request body is too large",
		"Send at most "+size+".")
}

func problemNotFound(method, path string) problem {
	return newProblem(http.StatusNotFound, "not_found",
		"Not found",
		fmt.Sprintf("No API endpoint answers %s %s.", method, path))
}
