package oauth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// clientURI is the client_uri the hub registers with.
const clientURI = "https://koopla.dev"

// Register registers the hub at as's registration endpoint (RFC 7591) as a
// public client whose one redirect URI is client.RedirectURI (ADR-0034 §4):
// a native application for a loopback redirect URI, a web one otherwise.
// When the authorization server issues a client secret anyway, the
// registration keeps it and the method the server returned, or
// client_secret_basic when it returned none. It gets Timeout, and fails
// with a *domain.OAuthUnavailableError: registration_refused for an answer
// other than 2xx and 5xx or one the hub can't use, unreachable otherwise.
//
// It sends the request itself rather than through oauthex.RegisterClient,
// whose errors quote the answer's body, which may hold a client secret.
func (s *Servers) Register(ctx context.Context, as domain.AuthorizationServer, client domain.ClientMetadata) (domain.ClientRegistration, error) {
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	appType := "web"
	if client.RedirectURI.Loopback() {
		appType = "native"
	}
	payload, err := json.Marshal(&oauthex.ClientRegistrationMetadata{
		ClientName:              client.Name,
		ClientURI:               clientURI,
		RedirectURIs:            []string{client.RedirectURI.String()},
		GrantTypes:              []string{"authorization_code", "refresh_token"},
		ResponseTypes:           []string{"code"},
		TokenEndpointAuthMethod: domain.AuthMethodNone,
		ApplicationType:         appType,
	})
	if err != nil {
		return domain.ClientRegistration{}, refusedRegistration(as.Issuer, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, as.RegistrationEndpoint, bytes.NewReader(payload))
	if err != nil {
		return domain.ClientRegistration{}, refusedRegistration(as.Issuer, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	status, body, err := s.send(req)
	switch {
	case err != nil || status >= http.StatusInternalServerError:
		return domain.ClientRegistration{}, unreachable(as.Issuer, errors.Join(statusError(status), err))
	case status != http.StatusOK && status != http.StatusCreated:
		return domain.ClientRegistration{}, refusedRegistration(as.Issuer, answerError(status, body))
	}
	var resp oauthex.ClientRegistrationResponse
	if err := json.Unmarshal(body, &resp); err != nil || resp.ClientID == "" {
		return domain.ClientRegistration{}, refusedRegistration(as.Issuer, errors.New("the registration's answer has no client_id, or doesn't parse"))
	}
	method, err := authMethod(resp.TokenEndpointAuthMethod, resp.ClientSecret != "")
	if err != nil {
		return domain.ClientRegistration{}, refusedRegistration(as.Issuer, err)
	}
	return domain.ClientRegistration{
		Issuer:       as.Issuer,
		RedirectURI:  client.RedirectURI.String(),
		ClientID:     resp.ClientID,
		ClientSecret: domain.Secret(resp.ClientSecret),
		AuthMethod:   method,
	}, nil
}

// authMethod is how the hub authenticates with a registration whose
// answer named method and did or didn't issue a secret: the method named,
// none when it named none and issued no secret, client_secret_basic (RFC
// 7591 §2's default) when it issued one.
func authMethod(method string, secret bool) (string, error) {
	switch method {
	case "":
		if secret {
			return domain.AuthMethodBasic, nil
		}
		return domain.AuthMethodNone, nil
	case domain.AuthMethodNone:
		return method, nil
	case domain.AuthMethodBasic, domain.AuthMethodPost:
		if !secret {
			return "", fmt.Errorf("the registration names %s but issued no client_secret", method)
		}
		return method, nil
	default:
		return "", errAuthMethod
	}
}

func refusedRegistration(issuer string, err error) *domain.OAuthUnavailableError {
	return &domain.OAuthUnavailableError{Reason: domain.OAuthRegistrationRefused, Issuer: issuer, Err: err}
}

// oauthError is the error part of an authorization server's answer (RFC
// 6749 §5.2, RFC 7591 §3.2.2).
type oauthError struct {
	Error string `json:"error"`
}

// errorCode returns body's error code, cleaned by domain.CleanOAuthError,
// or "".
func errorCode(body []byte) string {
	var e oauthError
	if json.Unmarshal(body, &e) != nil {
		return ""
	}
	return domain.CleanOAuthError(e.Error)
}

// answerError describes an answer by its status and its error code alone,
// never its body.
func answerError(status int, body []byte) error {
	if code := errorCode(body); code != "" {
		return fmt.Errorf("the authorization server answered %d with %s", status, code)
	}
	return statusError(status)
}

// statusError describes an answer's status, or is nil when there was none.
func statusError(status int) error {
	if status == 0 {
		return nil
	}
	return fmt.Errorf("the authorization server answered %d", status)
}
