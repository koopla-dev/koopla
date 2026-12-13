package oauth

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Discover finds the authorization server of the MCP server at serverURL
// (ADR-0034 §4), as MCP 2025-11-25 does: the protected resource metadata
// at the challenge's resource_metadata, then at
// /.well-known/oauth-protected-resource/<path>, then at
// /.well-known/oauth-protected-resource, each of which must name the URL it
// was found for as its resource; then the first authorization server's
// metadata (RFC 8414, then OpenID Connect discovery). There is no fallback
// to 2025-03-26's default paths. It returns the authorization server only
// when it offers S256, has a registration endpoint and every endpoint is
// https:// or loopback http://. All of it gets Timeout. It fails with a
// *domain.OAuthUnavailableError.
func (s *Servers) Discover(ctx context.Context, serverURL string, challenge domain.AuthChallenge) (domain.AuthorizationServer, error) {
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	if !httpsOrLoopback(serverURL) {
		return domain.AuthorizationServer{}, invalid("", "the MCP server's URL must be https://, or http:// on loopback, to sign in with OAuth", nil)
	}
	p := &probe{next: s.client.Transport}
	client := &http.Client{Transport: p, CheckRedirect: s.client.CheckRedirect}

	prm, err := protectedResource(ctx, client, p, serverURL, challenge.ResourceMetadata)
	if err != nil {
		return domain.AuthorizationServer{}, err
	}
	if len(prm.AuthorizationServers) == 0 {
		return domain.AuthorizationServer{}, &domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata}
	}
	issuer := prm.AuthorizationServers[0]
	asm, err := auth.GetAuthServerMetadata(ctx, issuer, client)
	if err != nil {
		if ctx.Err() != nil || p.take() == failed {
			return domain.AuthorizationServer{}, unreachable(issuer, err)
		}
		return domain.AuthorizationServer{}, invalid(issuer,
			"the authorization server's metadata doesn't parse, names another issuer, or names an endpoint that is neither https:// nor loopback http://", err)
	}
	if asm == nil {
		return domain.AuthorizationServer{}, &domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata, Issuer: issuer}
	}
	if err := usable(asm); err != nil {
		return domain.AuthorizationServer{}, err
	}
	return domain.AuthorizationServer{
		Issuer:                asm.Issuer,
		AuthorizationEndpoint: asm.AuthorizationEndpoint,
		TokenEndpoint:         asm.TokenEndpoint,
		RegistrationEndpoint:  asm.RegistrationEndpoint,
		RevocationEndpoint:    asm.RevocationEndpoint,
		IssParameter:          asm.AuthorizationResponseIssParameterSupported,
		AuthMethods:           slices.Clone(asm.TokenEndpointAuthMethodsSupported),
		Resource:              prm.Resource,
		Scope:                 scopes(challenge.Scope, prm.ScopesSupported, asm.ScopesSupported),
	}, nil
}

// protectedResource fetches the first protected resource metadata it finds
// at prmURLs. When none is found it fails with metadata_invalid if one was
// answered but refused, else unreachable if one couldn't be fetched, else
// no_metadata.
func protectedResource(ctx context.Context, client *http.Client, p *probe, serverURL, challengeURL string) (*oauthex.ProtectedResourceMetadata, error) {
	var refused, failure error
	for _, c := range prmURLs(challengeURL, serverURL) {
		prm, err := oauthex.GetProtectedResourceMetadata(ctx, c.metadata, c.resource, client)
		outcome := p.take()
		switch {
		case err == nil:
			return prm, nil
		case ctx.Err() != nil:
			return nil, unreachable("", err)
		case outcome == failed:
			failure = err
		case outcome == missing:
		default:
			refused = err
		}
	}
	switch {
	case refused != nil:
		return nil, invalid("",
			"the protected resource metadata doesn't parse, names another resource, or names an authorization server that is neither https:// nor loopback http://", refused)
	case failure != nil:
		return nil, unreachable("", failure)
	default:
		return nil, &domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata}
	}
}

// prmURL is a URL protected resource metadata may be at, with the resource
// it must name there (RFC 9728 §3.3).
type prmURL struct {
	metadata string
	resource string
}

// prmURLs returns where to look for serverURL's protected resource
// metadata, in order (MCP 2025-11-25): the challenge's URL, the well-known
// URL with serverURL's path, and the well-known URL at the root, whose
// resource is serverURL's origin.
func prmURLs(challengeURL, serverURL string) []prmURL {
	var urls []prmURL
	if challengeURL != "" {
		urls = append(urls, prmURL{metadata: challengeURL, resource: serverURL})
	}
	u, err := url.Parse(serverURL)
	if err != nil {
		return urls
	}
	origin := url.URL{Scheme: u.Scheme, Host: u.Host}
	wellKnown := origin
	if path := strings.Trim(u.Path, "/"); path != "" {
		wellKnown.Path = "/.well-known/oauth-protected-resource/" + path
		urls = append(urls, prmURL{metadata: wellKnown.String(), resource: serverURL})
	}
	wellKnown.Path = "/.well-known/oauth-protected-resource"
	return append(urls, prmURL{metadata: wellKnown.String(), resource: origin.String()})
}

// usable checks what the hub needs of an authorization server (ADR-0034
// §4): S256, a registration endpoint, and every endpoint https:// or
// loopback http://, the authorization endpoint included.
func usable(asm *oauthex.AuthServerMeta) error {
	if !slices.Contains(asm.CodeChallengeMethodsSupported, "S256") {
		return &domain.OAuthUnavailableError{Reason: domain.OAuthNoPKCE, Issuer: asm.Issuer}
	}
	if asm.RegistrationEndpoint == "" {
		return &domain.OAuthUnavailableError{Reason: domain.OAuthNoRegistration, Issuer: asm.Issuer}
	}
	endpoints := []struct {
		name, url string
		required  bool
	}{
		{"authorization_endpoint", asm.AuthorizationEndpoint, true},
		{"token_endpoint", asm.TokenEndpoint, true},
		{"registration_endpoint", asm.RegistrationEndpoint, true},
		{"revocation_endpoint", asm.RevocationEndpoint, false},
	}
	for _, e := range endpoints {
		switch {
		case e.url == "" && e.required:
			return invalid(asm.Issuer, "the authorization server's metadata has no "+e.name, nil)
		case e.url != "" && !httpsOrLoopback(e.url):
			return invalid(asm.Issuer, "the authorization server's "+e.name+" must be https://, or http:// on loopback", nil)
		}
	}
	return nil
}

// httpsOrLoopback reports whether raw is an absolute https:// URL, or an
// http:// one on a loopback host, as MCP requires of every OAuth endpoint.
func httpsOrLoopback(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && domain.LoopbackHost(u.Hostname()))
}

// scopes is what the hub asks for (ADR-0034 §4): the challenge's scope,
// else the resource's scopes_supported, else none, with offline_access
// added when the authorization server lists it.
func scopes(challenge, resource, server []string) []string {
	var out []string
	switch {
	case len(challenge) > 0:
		out = slices.Clone(challenge)
	case len(resource) > 0:
		out = slices.Clone(resource)
	}
	if slices.Contains(server, domain.OfflineAccess) && !slices.Contains(out, domain.OfflineAccess) {
		out = append(out, domain.OfflineAccess)
	}
	return out
}

func invalid(issuer, detail string, err error) *domain.OAuthUnavailableError {
	return &domain.OAuthUnavailableError{Reason: domain.OAuthMetadataInvalid, Issuer: issuer, Detail: detail, Err: err}
}

func unreachable(issuer string, err error) *domain.OAuthUnavailableError {
	return &domain.OAuthUnavailableError{Reason: domain.OAuthUnreachable, Issuer: issuer, Err: err}
}

// outcome is how the last request the SDK sent was answered. The SDK's
// discovery errors say a status only in their text, so the adapter reads it
// on the way: it tells a server that can't be reached from metadata that
// is missing or wrong.
type outcome int

const (
	// unsent: no request went out, as when the SDK refused the URL.
	unsent outcome = iota
	// failed: no answer (a connection that failed, a timeout, egress
	// refusing the URL), or a 5xx.
	failed
	// missing: an answer other than 200 and 5xx, a 3xx included.
	missing
	// answered: 200.
	answered
)

// probe is a RoundTripper that records the outcome of the last request
// sent through it.
type probe struct {
	next http.RoundTripper
	mu   sync.Mutex
	last outcome
}

func (p *probe) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := p.next.RoundTrip(req)
	o := answered
	switch {
	case err != nil || resp.StatusCode >= http.StatusInternalServerError:
		o = failed
	case resp.StatusCode != http.StatusOK:
		o = missing
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.last = o
	return resp, err
}

// take returns the last outcome, and forgets it.
func (p *probe) take() outcome {
	p.mu.Lock()
	defer p.mu.Unlock()
	o := p.last
	p.last = unsent
	return o
}
