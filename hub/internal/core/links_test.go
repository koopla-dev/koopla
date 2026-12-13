package core_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// desktop returns the manifest of a websocket app.
func desktop(app string) []byte {
	return []byte(`{"koopla":"0.1","app":"` + app + `","version":"0.1.0","transport":{"kind":"websocket"}}`)
}

// linkCode creates a link code for name as the operator.
func (h *hub) linkCode(t *testing.T, name string) string {
	t.Helper()
	created, err := h.access.CreateLinkCode(t.Context(), h.operator, name)
	if err != nil {
		t.Fatalf("CreateLinkCode(%q): %v", name, err)
	}
	return created.Code
}

// link links a local hub named name and returns its principal.
func (h *hub) link(t *testing.T, name string) (domain.Principal, core.LinkCreated) {
	t.Helper()
	created, err := h.access.Link(t.Context(), h.linkCode(t, name))
	if err != nil {
		t.Fatalf("Link: %v", err)
	}
	who, err := h.access.Authenticate(t.Context(), created.Secret)
	if err != nil {
		t.Fatalf("Authenticate the link: %v", err)
	}
	return who, created
}

func TestLink(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	code, err := h.access.CreateLinkCode(ctx, h.operator, "ada")
	if err != nil {
		t.Fatal(err)
	}
	if code.PairingCode.Link != "ada" || len(code.PairingCode.Scopes) != 0 {
		t.Errorf("link code = %+v, want link ada and no scopes", code.PairingCode)
	}
	h.clock.Advance(time.Minute)
	created, err := h.access.Link(ctx, code.Code)
	if err != nil {
		t.Fatalf("Link: %v", err)
	}
	if !strings.HasPrefix(created.Secret, "kpl_hub_") || len(created.Secret) != len("kpl_hub_")+64 {
		t.Errorf("Secret = %q, want kpl_hub_ and 64 hex characters", created.Secret)
	}
	tok := created.Link.Token
	if tok.Kind != domain.TokenLink || tok.Link != "ada" || tok.App != "" || tok.Prefix != created.Secret[:len("kpl_hub_")+4] {
		t.Errorf("Token = %+v", tok)
	}
	who, err := h.access.Authenticate(ctx, created.Secret)
	if err != nil {
		t.Fatal(err)
	}
	want := domain.Principal{Kind: domain.PrincipalLink, Link: "ada", Scopes: domain.LinkScopes(), Token: tok.ID}
	if diff := cmp.Diff(want, who); diff != "" {
		t.Errorf("Principal mismatch (-want +got):\n%s", diff)
	}

	// A link may publish its own websocket apps, and only those.
	if _, err := h.registry.Publish(ctx, who, desktop("ada-notes")); err != nil {
		t.Fatalf("Publish ada-notes as ada: %v", err)
	}
	if _, err := h.registry.Publish(ctx, who, desktop("bo-notes")); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("Publish bo-notes as ada = %v, want *domain.ForbiddenError", err)
	}
	if _, err := h.registry.Publish(ctx, who, desktop("notes")); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("Publish notes as ada = %v, want *domain.ForbiddenError", err)
	}
	web := []byte(`{"koopla":"0.1","app":"ada-web","version":"0.1.0","transport":{"kind":"http","url":"https://web.example/koopla"}}`)
	if _, err := h.registry.Publish(ctx, who, web); !errors.As(err, new(*domain.LinkTransportError)) {
		t.Errorf("Publish an http app as ada = %v, want *domain.LinkTransportError", err)
	}
	// It may open its apps' sessions, but no operator route.
	if err := who.RequireSession("ada-notes"); err != nil {
		t.Errorf("RequireSession(ada-notes) = %v", err)
	}
	if _, err := h.access.Links(ctx, who); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("Links as the link = %v, want *domain.ForbiddenError", err)
	}

	links, err := h.access.Links(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 || links[0].Name != "ada" || !cmp.Equal(links[0].Apps, []domain.AppID{"ada-notes"}) {
		t.Errorf("Links = %+v, want ada with ada-notes", links)
	}

	// A new code for the name replaces the link: the older token stops
	// working, the apps stay.
	_, again := h.link(t, "ada")
	if _, err := h.access.Authenticate(ctx, created.Secret); err == nil {
		t.Error("the replaced token still authenticates")
	}
	if !cmp.Equal(again.Link.Apps, []domain.AppID{"ada-notes"}) {
		t.Errorf("the new link's apps = %v, want ada-notes", again.Link.Apps)
	}
}

func TestLinkCodes(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	if _, err := h.access.CreateLinkCode(ctx, h.operator, "ada-x"); !errors.As(err, new(*domain.InvalidLinkNameError)) {
		t.Errorf("CreateLinkCode(ada-x) = %v, want *domain.InvalidLinkNameError", err)
	}
	if _, err := h.access.CreateLinkCode(ctx, h.operator, strings.Repeat("a", 21)); !errors.As(err, new(*domain.InvalidLinkNameError)) {
		t.Errorf("CreateLinkCode of 21 characters = %v, want *domain.InvalidLinkNameError", err)
	}
	// An app whose id the link would own takes the name.
	if _, err := h.registry.Publish(ctx, h.operator, desktop("cy-notes")); err != nil {
		t.Fatal(err)
	}
	var taken *domain.LinkNameTakenError
	if _, err := h.access.CreateLinkCode(ctx, h.operator, "cy"); !errors.As(err, &taken) || taken.App != "cy-notes" {
		t.Errorf("CreateLinkCode(cy) = %v, want *domain.LinkNameTakenError naming cy-notes", err)
	}
	// An app is no link: its token can't create a code.
	paired, err := h.access.Pair(ctx, h.code(t), desktop("notes"))
	if err != nil {
		t.Fatal(err)
	}
	app, err := h.access.Authenticate(ctx, paired.Secret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.CreateLinkCode(ctx, app, "ada"); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("CreateLinkCode as an app = %v, want *domain.ForbiddenError", err)
	}
}

// TestCodesOfTheWrongKind checks that each exchange refuses the other's
// code without spending it (ADR-0035 §4).
func TestCodesOfTheWrongKind(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	appCode, linkCode := h.code(t), h.linkCode(t, "ada")
	var kind *domain.WrongCodeKindError
	if _, err := h.access.Link(ctx, appCode); !errors.As(err, &kind) || kind.Link || !errors.Is(err, domain.ErrPairingCodeInvalid) {
		t.Errorf("Link with an app's code = %v, want *domain.WrongCodeKindError{Link: false}", err)
	}
	if _, err := h.access.Pair(ctx, linkCode, desktop("notes")); !errors.As(err, &kind) || !kind.Link {
		t.Errorf("Pair with a link code = %v, want *domain.WrongCodeKindError{Link: true}", err)
	}
	if _, err := h.access.Pair(ctx, appCode, desktop("notes")); err != nil {
		t.Errorf("Pair with the app's code after: %v", err)
	}
	if _, err := h.access.Link(ctx, linkCode); err != nil {
		t.Errorf("Link with the link code after: %v", err)
	}
}

// TestLinkedIDsAreReserved checks that nobody but the link pairs an app
// under its name, even after it is revoked (ADR-0035 §3).
func TestLinkedIDsAreReserved(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	h.link(t, "ada")
	var reserved *domain.AppIDReservedError
	if _, err := h.access.Pair(ctx, h.code(t), desktop("ada-notes")); !errors.As(err, &reserved) || reserved.Link != "ada" {
		t.Errorf("Pair ada-notes = %v, want *domain.AppIDReservedError", err)
	}
	if err := h.access.RevokeLink(ctx, h.operator, "ada"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Pair(ctx, h.code(t), desktop("ada-notes")); !errors.As(err, &reserved) {
		t.Errorf("Pair ada-notes after revoking = %v, want *domain.AppIDReservedError", err)
	}
	// Ids that only start with the name are anyone's.
	if _, err := h.access.Pair(ctx, h.code(t), desktop("adam-notes")); err != nil {
		t.Errorf("Pair adam-notes: %v", err)
	}
}

func TestRevokeLink(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	ada, created := h.link(t, "ada")
	bo, _ := h.link(t, "bo")
	if err := h.access.RevokeLink(ctx, bo, "ada"); !errors.As(err, new(*domain.ForbiddenError)) {
		t.Errorf("RevokeLink(ada) as bo = %v, want *domain.ForbiddenError", err)
	}
	var missing *domain.LinkNotFoundError
	if err := h.access.RevokeLink(ctx, h.operator, "cy"); !errors.As(err, &missing) {
		t.Errorf("RevokeLink(cy) = %v, want *domain.LinkNotFoundError", err)
	}
	// The link revokes itself, as unlinking does; again is no error.
	if err := h.access.RevokeLink(ctx, ada, "ada"); err != nil {
		t.Fatalf("RevokeLink(ada) as ada: %v", err)
	}
	if err := h.access.RevokeLink(ctx, h.operator, "ada"); err != nil {
		t.Errorf("RevokeLink(ada) again: %v", err)
	}
	if _, err := h.access.Authenticate(ctx, created.Secret); err == nil {
		t.Error("the revoked link still authenticates")
	}
	links, err := h.access.Links(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 || links[0].Name != "bo" {
		t.Errorf("Links after revoking ada = %+v, want only bo", links)
	}
}

// TestLinkedAppLimit checks that a link publishes at most
// domain.MaxLinkedApps apps, and may still publish new versions of them.
func TestLinkedAppLimit(t *testing.T) {
	t.Parallel()
	h := newHub(t)
	ctx := t.Context()

	ada, _ := h.link(t, "ada")
	for i := range domain.MaxLinkedApps {
		if _, err := h.registry.Publish(ctx, ada, desktop(fmt.Sprintf("ada-app%d", i))); err != nil {
			t.Fatalf("Publish app %d: %v", i, err)
		}
	}
	if _, err := h.registry.Publish(ctx, ada, desktop("ada-onemore")); !errors.As(err, new(*domain.TooManyLinkedAppsError)) {
		t.Errorf("Publish app 33 = %v, want *domain.TooManyLinkedAppsError", err)
	}
	again := strings.Replace(string(desktop("ada-app0")), "0.1.0", "0.2.0", 1)
	if _, err := h.registry.Publish(ctx, ada, []byte(again)); err != nil {
		t.Errorf("Publish a new version of app 0: %v", err)
	}
}
