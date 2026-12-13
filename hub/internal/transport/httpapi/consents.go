package httpapi

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes of MCP servers' OAuth sign-ins (ADR-0034 §5 to §7, §11):
// starting one from Settings, reading one, and the callback the
// authorization server sends the browser to. pair starts and waits for a
// pairing's.

// resultPath is the dashboard's page the callback redirects to (ADR-0034
// §13).
const resultPath = "/oauth/result"

// startConsent starts a sign-in for the paired MCP server whose serving
// token is {id} (ADR-0034 §7). The operator's: core checks that.
func (a *api) startConsent(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	c, err := a.consents.Start(r.Context(), who, domain.TokenID(r.PathValue("id")))
	var unreachable *domain.MCPUnreachableError
	switch {
	case errors.As(err, &unreachable):
		writeProblem(w, unreachableProblem(unreachable, "No sign-in was started."))
	case err != nil:
		a.fail(w, r, err)
	default:
		w.Header().Set("Location", "/api/v1/consents/"+url.PathEscape(string(c.ID)))
		writeJSON(w, http.StatusCreated, consentBody(c))
	}
}

// readConsent says how a sign-in of either kind stands (ADR-0034 §7). The
// operator's: core checks that.
func (a *api) readConsent(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	c, err := a.consents.Consent(r.Context(), who, domain.ConsentID(r.PathValue("id")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, consentBody(c))
}

// oauthCallback is where the authorization server sends the browser back
// (ADR-0034 §5). It is public: the state in the query is the credential.
// Whatever happens it answers 303 to the dashboard's /oauth/result, with
// the outcome, the app and the reason only, and never a problem. The query
// carries the code and the state, so neither is logged, and the redirect
// sends no Referer.
func (a *api) oauthCallback(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		// The mux routes HEAD here too, and a HEAD must not finish a
		// sign-in.
		w.Header().Set("Allow", http.MethodGet)
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	q := r.URL.Query()
	_, hasIssuer := q["iss"]
	result, err := a.consents.Callback(r.Context(), domain.CallbackAnswer{
		State: domain.Secret(q.Get("state")), Code: domain.Secret(q.Get("code")),
		Error: q.Get("error"), Issuer: q.Get("iss"), HasIssuer: hasIssuer,
	})
	if err != nil {
		a.log.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	}
	w.Header().Set("Location", a.resultURL(result))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(http.StatusSeeOther)
}

// resultURL is the dashboard's /oauth/result for result, on the hub's
// public URL: ?outcome=connected|failed&app=<app>&reason=<reason>, without
// app when the state was unknown and without reason when it connected.
func (a *api) resultURL(result core.CallbackResult) string {
	base := strings.TrimSuffix(a.consents.RedirectURI().String(), domain.CallbackPath)
	query := []string{"outcome=connected"}
	if result.Outcome.State != domain.ConsentDone {
		query[0] = "outcome=failed"
	}
	if result.App != "" {
		query = append(query, "app="+url.QueryEscape(string(result.App)))
	}
	if result.Outcome.State != domain.ConsentDone {
		reason := cmp.Or(result.Outcome.Reason, domain.ConsentExpired)
		query = append(query, "reason="+url.QueryEscape(string(reason)))
	}
	return base + resultPath + "?" + strings.Join(query, "&")
}

// pairingPendingBody is PairingPending: the sign-in a pairing waits for.
type pairingPendingBody struct {
	Consent consentJSON `json:"consent"`
}

// consentJSON is Consent: never its state, verifier or client secret.
type consentJSON struct {
	ID               string  `json:"id"`
	App              string  `json:"app"`
	Token            *string `json:"token"`
	Issuer           string  `json:"issuer"`
	AuthorizationURL string  `json:"authorizationUrl"`
	RedirectURI      string  `json:"redirectUri"`
	ExpiresAt        string  `json:"expiresAt"`
	State            string  `json:"state"`
	Reason           *string `json:"reason"`
	Error            *string `json:"error"`
}

func consentBody(c domain.Consent) consentJSON {
	out := consentJSON{
		ID: string(c.ID), App: string(c.For.App), Issuer: c.Server.Issuer,
		AuthorizationURL: c.AuthorizationURL(), RedirectURI: c.Client.RedirectURI,
		ExpiresAt: timestamp(c.ExpiresAt), State: string(c.Outcome.State),
	}
	if c.For.Token != "" {
		token := string(c.For.Token)
		out.Token = &token
	}
	if c.Outcome.Reason != "" {
		reason := string(c.Outcome.Reason)
		out.Reason = &reason
	}
	if c.Outcome.Error != "" {
		code := c.Outcome.Error
		out.Error = &code
	}
	return out
}

// consentProblem maps the errors of sign-ins (ADR-0034 §11).
func consentProblem(err error) (problem, bool) {
	var (
		unavailable *domain.OAuthUnavailableError
		failed      *domain.ConsentFailedError
		notFound    *domain.ConsentNotFoundError
		tooMany     *domain.TooManyConsentsError
	)
	switch {
	case errors.As(err, &unavailable):
		p := newProblem(http.StatusBadGateway, "oauth_unavailable",
			"The hub can't sign in to the MCP server",
			sentence(unavailable.Error())+". Nothing was stored.")
		p.Reason = string(unavailable.Reason)
		p.AuthorizationServer = unavailable.Issuer
		return p, true
	case errors.As(err, &failed):
		p := newProblem(http.StatusConflict, "consent_failed",
			"The sign-in failed",
			sentence(failed.Error())+". The code was not spent: start a new sign-in.")
		p.Reason = string(failed.Reason)
		p.Error = failed.Code
		return p, true
	case errors.As(err, &notFound):
		return newProblem(http.StatusNotFound, "consent_not_found",
			"Sign-in not found",
			fmt.Sprintf("The hub has no sign-in %s: it expired, or the hub restarted. Start a new one.", notFound.ID)), true
	case errors.As(err, &tooMany):
		seconds := int(math.Ceil(tooMany.RetryAfter.Seconds()))
		p := newProblem(http.StatusTooManyRequests, "too_many_attempts",
			"Too many sign-ins",
			fmt.Sprintf("This pairing code has started as many sign-ins as it may. Finish one of them, or try again in %d seconds.", seconds))
		p.retryAfter = seconds
		return p, true
	default:
		return problem{}, false
	}
}
