package core_test

import (
	"errors"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// TestUseCasesNeedTheirRole is ADR-0037 §4's table as a test: each use case
// refuses a principal whose role is below the use case's minimum with a
// *ForbiddenError naming that minimum, and lets the minimum role, the roles
// above it and the operator through to the use case's own checks. An app, a
// CI token and the zero Principal never pass a role check.
//
// The arguments are as empty as they can be: the role check runs before
// anything reads them, so a use case that passes it may fail for any other
// reason.
func TestUseCasesNeedTheirRole(t *testing.T) {
	t.Parallel()
	h := newOAuthHub(t)
	ctx := t.Context()

	traffic := core.NewTraffic(h.store, h.clock.Now)
	eventLog := core.NewEventLog(h.store, h.clock.Now)
	audit := core.NewAudit(h.store, h.feed, h.clock.Now, streamRandom(8))
	replays := core.NewReplays(h.store, h.clock.Now, streamRandom(9), h.feed, func() {}, h.activity.Changed)
	monitor := core.NewMonitor(h.store, h.feed, h.clock.Now, h.logger())
	var (
		since    = h.clock.Now().Add(-time.Hour)
		failed   = func(domain.AuditEntry) error { return nil }
		viewerOf = domain.RoleViewer
		editorOf = domain.RoleEditor
		ownerOf  = domain.RoleOwner
	)

	useCases := []struct {
		name string
		min  domain.Role
		call func(who domain.Principal) error
	}{
		{"Registry.Apps", viewerOf, func(who domain.Principal) error { _, err := h.registry.Apps(ctx, who); return err }},
		{"Registry.App", viewerOf, func(who domain.Principal) error { _, err := h.registry.App(ctx, who, "invoicer"); return err }},
		{"Registry.Manifests", viewerOf, func(who domain.Principal) error { _, err := h.registry.Manifests(ctx, who, "invoicer"); return err }},
		{"Registry.Manifest", viewerOf, func(who domain.Principal) error {
			_, err := h.registry.Manifest(ctx, who, "invoicer", "1.2.0")
			return err
		}},
		{"Registry.Check", viewerOf, func(who domain.Principal) error { _, err := h.registry.Check(ctx, who, "invoicer"); return err }},
		{"Registry.Compare", viewerOf, func(who domain.Principal) error {
			_, err := h.registry.Compare(ctx, who, "invoicer", "1.2.0", "1.2.0")
			return err
		}},
		{"Rules.Active", viewerOf, func(who domain.Principal) error { _, err := h.rules.Active(ctx, who); return err }},
		{"Rules.Revision", viewerOf, func(who domain.Principal) error { _, err := h.rules.Revision(ctx, who, 1); return err }},
		{"Rules.Revisions", viewerOf, func(who domain.Principal) error {
			_, err := h.rules.Revisions(ctx, who, domain.RuleRevisionsQuery{})
			return err
		}},
		{"Rules.States", viewerOf, func(who domain.Principal) error { _, err := h.rules.States(ctx, who); return err }},
		// A preview stores nothing and calls no app, so a viewer's Mapping
		// tab can show a sample and its result (ADR-0037 §4).
		{"Rules.Preview", viewerOf, func(who domain.Principal) error {
			_, err := h.rules.Preview(ctx, who, domain.RulePreviewRequest{})
			return err
		}},
		{"Drafts.List", viewerOf, func(who domain.Principal) error { _, err := h.drafts.List(ctx, who); return err }},
		{"EventLog.List", viewerOf, func(who domain.Principal) error { _, err := eventLog.List(ctx, who, domain.EventQuery{}); return err }},
		{"EventLog.Read", viewerOf, func(who domain.Principal) error { _, err := eventLog.Read(ctx, who, "evt_x"); return err }},
		{"EventLog.Stats", viewerOf, func(who domain.Principal) error {
			_, err := eventLog.Stats(ctx, who, domain.EventRange(""))
			return err
		}},
		{"Traffic.Read", viewerOf, func(who domain.Principal) error { _, err := traffic.Read(ctx, who); return err }},
		{"Replays.Read", viewerOf, func(who domain.Principal) error { _, err := replays.Read(ctx, who, "rpl_x"); return err }},
		{"Audit.List", viewerOf, func(who domain.Principal) error { _, err := audit.List(ctx, who, domain.AuditQuery{}); return err }},
		{"Audit.Stats", viewerOf, func(who domain.Principal) error { _, err := audit.Stats(ctx, who, since); return err }},
		{"Audit.Export", viewerOf, func(who domain.Principal) error { return audit.Export(ctx, who, domain.AuditFilter{}, failed) }},
		{"Audit.Verify", viewerOf, func(who domain.Principal) error { _, err := audit.Verify(ctx, who); return err }},
		{"Monitor.Health", viewerOf, func(who domain.Principal) error { _, err := monitor.Health(who); return err }},
		{"Access.Tokens", viewerOf, func(who domain.Principal) error { _, err := h.access.Tokens(ctx, who); return err }},
		{"Access.PairingCode", viewerOf, func(who domain.Principal) error { _, err := h.access.PairingCode(ctx, who, "pc_x"); return err }},

		{"Rules.Plan", editorOf, func(who domain.Principal) error {
			_, err := h.rules.Plan(ctx, who, domain.RuleSetRequest{})
			return err
		}},
		{"Rules.Apply", editorOf, func(who domain.Principal) error {
			_, err := h.rules.Apply(ctx, who, domain.RuleSetRequest{})
			return err
		}},
		{"Rules.Pause", editorOf, func(who domain.Principal) error { _, err := h.rules.Pause(ctx, who, "nope"); return err }},
		{"Rules.Resume", editorOf, func(who domain.Principal) error { _, err := h.rules.Resume(ctx, who, "nope"); return err }},
		{"Rules.Pin", editorOf, func(who domain.Principal) error {
			_, err := h.rules.Pin(ctx, who, "nope", "invoicer", "1.2.0")
			return err
		}},
		{"Rules.Unpin", editorOf, func(who domain.Principal) error { _, err := h.rules.Unpin(ctx, who, "nope", "invoicer"); return err }},
		{"Drafts.Save", editorOf, func(who domain.Principal) error { _, err := h.drafts.Save(ctx, who, "nope", nil); return err }},
		{"Drafts.Discard", editorOf, func(who domain.Principal) error { return h.drafts.Discard(ctx, who, "nope") }},
		{"Replays.Plan", editorOf, func(who domain.Principal) error { _, err := replays.Plan(ctx, who, domain.ReplayRequest{}); return err }},
		{"Replays.Start", editorOf, func(who domain.Principal) error {
			_, err := replays.Start(ctx, who, domain.ReplayRequest{})
			return err
		}},
		{"Access.CreatePairingCode", editorOf, func(who domain.Principal) error {
			_, err := h.access.CreatePairingCode(ctx, who, []string{"nope"})
			return err
		}},
		{"Access.CreateToken", editorOf, func(who domain.Principal) error {
			_, err := h.access.CreateToken(ctx, who, domain.TokenRequest{})
			return err
		}},
		{"Access.RevokeToken", editorOf, func(who domain.Principal) error { return h.access.RevokeToken(ctx, who, "tok_x") }},
		{"MCP.SetCredential", editorOf, func(who domain.Principal) error {
			_, err := h.mcp.SetCredential(ctx, who, "tok_x", domain.Secret(""))
			return err
		}},
		{"MCP.Sync", editorOf, func(who domain.Principal) error { _, err := h.mcp.Sync(ctx, who, "nope"); return err }},
		{"Consents.Start", editorOf, func(who domain.Principal) error { _, err := h.consents.Start(ctx, who, "tok_x"); return err }},
		{"Consents.Consent", editorOf, func(who domain.Principal) error { _, err := h.consents.Consent(ctx, who, "cs_x"); return err }},

		{"Audit.Webhook", ownerOf, func(who domain.Principal) error { _, err := audit.Webhook(ctx, who); return err }},
		{"Audit.SetWebhook", ownerOf, func(who domain.Principal) error {
			_, err := audit.SetWebhook(ctx, who, domain.AuditWebhookRequest{})
			return err
		}},
	}

	member := func(role domain.Role) domain.Principal {
		return domain.Principal{Kind: domain.PrincipalMember, Member: "mem_0000000000000001", Role: role, Token: "tok_0000000000000009"}
	}
	for _, uc := range useCases {
		t.Run(uc.name, func(t *testing.T) {
			passes := map[string]domain.Principal{
				"the operator":                 h.operator,
				"a member of the minimum role": member(uc.min),
				"an owner":                     member(domain.RoleOwner),
			}
			for who, p := range passes {
				if err := uc.call(p); isForbidden(err) {
					t.Errorf("%s: refused %s: %v", uc.name, who, err)
				}
			}
			refused := map[string]domain.Principal{
				"a member with no role": member(""),
				"an app":                h.invoicer,
				"a CI token":            {Kind: domain.PrincipalCI, App: "invoicer", Scopes: domain.CIScopes(), Token: "tok_0000000000000008"},
				"nobody":                {},
			}
			for _, role := range domain.Roles() {
				if role != uc.min && !role.AtLeast(uc.min) {
					refused["a "+string(role)] = member(role)
				}
			}
			for who, p := range refused {
				var forbidden *domain.ForbiddenError
				if err := uc.call(p); !errors.As(err, &forbidden) || forbidden.Role != uc.min {
					t.Errorf("%s by %s: error = %v, want ForbiddenError{Role: %s}", uc.name, who, err, uc.min)
				}
			}
		})
	}
}
