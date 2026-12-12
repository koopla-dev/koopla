package domain_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

//nolint:gosec // G101: made-up token ids, not credentials
var (
	auditAt  = time.Date(2026, 12, 7, 10, 12, 3, 114_567_000, time.UTC)
	auditID  = domain.AuditID("aud_01KBXC3M8N9P0Q1R2S3T4V5W6X")
	operator = domain.Principal{Kind: domain.PrincipalOperator, Token: "tok_9c1e4be27a10c9d3"}
	shopApp  = domain.Principal{Kind: domain.PrincipalApp, App: "shop", Token: "tok_5be27a10c9d3e865"}
)

// wantEntry is what every constructor's entry must hold, besides its
// actor's fields.
type wantEntry struct {
	Actor  domain.AuditActor
	Token  domain.TokenID
	App    domain.AppID
	Apps   []domain.AppID
	Action domain.AuditAction
	Detail string
}

func checkEntry(t *testing.T, name string, got domain.AuditEntry, err error, want wantEntry) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if !got.At.Equal(auditAt.Truncate(time.Millisecond)) || got.ID != auditID {
		t.Errorf("%s: id %s at %s, want %s at %s", name, got.ID, got.At, auditID, auditAt.Truncate(time.Millisecond))
	}
	gotWant := wantEntry{got.Actor, got.Token, got.App, got.Apps, got.Action, string(got.Detail)}
	if diff := cmp.Diff(want, gotWant); diff != "" {
		t.Errorf("%s (-want +got):\n%s", name, diff)
	}
	if _, err := domain.SealAuditEntry(domain.EmptyAuditHead, got); err != nil {
		t.Errorf("%s: SealAuditEntry = %v", name, err)
	}
}

func TestAuditActionKind(t *testing.T) {
	t.Parallel()
	for action, kind := range map[domain.AuditAction]string{
		domain.AuditRuleApplied: "rule", domain.AuditTokenOperatorCreated: "token", domain.AuditSettingsChanged: "settings",
	} {
		if got := action.Kind(); got != kind {
			t.Errorf("%s.Kind() = %q, want %q", action, got, kind)
		}
	}
}

func TestNewRulesAuditEntry(t *testing.T) {
	t.Parallel()
	plan := domain.RulePlan{BasedOn: 7, Revision: 8, AppliedAt: auditAt, Rules: []domain.PlannedRule{
		{ID: "a-new", Change: domain.RuleAdded},
		{ID: "b-same", Change: domain.RuleUnchanged},
		{ID: "c-changed", Change: domain.RuleChanged},
		{ID: "d-gone", Change: domain.RuleRemoved},
	}}
	rule := func(id, on, call string) domain.RuleRecord {
		return domain.RuleRecord{ID: domain.RuleID(id), Document: []byte(`{"rule":"` + id + `","on":"` + on + `.x","call":"` + call + `.y"}`)}
	}
	active := []domain.RuleRecord{rule("b-same", "zeta", "zeta"), rule("c-changed", "shop", "crm"), rule("d-gone", "notes", "shop")}
	next := []domain.RuleRecord{rule("a-new", "shop", "invoicer"), rule("b-same", "zeta", "zeta"), rule("c-changed", "shop", "crm")}
	apps, err := domain.RuleSetApps(plan, active, next)
	if err != nil {
		t.Fatal(err)
	}
	e, err := domain.NewRulesAuditEntry(auditID, operator, plan, "main@4f2a91c", nil, apps)
	checkEntry(t, "apply", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"crm", "invoicer", "notes", "shop"},
		Action: domain.AuditRuleApplied,
		Detail: `{"revision":8,"basedOn":7,"commit":"main@4f2a91c","added":["a-new"],"changed":["c-changed"],"removed":["d-gone"],"unchanged":1}`,
	})
	restores := 7
	e, err = domain.NewRulesAuditEntry(auditID, operator, plan, "main@4f2a91c", &restores, apps)
	if err != nil || e.Action != domain.AuditRuleRolledBack || string(e.Detail) != `{"revision":8,"basedOn":7,"commit":"main@4f2a91c","restores":7,"added":["a-new"],"changed":["c-changed"],"removed":["d-gone"],"unchanged":1}` {
		t.Errorf("rollback: %s %s, %v", e.Action, e.Detail, err)
	}
	if _, err := domain.NewRulesAuditEntry(auditID, domain.Principal{}, plan, "", nil, nil); err == nil {
		t.Error("NewRulesAuditEntry(no principal) succeeded")
	}
}

func TestNewContractPublishedAuditEntry(t *testing.T) {
	t.Parallel()
	v310, _ := domain.ParseVersion("3.1.0")
	v302, _ := domain.ParseVersion("3.0.2")
	report := domain.CompatReport{Findings: []domain.CompatFinding{
		{Code: "field_added", Effect: "safe", At: "/actions/add_row/input", Path: []string{"note"}, Reason: "added"},
		{Code: "field_removed", Effect: "breaking", At: "/actions/add_row/input", Path: []string{"amount"}, Reason: "removed"},
	}}
	e, err := domain.NewContractPublishedAuditEntry(auditID, auditAt, &shopApp, "shop", v310, &v302, report)
	checkEntry(t, "by the app", e, err, wantEntry{
		Actor: domain.AuditByApp, Token: shopApp.Token, App: "shop", Apps: []domain.AppID{"shop"},
		Action: domain.AuditContractPublished,
		Detail: `{"version":"3.1.0","previous":"3.0.2","breaking":1,"findings":[{"at":"/actions/add_row/input","path":["amount"],"code":"field_removed","reason":"removed"}]}`,
	})
	e, err = domain.NewContractPublishedAuditEntry(auditID, auditAt, &operator, "budget", v310, nil, domain.CompatReport{})
	checkEntry(t, "the first, by the operator", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"budget"},
		Action: domain.AuditContractPublished, Detail: `{"version":"3.1.0","previous":null,"breaking":0,"findings":[]}`,
	})
	e, err = domain.NewContractPublishedAuditEntry(auditID, auditAt, nil, "mailer", v310, &v302, report)
	checkEntry(t, "by the hub, as an MCP sync", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"mailer"},
		Action: domain.AuditContractPublished,
		Detail: `{"version":"3.1.0","previous":"3.0.2","breaking":1,"findings":[{"at":"/actions/add_row/input","path":["amount"],"code":"field_removed","reason":"removed"}]}`,
	})
	var many domain.CompatReport
	for i := range domain.AuditFindings + 5 {
		many.Findings = append(many.Findings, domain.CompatFinding{
			Code: "field_removed", Effect: "breaking",
			At: "/actions/a/input", Path: []string{fmt.Sprint(i)}, Reason: "removed",
		})
	}
	e, err = domain.NewContractPublishedAuditEntry(auditID, auditAt, &operator, "budget", v310, &v302, many)
	if err != nil || !strings.Contains(string(e.Detail), `"breaking":25,`) || strings.Count(string(e.Detail), `"code"`) != domain.AuditFindings {
		t.Errorf("25 breaking findings: %s, %v; want the count and the first 20", e.Detail, err)
	}
}

func TestRulePauseAuditEntries(t *testing.T) {
	t.Parallel()
	v2, _ := domain.ParseVersion("2.0.0")
	v12, _ := domain.ParseVersion("1.2.0")
	apps := domain.RuleApps{"invoice-on-order": {"shop", "invoicer"}, "receipt-on-paid": {"invoicer"}}

	e, err := domain.NewContractPausedAuditEntry(auditID, auditAt, []domain.RuleID{"receipt-on-paid", "invoice-on-order"}, "invoicer", v2, v12, apps)
	checkEntry(t, "contract pause", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRulePaused,
		Detail: `{"rules":["invoice-on-order","receipt-on-paid"],"cause":"contract","app":"invoicer","version":"2.0.0","against":"1.2.0"}`,
	})
	e, err = domain.NewManualPausedAuditEntry(auditID, auditAt, operator, "invoice-on-order", apps)
	checkEntry(t, "manual pause", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRulePaused,
		Detail: `{"rules":["invoice-on-order"],"cause":"manual"}`,
	})
	e, err = domain.NewResumedAuditEntry(auditID, auditAt, nil, []domain.RuleID{"invoice-on-order"}, domain.ResumeRestored, 12, apps)
	checkEntry(t, "restored", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRuleResumed,
		Detail: `{"rules":["invoice-on-order"],"cause":"restored","released":12}`,
	})
	e, err = domain.NewResumedAuditEntry(auditID, auditAt, &operator, []domain.RuleID{"receipt-on-paid"}, domain.ResumeManual, 0, apps)
	checkEntry(t, "manual resume", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"invoicer"}, Action: domain.AuditRuleResumed,
		Detail: `{"rules":["receipt-on-paid"],"cause":"manual","released":0}`,
	})
	pin := domain.RulePin{Rule: "invoice-on-order", App: "invoicer", Version: v12}
	e, err = domain.NewPinnedAuditEntry(auditID, auditAt, operator, pin, nil, apps)
	checkEntry(t, "pinned", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRulePinned,
		Detail: `{"rule":"invoice-on-order","app":"invoicer","version":"1.2.0","previous":null}`,
	})
	e, err = domain.NewPinnedAuditEntry(auditID, auditAt, operator, pin, &v2, apps)
	if err != nil || !strings.HasSuffix(string(e.Detail), `"previous":"2.0.0"}`) {
		t.Errorf("pinned over a pin: %s, %v", e.Detail, err)
	}
	e, err = domain.NewUnpinnedAuditEntry(auditID, auditAt, nil, pin, domain.UnpinCompatible, apps)
	checkEntry(t, "unpinned by the hub", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRuleUnpinned,
		Detail: `{"rule":"invoice-on-order","app":"invoicer","version":"1.2.0","cause":"compatible"}`,
	})
	e, err = domain.NewUnpinnedAuditEntry(auditID, auditAt, &operator, pin, domain.UnpinDeleted, apps)
	checkEntry(t, "unpinned by the operator", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"invoicer", "shop"}, Action: domain.AuditRuleUnpinned,
		Detail: `{"rule":"invoice-on-order","app":"invoicer","version":"1.2.0","cause":"deleted"}`,
	})
}

func TestNewAppPairedAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{
		ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "scanner",
		Scopes: []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsPublish},
	}
	e, err := domain.NewAppPairedAuditEntry(auditID, auditAt, token, "pc_4be27a10c9d3e865")
	checkEntry(t, "paired", e, err, wantEntry{
		Actor: domain.AuditByApp, Token: token.ID, App: "scanner", Apps: []domain.AppID{"scanner"},
		Action: domain.AuditAppPaired,
		Detail: `{"code":"pc_4be27a10c9d3e865","token":"tok_5be27a10c9d3e865","scopes":["actions:serve","contracts:publish"]}`,
	})
}

func TestNewCodeCreatedAuditEntry(t *testing.T) {
	t.Parallel()
	code := domain.PairingCode{
		ID: "pc_4be27a10c9d3e865", Hash: "secret", Scopes: []domain.Scope{domain.ScopeEventsPublish},
		CreatedAt: auditAt, ExpiresAt: auditAt.Add(10 * time.Minute),
	}
	e, err := domain.NewCodeCreatedAuditEntry(auditID, operator, code)
	checkEntry(t, "code", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{},
		Action: domain.AuditTokenCodeCreated,
		Detail: `{"code":"pc_4be27a10c9d3e865","scopes":["events:publish"],"expiresAt":"2026-12-07T10:22:03.114Z"}`,
	})
}

func TestNewCICreatedAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{
		ID: "tok_5be27a10c9d3e865", Kind: domain.TokenCI, App: "budget", Prefix: "kpl_ci_55f1", Hash: "secret",
		Scopes: domain.CIScopes(), CreatedAt: auditAt,
	}
	e, err := domain.NewCICreatedAuditEntry(auditID, operator, token)
	checkEntry(t, "ci", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"budget"},
		Action: domain.AuditTokenCICreated, Detail: `{"app":"budget","token":"tok_5be27a10c9d3e865","prefix":"kpl_ci_55f1"}`,
	})
}

func TestNewTokenRevokedAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "shop", Prefix: "kpl_live_3f9a", Hash: "secret"}
	e, err := domain.NewTokenRevokedAuditEntry(auditID, auditAt, operator, token, "")
	checkEntry(t, "revoked", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"shop"},
		Action: domain.AuditTokenRevoked, Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a"}`,
	})
}

func TestNewTokenRevokedAuditEntryNamesTheCredentialItDeleted(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "mailer", Prefix: "kpl_live_3f9a"}
	e, err := domain.NewTokenRevokedAuditEntry(auditID, auditAt, operator, token, domain.CredentialBearer)
	checkEntry(t, "revoked", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"mailer"},
		Action: domain.AuditTokenRevoked, Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","serverCredential":"bearer"}`,
	})
}

func TestNewCredentialSetAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "mailer", Prefix: "kpl_live_3f9a"}
	label := domain.CredentialLabel{Token: token.ID, Kind: domain.CredentialBearer, Origin: "https://mailer.acme.internal"}
	sealed := domain.SealCredential(testKey, [domain.NonceBytes]byte{}, label, "sentinel-bearer-token", auditAt)
	e, err := domain.NewCredentialSetAuditEntry(auditID, operator, token, sealed)
	checkEntry(t, "credential set", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"mailer"},
		Action: domain.AuditTokenCredentialSet,
		Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","kind":"bearer","origin":"https://mailer.acme.internal"}`,
	})
}

func TestNewCredentialSetAuditEntryNamesTheIssuer(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "mailer", Prefix: "kpl_live_3f9a"}
	label := domain.CredentialLabel{Token: token.ID, Origin: "https://mailer.acme.internal"}
	sealed := domain.SealGrant(testKey, [domain.NonceBytes]byte{}, label,
		domain.OAuthGrant{Access: "sentinel-access", Issuer: "https://auth.acme.internal"}, auditAt, time.Hour)
	e, err := domain.NewCredentialSetAuditEntry(auditID, operator, token, sealed)
	checkEntry(t, "credential set", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"mailer"},
		Action: domain.AuditTokenCredentialSet,
		Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","kind":"oauth","origin":"https://mailer.acme.internal","issuer":"https://auth.acme.internal"}`,
	})
}

func TestNewTokenRevokedAuditEntryNamesAnOAuthGrant(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "mailer", Prefix: "kpl_live_3f9a"}
	e, err := domain.NewTokenRevokedAuditEntry(auditID, auditAt, operator, token, domain.CredentialOAuth)
	checkEntry(t, "revoked", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{"mailer"},
		Action: domain.AuditTokenRevoked, Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","serverCredential":"oauth"}`,
	})
}

func TestNewConsentLapsedAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenApp, App: "mailer", Prefix: "kpl_live_3f9a"}
	e, err := domain.NewConsentLapsedAuditEntry(auditID, token, "https://auth.acme.internal",
		domain.RefreshFailure{At: auditAt, Failure: domain.RefreshRefused, Error: "invalid_grant"})
	checkEntry(t, "refused", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"mailer"}, Action: domain.AuditTokenConsentLapsed,
		Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","issuer":"https://auth.acme.internal","failure":"refused","error":"invalid_grant"}`,
	})
	e, err = domain.NewConsentLapsedAuditEntry(auditID, token, "https://auth.acme.internal",
		domain.RefreshFailure{At: auditAt, Failure: domain.RefreshNoToken})
	checkEntry(t, "no refresh token", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{"mailer"}, Action: domain.AuditTokenConsentLapsed,
		Detail: `{"token":"tok_5be27a10c9d3e865","prefix":"kpl_live_3f9a","issuer":"https://auth.acme.internal","failure":"no_refresh_token","error":null}`,
	})
	if e.Action.Kind() != "token" {
		t.Errorf("kind = %q", e.Action.Kind())
	}
}

func TestNewOperatorCreatedAuditEntry(t *testing.T) {
	t.Parallel()
	token := domain.Token{ID: "tok_5be27a10c9d3e865", Kind: domain.TokenOperator, CreatedAt: auditAt}
	e, err := domain.NewOperatorCreatedAuditEntry(auditID, token, domain.OperatorTokenReset, 3)
	checkEntry(t, "reset", e, err, wantEntry{
		Actor: domain.AuditByHub, Apps: []domain.AppID{}, Action: domain.AuditTokenOperatorCreated,
		Detail: `{"token":"tok_5be27a10c9d3e865","reason":"reset","sessionsRevoked":3}`,
	})
}

func TestNewWebhookChangedAuditEntry(t *testing.T) {
	t.Parallel()
	before := domain.AuditWebhook{}
	//nolint:gosec // G101: a made-up URL whose user info must not reach the entry
	after := domain.AuditWebhook{URL: "https://user:pw@Logs.Acme.io:8443/hooks/T0/B1/secret?key=x", Enabled: true}
	e, err := domain.NewWebhookChangedAuditEntry(auditID, auditAt, operator, before, after)
	checkEntry(t, "webhook", e, err, wantEntry{
		Actor: domain.AuditByOperator, Token: operator.Token, Apps: []domain.AppID{}, Action: domain.AuditSettingsChanged,
		Detail: `{"setting":"audit.webhook","before":{"enabled":false,"url":null},"after":{"enabled":true,"url":"https://logs.acme.io:8443/…"}}`,
	})
}

func TestAuditFilterMatches(t *testing.T) {
	t.Parallel()
	//nolint:gosec // G101: made-up ids and URLs, not credentials
	e := domain.AuditEntry{
		ID: auditID, Actor: domain.AuditByApp, Token: "tok_5be27a10c9d3e865", App: "shop", Apps: []domain.AppID{"crm", "shop"},
		Action: domain.AuditContractPublished, Detail: []byte(`{"version":"3.1.0","previous":"3.0.2"}`),
	}
	cases := []struct {
		filter domain.AuditFilter
		want   bool
	}{
		{domain.AuditFilter{}, true},
		{domain.AuditFilter{Actors: []domain.AuditActor{domain.AuditByOperator, domain.AuditByApp}}, true},
		{domain.AuditFilter{Actors: []domain.AuditActor{domain.AuditByHub}}, false},
		{domain.AuditFilter{Kinds: []string{"rule", "contract"}}, true},
		{domain.AuditFilter{Kinds: []string{"token"}}, false},
		{domain.AuditFilter{App: "crm"}, true},
		{domain.AuditFilter{App: "cr"}, false},
		{domain.AuditFilter{Q: "3.1.0"}, true},
		{domain.AuditFilter{Q: "PUBLISHED"}, true},
		{domain.AuditFilter{Q: "cr"}, true},
		{domain.AuditFilter{Q: string(auditID)}, true},
		{domain.AuditFilter{Q: "aud_01KBXC3M8N9P0Q1R2S3T4V5W6"}, false},
		{domain.AuditFilter{Q: "tok_5be27a10c9d3e865"}, true},
		{domain.AuditFilter{Q: "tok_5be27a10c9d3e86"}, false},
		{domain.AuditFilter{Q: "nothing"}, false},
		{domain.AuditFilter{App: "shop", Kinds: []string{"contract"}, Q: "3.0.2"}, true},
		{domain.AuditFilter{App: "shop", Kinds: []string{"rule"}, Q: "3.0.2"}, false},
	}
	for _, c := range cases {
		if got := c.filter.Matches(e); got != c.want {
			t.Errorf("%+v.Matches = %v, want %v", c.filter, got, c.want)
		}
	}
}

func TestParseAuditQuery(t *testing.T) {
	t.Parallel()
	got, err := domain.ParseAuditQuery([]byte(`{"actor":"operator,hub,operator","kind":"rule,token","app":"shop","q":"4f2a","before":1150,"limit":20}`))
	if err != nil {
		t.Fatal(err)
	}
	want := domain.AuditQuery{
		Filter: domain.AuditFilter{Actors: []domain.AuditActor{"operator", "hub"}, Kinds: []string{"rule", "token"}, App: "shop", Q: "4f2a"},
		Before: 1150, Limit: 20,
	}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("ParseAuditQuery (-want +got):\n%s", diff)
	}
	if got, _ := domain.ParseAuditQuery([]byte(`{}`)); got.Limit != domain.DefaultAuditLimit {
		t.Errorf("default limit = %d", got.Limit)
	}
	for _, bad := range []string{
		`{"actor":"member"}`, `{"kind":"Rule"}`, `{"app":"Shop"}`, `{"q":""}`, `{"before":0}`, `{"before":"x"}`,
		`{"limit":201}`, `{"actor":["app","hub"]}`, `{"other":"x"}`,
	} {
		_, err := domain.ParseAuditQuery([]byte(bad))
		var invalid *domain.InvalidQueryError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseAuditQuery(%s) = %v, want an *InvalidQueryError", bad, err)
		}
	}
	for _, bad := range []string{`{"before":3}`, `{"limit":3}`} {
		_, err := domain.ParseAuditExportQuery([]byte(bad))
		var invalid *domain.InvalidQueryError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseAuditExportQuery(%s) = %v, want an *InvalidQueryError", bad, err)
		}
	}
	if f, err := domain.ParseAuditExportQuery([]byte(`{"app":"shop"}`)); err != nil || f.App != "shop" {
		t.Errorf("ParseAuditExportQuery = %+v, %v", f, err)
	}
}

func TestParseAuditStatsQuery(t *testing.T) {
	t.Parallel()
	got, err := domain.ParseAuditStatsQuery([]byte(`{"since":"2026-12-07T00:00:00+01:00"}`))
	if err != nil || !got.Equal(time.Date(2026, 12, 6, 23, 0, 0, 0, time.UTC)) {
		t.Errorf("ParseAuditStatsQuery = %s, %v", got, err)
	}
	for _, bad := range []string{`{}`, `{"since":"yesterday"}`} {
		_, err := domain.ParseAuditStatsQuery([]byte(bad))
		var invalid *domain.InvalidQueryError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseAuditStatsQuery(%s) = %v, want an *InvalidQueryError", bad, err)
		}
	}
}

func TestAuditWebhook(t *testing.T) {
	t.Parallel()
	head := domain.AuditHead{Seq: 41}
	var w domain.AuditWebhook
	if w.State() != domain.WebhookOff || w.Behind(head) != 0 {
		t.Errorf("zero webhook: %s, behind %d", w.State(), w.Behind(head))
	}
	on := w.Configure("https://logs.acme.io/koopla", true, head)
	if on.SentSeq != 41 || on.State() != domain.WebhookLive || on.Behind(domain.AuditHead{Seq: 44}) != 3 {
		t.Errorf("enabled: %+v", on)
	}
	on.SentSeq = 43
	on.LastError, on.FailingSince = &domain.WebhookError{Code: domain.WebhookTimeout}, auditAt
	if on.State() != domain.WebhookFailing {
		t.Errorf("failing state = %s", on.State())
	}
	moved := on.Configure("https://logs.example.org/k", true, domain.AuditHead{Seq: 50})
	if moved.SentSeq != 50 || moved.LastError != nil {
		t.Errorf("URL changed while on: %+v", moved)
	}
	same := on.Configure("", true, domain.AuditHead{Seq: 50})
	if same.SentSeq != 43 || same.URL != on.URL || same.LastError == nil {
		t.Errorf("no change: %+v", same)
	}
	off := on.Configure("", false, domain.AuditHead{Seq: 50})
	if off.State() != domain.WebhookOff || off.URL != on.URL || off.LastError != nil || off.Behind(head) != 0 {
		t.Errorf("disabled: %+v", off)
	}
	again := off.Configure("", true, domain.AuditHead{Seq: 60})
	if again.SentSeq != 60 {
		t.Errorf("enabled again: sentSeq %d, want 60", again.SentSeq)
	}
}

func TestURLOrigin(t *testing.T) {
	t.Parallel()
	//nolint:gosec // G101: made-up ids and URLs, not credentials
	for in, want := range map[string]string{
		"https://logs.acme.io/koopla":                       "https://logs.acme.io/…",
		"HTTPS://hooks.slack.com/services/T0/B1/secret?x=1": "https://hooks.slack.com/…",
		"http://user:secret@127.0.0.1:9000/":                "http://127.0.0.1:9000/…",
		"not a url":                                         "…",
	} {
		if got := domain.URLOrigin(in); got != want {
			t.Errorf("URLOrigin(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestParseAuditWebhookRequest(t *testing.T) {
	t.Parallel()
	got, err := domain.ParseAuditWebhookRequest([]byte(`{"url":"https://logs.acme.io/koopla","enabled":true}`))
	if err != nil || got != (domain.AuditWebhookRequest{URL: "https://logs.acme.io/koopla", Enabled: true}) {
		t.Errorf("ParseAuditWebhookRequest = %+v, %v", got, err)
	}
	if got, err := domain.ParseAuditWebhookRequest([]byte(`{"enabled":false}`)); err != nil || got.Enabled {
		t.Errorf("disable = %+v, %v", got, err)
	}
	for _, bad := range []string{
		`{"enabled":true}`, `{"url":"ftp://x.io/","enabled":true}`, `{"url":"/relative","enabled":false}`,
		`{"url":"https://x.io/ space","enabled":true}`, `{"url":"https://x.io/"}`, `{"enabled":"yes"}`,
	} {
		_, err := domain.ParseAuditWebhookRequest([]byte(bad))
		var invalid *domain.InvalidWebhookError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseAuditWebhookRequest(%s) = %v, want an *InvalidWebhookError", bad, err)
		}
	}
	if _, err := domain.ParseAuditWebhookRequest([]byte(`{`)); !errors.Is(err, domain.ErrWebhookNotJSON) {
		t.Errorf("not JSON: %v", err)
	}
}

func TestReadableDetail(t *testing.T) {
	t.Parallel()
	cases := []struct{ stored, want string }{
		{`{"n":1}`, `{"n":1}`},
		{" {\"n\":1}\n", `{"n":1}`},
		{`{oops`, ""},
		{`[1,2]`, ""},
		{`"text"`, ""},
		{`null`, ""},
		{``, ""},
	}
	for _, c := range cases {
		stored, want := c.stored, c.want
		got := domain.AuditEntry{Detail: []byte(stored)}.ReadableDetail()
		if string(got) != want || (want == "" && got != nil) {
			t.Errorf("ReadableDetail(%q) = %q, want %q", stored, got, want)
		}
	}
}
