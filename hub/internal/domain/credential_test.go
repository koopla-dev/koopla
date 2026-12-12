package domain_test

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestParseTokenRequest(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseTokenRequest([]byte(`{"kind": "ci", "app": "budget"}`))
	if err != nil {
		t.Fatalf("ParseTokenRequest: %v", err)
	}
	if want := (domain.TokenRequest{Kind: domain.TokenCI, App: "budget"}); got != want {
		t.Errorf("ParseTokenRequest = %+v, want %+v", got, want)
	}
	for _, doc := range []string{
		`{"kind": "app", "app": "budget"}`, `{"app": "budget"}`, `{"kind": "ci"}`, `{"kind": "ci", "app": "budget", "scopes": []}`,
	} {
		var invalid *domain.InvalidTokenRequestError
		if _, err := domain.ParseTokenRequest([]byte(doc)); !errors.As(err, &invalid) || len(invalid.Problems) == 0 {
			t.Errorf("ParseTokenRequest(%s) = %v, want an *InvalidTokenRequestError with problems", doc, err)
		}
	}
	if _, err := domain.ParseTokenRequest([]byte(`{"kind":`)); !errors.Is(err, domain.ErrTokenRequestNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: %v, want ErrTokenRequestNotJSON and validate.ErrNotJSON", err)
	}
}

var t0 = time.Date(2026, 12, 6, 15, 20, 15, 91_000_000, time.UTC)

func TestNewSecret(t *testing.T) {
	t.Parallel()

	var random [32]byte
	for i := range random {
		random[i] = byte(i)
	}
	const hex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

	tests := []struct {
		kind       domain.TokenKind
		text       string
		wantPrefix string
	}{
		{domain.TokenApp, "kpl_live_" + hex, "kpl_live_0001"},
		{domain.TokenOperator, "kpl_op_" + hex, "kpl_op_0001"},
		{domain.TokenSession, "kpl_sess_" + hex, "kpl_sess_0001"},
		{domain.TokenCI, "kpl_ci_" + hex, "kpl_ci_0001"},
	}
	for _, tt := range tests {
		got := domain.NewSecret(tt.kind, random)
		want := domain.TokenSecret{Text: tt.text, Hash: domain.HashSecret(tt.text), Prefix: tt.wantPrefix}
		if diff := cmp.Diff(want, got); diff != "" {
			t.Errorf("NewSecret(%s) mismatch (-want +got):\n%s", tt.kind, diff)
		}
	}

	// sha256 of "abc", a published test vector.
	if got, want := domain.HashSecret("abc"), "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"; got != want {
		t.Errorf("HashSecret(abc) = %s, want %s", got, want)
	}
}

func TestNewIDs(t *testing.T) {
	t.Parallel()

	b := [8]byte{0xde, 0xad, 0xbe, 0xef, 0, 1, 2, 3}
	if got := domain.NewTokenID(b); got != "tok_deadbeef00010203" {
		t.Errorf("NewTokenID = %s", got)
	}
	if got := domain.NewPairingCodeID(b); got != "pc_deadbeef00010203" {
		t.Errorf("NewPairingCodeID = %s", got)
	}
}

func TestNewPairingCodeText(t *testing.T) {
	t.Parallel()

	// 0 and 30 map to the alphabet's ends; 248 and above are rejected so that
	// every character is equally likely.
	code, ok := domain.NewPairingCodeText([]byte{0, 248, 30, 255, 32, 61, 2, 247})
	if !ok {
		t.Fatal("NewPairingCodeText: ran out of bytes")
	}
	if code != "A9B9C9" {
		t.Errorf("code = %q, want A9B9C9", code)
	}
	if _, ok := domain.NewPairingCodeText(bytes.Repeat([]byte{250}, 64)); ok {
		t.Error("NewPairingCodeText made a code from rejected bytes only")
	}
	if got := domain.FormatPairingCode("7Q4M2X"); got != "KPL-7Q4-M2X" {
		t.Errorf("FormatPairingCode = %q, want KPL-7Q4-M2X", got)
	}
}

func TestNormalizePairingCode(t *testing.T) {
	t.Parallel()

	for _, in := range []string{
		"KPL-7Q4-M2X", "kpl-7q4-m2x", "7Q4-M2X", "7q4m2x", " KPL 7Q4 M2X ", "KPL7Q4M2X", "kpl-7Q4M2X",
	} {
		got, err := domain.NormalizePairingCode(in)
		if err != nil || got != "7Q4M2X" {
			t.Errorf("NormalizePairingCode(%q) = %q, %v; want 7Q4M2X", in, got, err)
		}
	}
	for _, in := range []string{
		"", "KPL-", "7Q4-M2", "7Q4-M2XY", "KPL-7Q4-M2X-Y",
		"7Q4-M20", // 0 is not in the alphabet
		"7Q4-MOX", // nor O
		"7Q4-M1X", // nor 1
		"7Q4-MIX", // nor I
		"7Q4-MLX", // nor L
		"7Q4_M2X",
		"KPL-KPL-7Q4", // KPL is only a prefix
	} {
		if _, err := domain.NormalizePairingCode(in); !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Errorf("NormalizePairingCode(%q) error = %v, want ErrPairingCodeInvalid", in, err)
		}
	}
}

func TestPairingCodeStatus(t *testing.T) {
	t.Parallel()

	c := domain.PairingCode{CreatedAt: t0, ExpiresAt: t0.Add(domain.PairingCodeLifetime)}
	for _, tt := range []struct {
		at   time.Time
		want domain.PairingCodeStatus
	}{
		{t0, domain.PairingCodeActive},
		{t0.Add(domain.PairingCodeLifetime - time.Millisecond), domain.PairingCodeActive},
		{t0.Add(domain.PairingCodeLifetime), domain.PairingCodeExpired},
		{t0.Add(time.Hour), domain.PairingCodeExpired},
	} {
		if got := c.Status(tt.at); got != tt.want {
			t.Errorf("Status at +%s = %s, want %s", tt.at.Sub(t0), got, tt.want)
		}
	}

	c.UsedAt, c.Token = t0.Add(time.Minute), "tok_0000000000000001"
	if got := c.Status(t0.Add(2 * time.Minute)); got != domain.PairingCodeUsed {
		t.Errorf("Status of a used code = %s, want used", got)
	}
	if got := c.Status(t0.Add(time.Hour)); got != domain.PairingCodeUsed {
		t.Errorf("Status of a used code after it expired = %s, want used: used wins", got)
	}
}

func TestTokenActive(t *testing.T) {
	t.Parallel()

	app := domain.Token{Kind: domain.TokenApp, CreatedAt: t0}
	if !app.Active(t0.Add(365 * 24 * time.Hour)) {
		t.Error("an app token expired; it should last until revoked")
	}
	app.RevokedAt = t0.Add(time.Minute)
	if app.Active(t0.Add(2 * time.Minute)) {
		t.Error("a revoked token is active")
	}

	session := domain.Token{Kind: domain.TokenSession, CreatedAt: t0, ExpiresAt: t0.Add(domain.SessionLifetime)}
	if !session.Active(t0.Add(domain.SessionLifetime - time.Millisecond)) {
		t.Error("a session is inactive just before it expires")
	}
	if session.Active(t0.Add(domain.SessionLifetime)) {
		t.Error("a session is active at its expiry")
	}
}

func TestTokenPrincipal(t *testing.T) {
	t.Parallel()

	scopes := []domain.Scope{domain.ScopeActionsServe}
	tests := []struct {
		token domain.Token
		want  domain.Principal
	}{
		{
			domain.Token{ID: "tok_1", Kind: domain.TokenOperator},
			domain.Principal{Kind: domain.PrincipalOperator, Token: "tok_1"},
		},
		{
			domain.Token{ID: "tok_2", Kind: domain.TokenSession},
			domain.Principal{Kind: domain.PrincipalOperator, Token: "tok_2"},
		},
		{
			domain.Token{ID: "tok_3", Kind: domain.TokenApp, App: "shop", Scopes: scopes},
			domain.Principal{Kind: domain.PrincipalApp, App: "shop", Scopes: scopes, Token: "tok_3"},
		},
		{
			domain.Token{ID: "tok_4", Kind: domain.TokenCI, App: "shop", Scopes: domain.CIScopes()},
			domain.Principal{Kind: domain.PrincipalCI, App: "shop", Scopes: domain.CIScopes(), Token: "tok_4"},
		},
	}
	for _, tt := range tests {
		if diff := cmp.Diff(tt.want, tt.token.Principal()); diff != "" {
			t.Errorf("%s Principal mismatch (-want +got):\n%s", tt.token.Kind, diff)
		}
	}
}

func TestErrorMessagesHoldNoSecret(t *testing.T) {
	t.Parallel()

	for _, err := range []error{
		domain.ErrUnauthenticated, domain.ErrPairingCodeInvalid, domain.ErrPairingCodeExpired, domain.ErrPairingCodeUsed,
		&domain.TooManyAttemptsError{RetryAfter: 6 * time.Second},
		&domain.ForbiddenError{}, &domain.ForbiddenError{Scope: domain.ScopeActionsServe}, &domain.ForbiddenError{App: "shop"},
		&domain.InvalidScopeError{Scope: "x"}, &domain.TokenNotFoundError{ID: "tok_1"}, &domain.PairingCodeNotFoundError{ID: "pc_1"},
	} {
		if msg := err.Error(); msg == "" || strings.Contains(msg, "kpl_") {
			t.Errorf("%T message %q", err, msg)
		}
	}
}
