package oauth

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// refusals are the error codes with which a 400 or 401 refuses a token
// request for good: the grant needs consent again (ADR-0034 §9).
var refusals = []string{"invalid_grant", "invalid_client", "unauthorized_client", "invalid_scope"}

var (
	errNoRefreshToken = errors.New("the grant has no refresh token")
	errTokenAnswer    = errors.New("the token response doesn't parse")
	errNoAccessToken  = errors.New("the token response has no access_token")
	errTokenType      = errors.New("the token response's token_type is not Bearer")
)

// Exchange trades code for tokens at c's token endpoint (ADR-0034 §5 step
// 3), with c's verifier, redirect URI and resource, authenticating as c's
// client. It gets Timeout, and fails with a *domain.TokenRequestError.
func (s *Servers) Exchange(ctx context.Context, c domain.Consent, code domain.Secret) (domain.OAuthTokens, error) {
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code.Reveal()},
		"redirect_uri":  {c.Client.RedirectURI},
		"code_verifier": {c.Verifier.Reveal()},
		"resource":      {c.Resource},
	}
	return s.tokenRequest(ctx, c.Server.TokenEndpoint, form,
		clientAuth{id: c.Client.ClientID, secret: c.Client.ClientSecret, method: c.Client.AuthMethod})
}

// Refresh trades g's refresh token for tokens at g's token endpoint
// (ADR-0034 §9), with g's resource, authenticating as g's client. It gets
// Timeout, and fails with a *domain.TokenRequestError, refused when the
// authorization server answered 400 or 401 with invalid_grant,
// invalid_client, unauthorized_client or invalid_scope. A grant without a
// refresh token fails without a request, not refused.
func (s *Servers) Refresh(ctx context.Context, g domain.OAuthGrant) (domain.OAuthTokens, error) {
	if g.Refresh == "" {
		return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errNoRefreshToken}
	}
	form := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {g.Refresh.Reveal()},
		"resource":      {g.Resource},
	}
	return s.tokenRequest(ctx, g.TokenEndpoint, form, grantAuth(g))
}

// tokenRequest posts form to a token endpoint and reads its answer (RFC
// 6749 §5).
func (s *Servers) tokenRequest(ctx context.Context, endpoint string, form url.Values, auth clientAuth) (domain.OAuthTokens, error) {
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	status, body, err := s.postForm(ctx, endpoint, form, auth)
	switch {
	case err != nil:
		return domain.OAuthTokens{}, &domain.TokenRequestError{Err: err}
	case status != http.StatusOK:
		code := errorCode(body)
		refused := (status == http.StatusBadRequest || status == http.StatusUnauthorized) && slices.Contains(refusals, code)
		return domain.OAuthTokens{}, &domain.TokenRequestError{Refused: refused, Code: code, Err: statusError(status)}
	}
	return readTokens(body)
}

// tokenAnswer is a token endpoint's successful answer (RFC 6749 §5.1).
type tokenAnswer struct {
	AccessToken  string  `json:"access_token"`
	TokenType    string  `json:"token_type"`
	RefreshToken string  `json:"refresh_token"`
	ExpiresIn    seconds `json:"expires_in"`
	Scope        string  `json:"scope"`
}

// readTokens reads a 200's body: it must have an access_token whose
// token_type is Bearer, in any case. Its errors never quote the body.
func readTokens(body []byte) (domain.OAuthTokens, error) {
	var a tokenAnswer
	if json.Unmarshal(body, &a) != nil {
		return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errTokenAnswer}
	}
	switch {
	case a.AccessToken == "":
		return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errNoAccessToken}
	case !strings.EqualFold(a.TokenType, "Bearer"):
		return domain.OAuthTokens{}, &domain.TokenRequestError{Err: errTokenType}
	}
	tokens := domain.OAuthTokens{
		Access:    domain.Secret(a.AccessToken),
		Refresh:   domain.Secret(a.RefreshToken),
		ExpiresIn: time.Duration(a.ExpiresIn) * time.Second,
	}
	if a.Scope != "" {
		tokens.Scope = strings.Fields(a.Scope)
	}
	return tokens, nil
}

// seconds is expires_in: a number of seconds, which some servers send as a
// string. Anything below 1 is 0, for none.
type seconds int64

// maxSeconds keeps a time.Duration of seconds from overflowing.
const maxSeconds = math.MaxInt64 / int64(time.Second)

func (s *seconds) UnmarshalJSON(b []byte) error {
	text := strings.Trim(string(b), `"`)
	if text == "" || text == "null" {
		*s = 0
		return nil
	}
	n, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return errors.New("expires_in is not a whole number")
	}
	*s = seconds(min(max(n, 0), maxSeconds))
	return nil
}

// RevocationError reports a revocation request (RFC 7009) that failed.
type RevocationError struct {
	// TokenType is the token_type_hint of the token the hub asked to
	// revoke: refresh_token or access_token.
	TokenType string
	// Err is why: a request that failed, or the status and error code the
	// authorization server answered.
	Err error
}

func (e *RevocationError) Error() string {
	return "revoking the " + e.TokenType + " failed: " + e.Err.Error()
}

func (e *RevocationError) Unwrap() error { return e.Err }

// Revoke asks g's revocation endpoint to revoke g's refresh token, then its
// access token (RFC 7009, ADR-0034 §10), authenticating as g's client. It
// does nothing when g has no revocation endpoint. Both requests share
// Timeout, both are sent even when the first fails, and it returns the
// first failure as a *RevocationError.
func (s *Servers) Revoke(ctx context.Context, g domain.OAuthGrant) error {
	if g.RevocationEndpoint == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	tokens := []struct {
		token domain.Secret
		hint  string
	}{
		{g.Refresh, "refresh_token"},
		{g.Access, "access_token"},
	}
	var first error
	for _, t := range tokens {
		if t.token == "" {
			continue
		}
		form := url.Values{"token": {t.token.Reveal()}, "token_type_hint": {t.hint}}
		status, body, err := s.postForm(ctx, g.RevocationEndpoint, form, grantAuth(g))
		if err == nil && status != http.StatusOK {
			err = answerError(status, body)
		}
		if err != nil && first == nil {
			first = &RevocationError{TokenType: t.hint, Err: err}
		}
	}
	return first
}

// grantAuth is how the hub authenticates as g's client.
func grantAuth(g domain.OAuthGrant) clientAuth {
	return clientAuth{id: g.ClientID, secret: g.ClientSecret, method: g.AuthMethod}
}
