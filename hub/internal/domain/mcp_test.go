package domain_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestMCPServerCheck(t *testing.T) {
	t.Parallel()

	good := domain.MCPServer{
		App:     "mailer",
		Command: "node",
		Args:    []string{"/opt/mailer/dist/main.js", "--stdio"},
		Env:     map[string]string{"MAILER_OUTBOX": "/var/lib/mailer/outbox.jsonl"},
		Cwd:     "/opt/mailer",
	}
	if err := good.Check(); err != nil {
		t.Fatalf("Check(%+v) = %v, want nil", good, err)
	}

	tests := []struct {
		name   string
		change func(*domain.MCPServer)
		want   string // in the reason
	}{
		{"an app id with a capital", func(s *domain.MCPServer) { s.App = "Mailer" }, "app id"},
		{"an app id with an underscore", func(s *domain.MCPServer) { s.App = "mail_er" }, "app id"},
		{"an app id of 64 characters", func(s *domain.MCPServer) { s.App = domain.AppID("a" + strings.Repeat("b", 63)) }, "app id"},
		{"no command", func(s *domain.MCPServer) { s.Command = "" }, "command"},
		{"a relative cwd", func(s *domain.MCPServer) { s.Cwd = "opt/mailer" }, "cwd"},
		{"no cwd", func(s *domain.MCPServer) { s.Cwd = "" }, "cwd"},
		{"an empty env name", func(s *domain.MCPServer) { s.Env = map[string]string{"": "x"} }, "env"},
		{"an env name with =", func(s *domain.MCPServer) { s.Env = map[string]string{"A=B": "x"} }, "env"},
		{"an env value with NUL", func(s *domain.MCPServer) { s.Env = map[string]string{"A": "x\x00y"} }, "env"},
	}
	for _, tt := range tests {
		s := good
		s.Env = map[string]string{}
		tt.change(&s)
		err := s.Check()
		var config *domain.MCPConfigError
		if !errors.As(err, &config) {
			t.Errorf("%s: Check() = %v, want an *MCPConfigError", tt.name, err)
			continue
		}
		if config.Entry != string(s.App) || !strings.Contains(config.Reason, tt.want) {
			t.Errorf("%s: Check() = %+v, want entry %q and a reason about %s", tt.name, config, s.App, tt.want)
		}
		if !strings.Contains(err.Error(), string(s.App)) {
			t.Errorf("%s: %q doesn't name the entry", tt.name, err)
		}
	}
}

func TestMCPConfigErrorNamesTheFile(t *testing.T) {
	t.Parallel()

	err := &domain.MCPConfigError{Reason: "it is not JSON"}
	if got, want := err.Error(), "MCP config: it is not JSON"; got != want {
		t.Errorf("Error() = %q, want %q", got, want)
	}
}

func TestTransportStdio(t *testing.T) {
	t.Parallel()

	tests := []struct {
		to   domain.Transport
		want bool
	}{
		{domain.Transport{Kind: domain.TransportMCP}, true},
		{domain.Transport{Kind: domain.TransportMCP, URL: "http://127.0.0.1:4101/mcp"}, false},
		{domain.Transport{Kind: domain.TransportHTTP, URL: "https://invoicer.example/rpc"}, false},
		{domain.Transport{Kind: domain.TransportWebSocket}, false},
	}
	for _, tt := range tests {
		if got := tt.to.Stdio(); got != tt.want {
			t.Errorf("%+v.Stdio() = %t, want %t", tt.to, got, tt.want)
		}
	}
}

func TestMCPUnreachableError(t *testing.T) {
	t.Parallel()

	cause := errors.New("dial tcp 127.0.0.1:4101: connect: connection refused")
	refused := errors.Join(domain.ErrURLNotAllowed, errors.New("the address 169.254.169.254:80"))
	tests := []struct {
		err  *domain.MCPUnreachableError
		want string
	}{
		{&domain.MCPUnreachableError{Reason: domain.MCPNoConnection, Err: cause}, "connection refused"},
		{&domain.MCPUnreachableError{Reason: domain.MCPTLS, Err: cause}, "TLS"},
		{&domain.MCPUnreachableError{Reason: domain.MCPTimeout}, "in time"},
		{&domain.MCPUnreachableError{Reason: domain.MCPHTTPStatus, HTTPStatus: 404}, "HTTP status 404"},
		{&domain.MCPUnreachableError{Reason: domain.MCPNeedsAuthorization, HTTPStatus: 401}, "needs a bearer token (HTTP status 401)"},
		{&domain.MCPUnreachableError{Reason: domain.MCPAuthorizationRefused, HTTPStatus: 403}, "refused the bearer token (HTTP status 403)"},
		{&domain.MCPUnreachableError{Reason: domain.MCPNotServer, Err: cause}, "not as an MCP server"},
		{&domain.MCPUnreachableError{Reason: domain.MCPEgressRefused, Err: refused}, "169.254.169.254"},
		{&domain.MCPUnreachableError{Reason: domain.MCPNotRunning}, "not running"},
		{&domain.MCPUnreachableError{Reason: domain.MCPListTooLong, Err: cause}, "longer"},
	}
	for _, tt := range tests {
		if got := tt.err.Error(); !strings.Contains(got, tt.want) {
			t.Errorf("%s: Error() = %q, want it to say %q", tt.err.Reason, got, tt.want)
		}
	}
	egress := &domain.MCPUnreachableError{Reason: domain.MCPEgressRefused, Err: refused}
	if !errors.Is(egress, domain.ErrURLNotAllowed) {
		t.Error("an egress refusal doesn't match domain.ErrURLNotAllowed")
	}
}

func TestParseMCPTools(t *testing.T) {
	t.Parallel()

	tools, err := domain.ParseMCPTools([]byte(`[{"name":"send_email","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":true}}]`))
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 1 || tools[0].Name != "send_email" || !tools[0].ReadOnly {
		t.Errorf("ParseMCPTools = %+v", tools)
	}
	got := domain.TranslateMCPTools(tools)
	if got.Tools["send_email"] != "send_email" {
		t.Errorf("TranslateMCPTools(...).Tools = %v, want send_email → send_email", got.Tools)
	}
}
