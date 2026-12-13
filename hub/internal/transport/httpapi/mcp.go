package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"unicode"
	"unicode/utf8"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes of MCP apps (ADR-0025 §8): pairing an MCP server, which pair
// takes in its mcp form, and the operator's sync.

// pair exchanges a pairing code, with the app's manifest (ADR-0007 §4) or
// an MCP server's address (ADR-0025 §7), which may start or wait for an
// OAuth sign-in and then answers 202 (ADR-0034 §6). It is public: the code
// in the body is the credential.
func (a *api) pair(w http.ResponseWriter, r *http.Request) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParsePairingRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	var out core.PairingOutcome
	if req.MCP != nil {
		out, err = a.consents.Pair(r.Context(), req.Code, *req.MCP)
	} else {
		out.Paired, err = a.access.Pair(r.Context(), req.Code, req.Manifest)
	}
	switch {
	case err != nil:
		a.fail(w, r, err)
	case out.Pending != nil:
		// The code isn't spent while the sign-in is pending (ADR-0034 §6).
		writeJSON(w, http.StatusAccepted, pairingPendingBody{Consent: consentBody(*out.Pending)})
	default:
		writeJSON(w, http.StatusCreated, pairedResponse(out.Paired, a.settings.Name()))
	}
}

// syncApp lists an MCP app's tools now, and publishes them when they
// changed (ADR-0025 §4). The operator's: core checks that.
func (a *api) syncApp(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	s, err := a.mcp.Sync(r.Context(), who, domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, mcpSync(s))
}

// setServerCredential sets or replaces the bearer token the hub presents to
// the MCP server a token serves (ADR-0030 §7). The hub lists the server's
// tools with it first and stores it only when that works. The operator's:
// core checks that.
func (a *api) setServerCredential(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseServerCredentialRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	s, err := a.mcp.SetCredential(r.Context(), who, domain.TokenID(r.PathValue("id")), req.Bearer)
	var unreachable *domain.MCPUnreachableError
	switch {
	case errors.As(err, &unreachable):
		writeProblem(w, unreachableProblem(unreachable, "Nothing was stored."))
	case err != nil:
		a.fail(w, r, err)
	default:
		writeJSON(w, http.StatusOK, mcpSync(s))
	}
}

// mcpSyncBody is McpSync.
type mcpSyncBody struct {
	App     string `json:"app"`
	Outcome string `json:"outcome"`
	Version string `json:"version"`
	// Previous is null for the app's first version.
	Previous *string          `json:"previous"`
	Tools    int              `json:"tools"`
	Skipped  []mcpSkipBody    `json:"skipped"`
	Relaxed  []mcpRelaxedBody `json:"relaxed"`
	Rules    appRules         `json:"rules"`
}

type mcpSkipBody struct {
	Tool    string `json:"tool"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type mcpRelaxedBody struct {
	Tool    string `json:"tool"`
	At      string `json:"at"`
	Message string `json:"message"`
}

func mcpSync(s domain.MCPSync) mcpSyncBody {
	out := mcpSyncBody{
		App: string(s.App), Outcome: string(s.Outcome), Version: s.Version.String(), Tools: s.Tools,
		Skipped: make([]mcpSkipBody, len(s.Skipped)), Relaxed: make([]mcpRelaxedBody, len(s.Relaxed)),
		Rules: appRulesBody(s.Rules),
	}
	if s.Previous != nil {
		previous := s.Previous.String()
		out.Previous = &previous
	}
	for i, k := range s.Skipped {
		out.Skipped[i] = mcpSkipBody{Tool: k.Tool, Code: string(k.Code), Message: k.Message}
	}
	for i, p := range s.Relaxed {
		out.Relaxed[i] = mcpRelaxedBody{Tool: p.Tool, At: p.At, Message: p.Message}
	}
	return out
}

// mcpProblem maps the errors of pairing and syncing MCP apps (ADR-0025 §8).
func mcpProblem(err error) (problem, bool) {
	var (
		request     *domain.InvalidPairingRequestError
		managed     *domain.AppManagedError
		notMCP      *domain.NotMCPError
		unreachable *domain.MCPUnreachableError
		credential  *domain.InvalidServerCredentialRequestError
		notServing  *domain.NotServingTokenError
	)
	switch {
	case errors.As(err, &credential):
		p := newProblem(http.StatusUnprocessableEntity, "server_credential_invalid",
			"The server credential is invalid",
			`The request breaks ServerCredentialRequest in hub-api.schema.json: it takes {"bearer": "<token>"}, printable ASCII without spaces, up to 4096 characters. Nothing was stored.`)
		p.Problems = problemItems(credential.Problems)
		return p, true
	case errors.As(err, &notServing):
		return newProblem(http.StatusConflict, "not_serving_token",
			"Not the serving token",
			fmt.Sprintf("The hub calls a paired MCP server under its newest app token with actions:serve, and %s isn't one. Set the credential on that token.", notServing.Token)), true
	case errors.As(err, &request):
		p := newProblem(http.StatusUnprocessableEntity, "pairing_request_invalid",
			"The pairing request is invalid",
			`The request breaks PairingRequest in hub-api.schema.json: it takes {"code", "manifest"} or {"code", "mcp": {"app", "url", "bearer"}} or {"code", "mcp": {"app", "url", "oauth"}}, where bearer and oauth are optional and never both. The code was not spent.`)
		p.Problems = problemItems(request.Problems)
		return p, true
	case errors.As(err, &managed):
		p := newProblem(http.StatusConflict, "app_managed",
			"The hub runs this app",
			fmt.Sprintf("%s is an MCP server the hub's operator runs from its MCP config, so it can't be paired. The code was not spent.", managed.App))
		p.App = string(managed.App)
		return p, true
	case errors.As(err, &notMCP):
		p := newProblem(http.StatusConflict, "not_mcp",
			"Not an MCP app",
			fmt.Sprintf("%s's current manifest has the %s transport. Only an MCP app's tools are synced.", notMCP.App, notMCP.Kind))
		p.App = string(notMCP.App)
		return p, true
	case errors.As(err, &unreachable):
		return unreachableProblem(unreachable, "Nothing was published."), true
	case errors.Is(err, domain.ErrNotServing):
		return newProblem(http.StatusConflict, "not_serving",
			"The app may not receive calls",
			"The hub doesn't sync an app it may not call: a paired MCP server whose app token was revoked, or a stdio one the hub's MCP config no longer declares. Pair it again, or add it back to the config."), true
	default:
		return problem{}, false
	}
}

// unreachableProblem is mcp_unreachable, with what the hub didn't do
// because of it.
func unreachableProblem(err *domain.MCPUnreachableError, nothing string) problem {
	p := newProblem(http.StatusBadGateway, "mcp_unreachable",
		"The MCP server can't be reached",
		sentence(err.Error())+". "+nothing)
	p.Reason = string(err.Reason)
	p.AuthorizationServer = err.AuthorizationServer
	return p
}

// sentence starts s with a capital, as a problem's detail does.
func sentence(s string) string {
	r, n := utf8.DecodeRuneInString(s)
	return string(unicode.ToUpper(r)) + s[n:]
}
