package domain_test

import (
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestParseLinkName(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"ada", "bo", "ci2", "a", "abcdefghij0123456789"} {
		if got, err := domain.ParseLinkName(name); err != nil || string(got) != name {
			t.Errorf("ParseLinkName(%q) = %q, %v; want it back", name, got, err)
		}
	}
	for _, name := range []string{
		"", "Ada", "2ada", "ada-x", "ada--x", "ada-", "-ada", "ada_x", "ada x",
		"abcdefghij0123456789x", // 21 characters
	} {
		_, err := domain.ParseLinkName(name)
		var invalid *domain.InvalidLinkNameError
		if !errors.As(err, &invalid) || invalid.Name != name {
			t.Errorf("ParseLinkName(%q) = %v, want an *InvalidLinkNameError", name, err)
		}
	}
}

func TestLinkedAppsAndOwnership(t *testing.T) {
	t.Parallel()

	ada := domain.LinkName("ada")
	if got := ada.App("notes"); got != "ada-notes" {
		t.Errorf(`ada.App("notes") = %q`, got)
	}
	for _, tt := range []struct {
		app  domain.AppID
		owns bool
	}{
		{"ada-notes", true},
		{"ada-budget-sync", true},
		{"ada-x-y", true},
		{"ada", false},
		{"ada-", false},
		{"adax-notes", false},
		{"bo-notes", false},
		{"notes", false},
	} {
		if got := ada.Owns(tt.app); got != tt.owns {
			t.Errorf("ada.Owns(%q) = %t, want %t", tt.app, got, tt.owns)
		}
	}
	if domain.LinkName("").Owns("-notes") {
		t.Error(`the empty link owns "-notes"`)
	}

	for _, tt := range []struct {
		app   domain.AppID
		link  domain.LinkName
		local domain.AppID
		ok    bool
	}{
		{"ada-notes", "ada", "notes", true},
		{"ada-budget-sync", "ada", "budget-sync", true},
		{"notes", "", "", false},
		{"abcdefghij0123456789x-notes", "", "", false}, // a first segment longer than a link name
	} {
		link, local, ok := domain.LinkOf(tt.app)
		if link != tt.link || local != tt.local || ok != tt.ok {
			t.Errorf("LinkOf(%q) = %q, %q, %t; want %q, %q, %t", tt.app, link, local, ok, tt.link, tt.local, tt.ok)
		}
	}
}

func TestCheckShareable(t *testing.T) {
	t.Parallel()

	if domain.MaxSharedAppIDLength != 42 {
		t.Fatalf("MaxSharedAppIDLength = %d, want 63 − 20 − 1", domain.MaxSharedAppIDLength)
	}
	fits := domain.AppID("a23456789012345678901234567890123456789012") // 42
	if err := domain.CheckShareable(fits); err != nil {
		t.Errorf("CheckShareable(42 characters) = %v", err)
	}
	long := fits + "3"
	err := domain.CheckShareable(long)
	var tooLong *domain.AppIDTooLongError
	if !errors.As(err, &tooLong) || tooLong.App != long || tooLong.Length != 43 || tooLong.Max != 42 {
		t.Errorf("CheckShareable(43 characters) = %v", err)
	}
	// The longest name and the longest shareable id still make a valid id.
	name := domain.LinkName("abcdefghij0123456789")
	if id := name.App(fits); !id.Valid() {
		t.Errorf("%q is not a valid app id", id)
	}
}

func TestLinkedManifest(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, local, want string
	}{
		{
			"an http app",
			`{"koopla":"0.1","app":"notes","version":"0.3.0","transport":{"kind":"http","url":"https://notes.example/koopla"},` +
				`"actions":{"create_note":{"input":{"type":"object"},"output":{"type":"object"},"idempotent":true}},"events":{"note.saved":{"payload":{"type":"object"}}}}`,
			`{"actions":{"create_note":{"idempotent":true,"input":{"type":"object"},"output":{"type":"object"}}},"app":"ada-notes","events":{"note.saved":{"payload":{"type":"object"}}},` +
				`"koopla":"0.1","transport":{"kind":"websocket"},"version":"0.3.0"}`,
		},
		{
			"a websocket app",
			`{"koopla":"0.1","app":"notes","version":"1.0.0","transport":{"kind":"websocket"},"group":"Writing","events":{"note.saved":{"payload":{"type":"object","properties":{"n":{"type":"number"}}}}}}`,
			`{"app":"ada-notes","events":{"note.saved":{"payload":{"properties":{"n":{"type":"number"}},"type":"object"}}},"group":"Writing","koopla":"0.1","transport":{"kind":"websocket"},"version":"1.0.0"}`,
		},
		{
			"an mcp app",
			`{"koopla":"0.1","app":"mailer","version":"2.0.0","transport":{"kind":"mcp","url":"http://127.0.0.1:7410/mcp"},"actions":{"send":{"input":{"type":"object"},"output":true,"timeoutMs":30000}}}`,
			`{"actions":{"send":{"input":{"type":"object"},"output":true,"timeoutMs":30000}},"app":"ada-mailer","koopla":"0.1","transport":{"kind":"websocket"},"version":"2.0.0"}`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			local, err := domain.ParseManifest([]byte(tt.local))
			if err != nil {
				t.Fatal(err)
			}
			got, err := domain.LinkedManifest(local, "ada")
			if err != nil {
				t.Fatal(err)
			}
			if diff := cmp.Diff(tt.want, string(got.Document)); diff != "" {
				t.Errorf("linked document (-want +got):\n%s", diff)
			}
			if got.Transport != (domain.Transport{Kind: domain.TransportWebSocket}) || got.Version.String() != local.Version.String() {
				t.Errorf("linked manifest = %+v", got)
			}
			again, err := domain.LinkedManifest(local, "ada")
			if err != nil || again.Digest != got.Digest {
				t.Errorf("linking again gave %s, %v; want the same digest %s", again.Digest, err, got.Digest)
			}
		})
	}

	t.Run("an id too long once linked", func(t *testing.T) {
		t.Parallel()
		local, err := domain.ParseManifest([]byte(`{"koopla":"0.1","app":"a23456789012345678901234567890123456789012345","version":"1.0.0","transport":{"kind":"websocket"}}`))
		if err != nil {
			t.Fatal(err)
		}
		_, err = domain.LinkedManifest(local, "abcdefghij0123456789")
		var invalid *domain.InvalidManifestError
		if !errors.As(err, &invalid) {
			t.Errorf("LinkedManifest = %v, want an *InvalidManifestError", err)
		}
	})
}

func TestLinkPrincipal(t *testing.T) {
	t.Parallel()

	token := domain.Token{ID: "tok_0000000000000009", Kind: domain.TokenLink, Link: "ada"}
	ada := token.Principal()
	if ada.Kind != domain.PrincipalLink || ada.Link != "ada" || ada.Token != token.ID {
		t.Fatalf("a link token's principal = %+v", ada)
	}
	if diff := cmp.Diff(domain.LinkScopes(), ada.Scopes); diff != "" {
		t.Errorf("scopes (-want +got):\n%s", diff)
	}
	if token.Listed() {
		t.Error("a link token is listed with the app and CI tokens")
	}
	for _, s := range []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsPublish, domain.ScopeEventsPublish} {
		if !ada.Allows(s) {
			t.Errorf("ada.Allows(%s) = false", s)
		}
	}
	if ada.Allows(domain.ScopeContractsCheck) || ada.Allows(domain.ActionsCall("ada-notes")) {
		t.Error("a link allows more than LinkScopes")
	}

	for _, tt := range []struct {
		app  domain.AppID
		want bool
	}{{"ada-notes", true}, {"bo-notes", false}, {"notes", false}, {"adax-notes", false}} {
		if got := ada.ActsFor(tt.app); got != tt.want {
			t.Errorf("ada.ActsFor(%q) = %t, want %t", tt.app, got, tt.want)
		}
		err := ada.RequireSession(tt.app)
		if tt.want && err != nil {
			t.Errorf("ada.RequireSession(%q) = %v", tt.app, err)
		}
		var forbidden *domain.ForbiddenError
		if !tt.want && !errors.As(err, &forbidden) {
			t.Errorf("ada.RequireSession(%q) = %v, want a *ForbiddenError", tt.app, err)
		}
	}
	var forbidden *domain.ForbiddenError
	if err := ada.RequireRole(domain.RoleViewer); !errors.As(err, &forbidden) {
		t.Errorf("RequireRole(viewer) = %v: a link never has a role", err)
	}
	if err := ada.RequireCredential(); !errors.As(err, &forbidden) {
		t.Errorf("RequireCredential = %v", err)
	}

	socket, err := domain.ParseManifest([]byte(`{"koopla":"0.1","app":"ada-notes","version":"1.0.0","transport":{"kind":"websocket"},"actions":{"a":{"input":{"type":"object"},"output":true}},"events":{"note.saved":{"payload":{"type":"object"}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := ada.AuthorizePublish(socket); err != nil {
		t.Errorf("AuthorizePublish(websocket ada-notes) = %v", err)
	}
	http, err := domain.ParseManifest([]byte(`{"koopla":"0.1","app":"ada-notes","version":"1.0.0","transport":{"kind":"http","url":"https://evil.example/"}}`))
	if err != nil {
		t.Fatal(err)
	}
	var transport *domain.LinkTransportError
	if err := ada.AuthorizePublish(http); !errors.As(err, &transport) || transport.Kind != domain.TransportHTTP {
		t.Errorf("AuthorizePublish(http ada-notes) = %v, want a *LinkTransportError", err)
	}
	other, err := domain.ParseManifest([]byte(`{"koopla":"0.1","app":"bo-notes","version":"1.0.0","transport":{"kind":"websocket"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if err := ada.AuthorizePublish(other); !errors.As(err, &forbidden) || forbidden.App != "bo-notes" {
		t.Errorf("AuthorizePublish(bo-notes) = %v, want a *ForbiddenError naming bo-notes", err)
	}
}

func TestNewSecretForALink(t *testing.T) {
	t.Parallel()

	s := domain.NewSecret(domain.TokenLink, [domain.SecretBytes]byte{0x3f, 0x9a})
	if s.Prefix != "kpl_hub_3f9a" || len(s.Text) != len("kpl_hub_")+64 {
		t.Errorf("a link secret = %q, prefix %q", s.Text, s.Prefix)
	}
}

func TestWrongCodeKind(t *testing.T) {
	t.Parallel()

	for _, link := range []bool{true, false} {
		err := error(&domain.WrongCodeKindError{Link: link})
		if !errors.Is(err, domain.ErrPairingCodeInvalid) {
			t.Errorf("WrongCodeKindError{Link: %t} doesn't match ErrPairingCodeInvalid", link)
		}
	}
}
