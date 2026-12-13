package mcp_test

import (
	"errors"
	"net/http"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
)

// challenging answers every request with status and the WWW-Authenticate
// header values headers, as a server that needs OAuth does.
func challenging(status int, headers ...string) func(http.Handler) http.Handler {
	return func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			for _, h := range headers {
				w.Header().Add("WWW-Authenticate", h)
			}
			http.Error(w, "unauthorized", status)
		})
	}
}

// TestListFailureCarriesTheChallenge: a list refused with 401 carries the
// Bearer challenge's resource_metadata and scope, or none when the header
// has none, names another scheme or can't be read (ADR-0034 §4); a 403
// carries none.
func TestListFailureCarriesTheChallenge(t *testing.T) {
	t.Parallel()
	const prm = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
	cases := []struct {
		name    string
		status  int
		headers []string
		want    domain.AuthChallenge
	}{
		{
			"metadata and scope", http.StatusUnauthorized,
			[]string{`Bearer resource_metadata="` + prm + `", scope="mail.send mail.read"`},
			domain.AuthChallenge{ResourceMetadata: prm, Scope: []string{"mail.send", "mail.read"}},
		},
		{
			"metadata only", http.StatusUnauthorized,
			[]string{`Bearer resource_metadata="` + prm + `"`},
			domain.AuthChallenge{ResourceMetadata: prm},
		},
		{
			"bearer after another scheme", http.StatusUnauthorized,
			[]string{`Basic realm="mailer"`, `Bearer scope="mail.send"`},
			domain.AuthChallenge{Scope: []string{"mail.send"}},
		},
		{"bearer without parameters", http.StatusUnauthorized, []string{`Bearer realm="mailer"`}, domain.AuthChallenge{}},
		{"no header", http.StatusUnauthorized, nil, domain.AuthChallenge{}},
		{"another scheme", http.StatusUnauthorized, []string{`Basic realm="mailer"`}, domain.AuthChallenge{}},
		{"unreadable", http.StatusUnauthorized, []string{`Bearer resource_metadata="unterminated`}, domain.AuthChallenge{}},
		{"forbidden", http.StatusForbidden, []string{`Bearer resource_metadata="` + prm + `"`}, domain.AuthChallenge{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ts := serveHTTP(t, newServer(&serverHooks{}), true, challenging(tc.status, tc.headers...))
			a := newAdapter(t, mcp.Options{})

			_, err := a.ListTools(t.Context(), "mailer", paired(ts.URL))
			var list *domain.MCPUnreachableError
			if !errors.As(err, &list) || list.Reason != domain.MCPNeedsAuthorization || list.HTTPStatus != tc.status {
				t.Fatalf("ListTools = %v, want authorization with %d", err, tc.status)
			}
			if diff := cmp.Diff(tc.want, list.Challenge, cmpopts.EquateEmpty()); diff != "" {
				t.Errorf("Challenge (-want +got):\n%s", diff)
			}
		})
	}
}
