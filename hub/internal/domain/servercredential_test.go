package domain_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// sentinel is a made-up bearer token that no output may contain.
const sentinel = "sentinel-bearer-7f3a9c"

//nolint:gosec // G101: made-up keys and token ids, not credentials
var (
	testKey  = domain.NewSealingKey([domain.SealingKeyBytes]byte{0xab, 0xcd, 0xef, 3})
	otherKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{4, 5, 6})
	setAt    = time.Date(2026, 12, 12, 10, 0, 0, 123_456_000, time.UTC)
	label    = domain.CredentialLabel{Token: "tok_5be27a10c9d3e865", Kind: domain.CredentialBearer, Origin: "https://mailer.acme.internal"}
)

func TestSecretIsRedactedEverywhere(t *testing.T) {
	t.Parallel()
	s := domain.Secret(sentinel)
	wrapped := struct{ Bearer domain.Secret }{Bearer: s}
	var outputs []string
	for _, verb := range []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%X", "%T %v", "%10s", "%-5v"} {
		outputs = append(outputs, fmt.Sprintf(verb, s), fmt.Sprintf(verb, wrapped), fmt.Sprintf(verb, &wrapped))
	}
	outputs = append(outputs, fmt.Sprint(s), fmt.Sprintln(s), s.String())
	j, err := json.Marshal(wrapped)
	if err != nil {
		t.Fatal(err)
	}
	outputs = append(outputs, string(j))
	var logged strings.Builder
	logger := slog.New(slog.NewJSONHandler(&logged, nil))
	logger.Info("x", "bearer", s, "request", wrapped)
	slog.New(slog.NewTextHandler(&logged, nil)).Info("x", "bearer", s)
	outputs = append(outputs, logged.String())
	for _, out := range outputs {
		if strings.Contains(out, sentinel) {
			t.Errorf("the secret leaked: %s", out)
		}
	}
	if s.Reveal() != sentinel {
		t.Errorf("Reveal() = %q, want the value", s.Reveal())
	}
}

func TestSealingKeyText(t *testing.T) {
	t.Parallel()
	text := testKey.Text()
	if !strings.HasPrefix(string(text), "kpl_seal_") || !strings.HasSuffix(string(text), "\n") || len(text) != len("kpl_seal_")+64+1 {
		t.Fatalf("Text() = %q", text)
	}
	for _, in := range [][]byte{text, []byte(strings.TrimSuffix(string(text), "\n"))} {
		got, err := domain.ParseSealingKey(in)
		if err != nil {
			t.Fatalf("ParseSealingKey(%q): %v", in, err)
		}
		if got.ID() != testKey.ID() {
			t.Errorf("ParseSealingKey(%q) has id %s, want %s", in, got.ID(), testKey.ID())
		}
	}
	if len(testKey.ID()) != 16 || testKey.ID() == otherKey.ID() {
		t.Errorf("ids %q and %q", testKey.ID(), otherKey.ID())
	}
	if s := fmt.Sprintf("%v %s %#v", testKey, testKey, testKey); strings.Contains(s, strings.TrimSpace(string(text))[9:20]) {
		t.Errorf("the key leaked: %s", s)
	}
	digits := strings.TrimSpace(string(text))[len("kpl_seal_"):]
	for _, bad := range []string{
		"", "kpl_seal_", "kpl_seal_" + digits[:63], "kpl_seal_" + digits + "0", "kpl_seal_" + strings.ToUpper(digits),
		"kpl_key_" + digits, "kpl_seal_" + digits + "\n\n", "kpl_seal_" + strings.Repeat("g", 64), " kpl_seal_" + digits,
	} {
		if _, err := domain.ParseSealingKey([]byte(bad)); !errors.Is(err, domain.ErrSealingKeyMalformed) {
			t.Errorf("ParseSealingKey(%q) = %v, want ErrSealingKeyMalformed", bad, err)
		}
	}
}

func TestSealThenOpen(t *testing.T) {
	t.Parallel()
	c := domain.SealCredential(testKey, [domain.NonceBytes]byte{9}, label, sentinel, setAt)
	if c.KeyID != testKey.ID() || c.CredentialLabel != label || !c.SetAt.Equal(setAt.Truncate(time.Millisecond)) {
		t.Errorf("sealed = %+v", c)
	}
	if strings.Contains(string(c.Sealed), sentinel) {
		t.Error("the sealed bytes hold the secret")
	}
	got, err := c.Open(testKey)
	if err != nil || got.Reveal() != sentinel {
		t.Fatalf("Open = %v, %v", got.Reveal(), err)
	}
	again := domain.SealCredential(testKey, [domain.NonceBytes]byte{10}, label, sentinel, setAt)
	if string(again.Sealed) == string(c.Sealed) {
		t.Error("two nonces sealed the same bytes")
	}
}

func TestOpenFailsWhenAnythingChanged(t *testing.T) {
	t.Parallel()
	c := domain.SealCredential(testKey, [domain.NonceBytes]byte{9}, label, sentinel, setAt)
	flipped := c
	flipped.Sealed = append([]byte(nil), c.Sealed...)
	flipped.Sealed[len(flipped.Sealed)-1] ^= 1
	nonce := c
	nonce.Sealed = append([]byte(nil), c.Sealed...)
	nonce.Sealed[0] ^= 1
	token, kind, origin, short, keyID := c, c, c, c, c
	token.Token = "tok_0000000000000000"
	kind.Kind = "header"
	origin.Origin = "https://evil.example"
	short.Sealed = c.Sealed[:5]
	keyID.KeyID = otherKey.ID()
	for name, tt := range map[string]struct {
		c   domain.SealedCredential
		key domain.SealingKey
	}{
		"another key":     {c, otherKey},
		"another token":   {token, testKey},
		"another kind":    {kind, testKey},
		"another origin":  {origin, testKey},
		"a changed byte":  {flipped, testKey},
		"a changed nonce": {nonce, testKey},
		"too short":       {short, testKey},
		"another key id":  {keyID, testKey},
	} {
		if _, err := tt.c.Open(tt.key); !errors.Is(err, domain.ErrCredentialUnreadable) {
			t.Errorf("%s: Open = %v, want ErrCredentialUnreadable", name, err)
		}
	}
}

func TestCredentialState(t *testing.T) {
	t.Parallel()
	c := domain.SealCredential(testKey, [domain.NonceBytes]byte{}, label, sentinel, setAt)
	mcp := func(url string) domain.Transport { return domain.Transport{Kind: domain.TransportMCP, URL: url} }
	for _, tt := range []struct {
		name  string
		keyID string
		to    domain.Transport
		want  domain.ServerCredentialState
	}{
		{"its server", testKey.ID(), mcp("https://mailer.acme.internal/mcp"), domain.CredentialOK},
		{"another path on its origin", testKey.ID(), mcp("https://Mailer.ACME.internal/v2/mcp?x=1"), domain.CredentialOK},
		{"another key", otherKey.ID(), mcp("https://mailer.acme.internal/mcp"), domain.CredentialUnreadable},
		{"another host", testKey.ID(), mcp("https://mailer.example/mcp"), domain.CredentialOtherOrigin},
		{"another port", testKey.ID(), mcp("https://mailer.acme.internal:8443/mcp"), domain.CredentialOtherOrigin},
		{"another scheme", testKey.ID(), mcp("http://mailer.acme.internal/mcp"), domain.CredentialOtherOrigin},
		{"stdio", testKey.ID(), mcp(""), domain.CredentialOtherOrigin},
		{"an http app", testKey.ID(), domain.Transport{Kind: domain.TransportHTTP, URL: "https://mailer.acme.internal/mcp"}, domain.CredentialOtherOrigin},
	} {
		if got := c.State(tt.keyID, tt.to); got != tt.want {
			t.Errorf("%s: State = %s, want %s", tt.name, got, tt.want)
		}
	}
	want := domain.ServerCredentialStatus{Kind: domain.CredentialBearer, Origin: label.Origin, SetAt: c.SetAt, State: domain.CredentialOK}
	if diff := cmp.Diff(want, c.Status(testKey.ID(), mcp("https://mailer.acme.internal/mcp"))); diff != "" {
		t.Errorf("Status mismatch (-want +got):\n%s", diff)
	}
}

func TestServerOrigin(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"https://mailer.acme.internal/mcp":    "https://mailer.acme.internal",
		"HTTP://127.0.0.1:7410/mcp":           "http://127.0.0.1:7410",
		"https://[::1]:8443/mcp?q=1#f":        "https://[::1]:8443",
		"https://Mailer.Example":              "https://mailer.example",
		"stdio:node main.js":                  "",
		"":                                    "",
		"/relative/path":                      "",
		"https://user@mailer.example/mcp":     "https://mailer.example",
		"https://mailer.example:443/mcp/deep": "https://mailer.example:443",
	} {
		got, ok := domain.ServerOrigin(in)
		if got != want || ok != (want != "") {
			t.Errorf("ServerOrigin(%q) = %q, %v, want %q", in, got, ok, want)
		}
	}
}

func TestServingToken(t *testing.T) {
	t.Parallel()
	now := setAt
	app := func(id domain.TokenID, created time.Time, scopes ...domain.Scope) domain.Token {
		return domain.Token{ID: id, Kind: domain.TokenApp, App: "mailer", Scopes: scopes, CreatedAt: created}
	}
	serve := domain.ScopeActionsServe
	older := app("tok_1", now.Add(-time.Hour), serve)
	newer := app("tok_2", now.Add(-time.Minute), serve)
	revoked := app("tok_3", now, serve)
	revoked.RevokedAt = now
	ci := domain.Token{ID: "tok_4", Kind: domain.TokenCI, App: "mailer", Scopes: domain.CIScopes(), CreatedAt: now}
	publisher := app("tok_5", now, domain.ScopeContractsPublish)
	tie := app("tok_6", now.Add(-time.Minute), serve)
	for _, tt := range []struct {
		name   string
		tokens []domain.Token
		want   domain.TokenID
	}{
		{"none", nil, ""},
		{"one", []domain.Token{older}, "tok_1"},
		{"the newest of several", []domain.Token{newer, older}, "tok_2"},
		{"not a revoked one", []domain.Token{older, revoked}, "tok_1"},
		{"not a CI token", []domain.Token{ci, older}, "tok_1"},
		{"not one without actions:serve", []domain.Token{publisher}, ""},
		{"the larger id of two made together", []domain.Token{tie, newer}, "tok_6"},
	} {
		got, ok := domain.ServingToken(tt.tokens, now)
		if got.ID != tt.want || ok != (tt.want != "") {
			t.Errorf("%s: ServingToken = %s, %v, want %s", tt.name, got.ID, ok, tt.want)
		}
	}
}

func TestCheckBearerToken(t *testing.T) {
	t.Parallel()
	for in, ok := range map[string]bool{
		"a":                            true,
		"!~":                           true,
		strings.Repeat("~", 4096):      true,
		"":                             false,
		strings.Repeat("a", 4097):      false,
		"Bearer abc":                   false,
		"abc\r\nX-Injected: 1":         false,
		"tab\there":                    false,
		"café":                         false,
		"\x7f":                         false,
		"made-up.bearer_4f9a~token+/=": true,
	} {
		msg := domain.CheckBearerToken(in)
		if (msg == "") != ok {
			t.Errorf("CheckBearerToken(%q) = %q, want ok %v", in, msg, ok)
		}
		if in != "" && strings.Contains(msg, in) {
			t.Errorf("CheckBearerToken(%q) repeats the value: %q", in, msg)
		}
	}
}

func TestParseServerCredentialRequest(t *testing.T) {
	t.Parallel()
	got, err := domain.ParseServerCredentialRequest([]byte(`{"bearer": "` + sentinel + `"}`))
	if err != nil || got.Bearer.Reveal() != sentinel {
		t.Fatalf("Parse = %v, %v", got.Bearer.Reveal(), err)
	}
	for _, tt := range []struct {
		name, doc string
		want      []validate.Problem
	}{
		{"an empty token", `{"bearer": ""}`, []validate.Problem{{Code: validate.CodeSchema, At: "/bearer", Message: "must not be empty"}}},
		{"a token with a space", `{"bearer": "Bearer ` + sentinel + `"}`, []validate.Problem{{Code: validate.CodeSchema, At: "/bearer", Message: "may hold only visible ASCII characters, with no spaces"}}},
		{"a token too long", `{"bearer": "` + strings.Repeat("a", 4097) + `"}`, []validate.Problem{{Code: validate.CodeSchema, At: "/bearer", Message: "must be at most 4,096 characters"}}},
		{"no token", `{}`, []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'bearer'"}}},
		{"another member", `{"bearer": "` + sentinel + `", "header": "X-Key"}`, []validate.Problem{{Code: validate.CodeSchema, At: "/header", Message: `"header" is not allowed`}}},
		{"a bad token and another member", `{"bearer": "a b` + sentinel + `", "x": 1}`, []validate.Problem{
			{Code: validate.CodeSchema, At: "/x", Message: `"x" is not allowed`},
			{Code: validate.CodeSchema, At: "/bearer", Message: "may hold only visible ASCII characters, with no spaces"},
		}},
	} {
		_, err := domain.ParseServerCredentialRequest([]byte(tt.doc))
		var invalid *domain.InvalidServerCredentialRequestError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: err = %v", tt.name, err)
			continue
		}
		if diff := cmp.Diff(tt.want, invalid.Problems); diff != "" {
			t.Errorf("%s: problems (-want +got):\n%s", tt.name, diff)
		}
		if strings.Contains(err.Error(), sentinel) {
			t.Errorf("%s: the error repeats the token: %v", tt.name, err)
		}
	}
	if _, err := domain.ParseServerCredentialRequest([]byte(`{"bearer": 42}`)); err == nil {
		t.Error("a number passed")
	}
	if _, err := domain.ParseServerCredentialRequest([]byte(`nope`)); !errors.Is(err, domain.ErrServerCredentialRequestNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: %v", err)
	}
}

func TestParsePairingRequestTakesTheBearer(t *testing.T) {
	t.Parallel()
	got, err := domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp", "bearer": "` + sentinel + `"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got.MCP == nil || got.MCP.Bearer.Reveal() != sentinel || got.MCP.URL != "https://mailer.acme.internal/mcp" {
		t.Fatalf("got %+v", got.MCP)
	}
	got, err = domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp"}}`))
	if err != nil || got.MCP.Bearer != "" {
		t.Fatalf("without a bearer: %+v, %v", got.MCP, err)
	}
	_, err = domain.ParsePairingRequest([]byte(`{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp", "bearer": "a ` + sentinel + `"}}`))
	var invalid *domain.InvalidPairingRequestError
	if !errors.As(err, &invalid) {
		t.Fatalf("err = %v", err)
	}
	want := []validate.Problem{{Code: validate.CodeSchema, At: "/mcp/bearer", Message: "may hold only visible ASCII characters, with no spaces"}}
	if diff := cmp.Diff(want, invalid.Problems); diff != "" {
		t.Errorf("problems (-want +got):\n%s", diff)
	}
	if strings.Contains(err.Error(), sentinel) {
		t.Errorf("the error repeats the token: %v", err)
	}
}
