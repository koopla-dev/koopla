package validate_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec/validate"
)

const (
	okListEntry = `{"id": "tok_5d1c0b7e9a2f4c11", "kind": "app", "app": "shop", "prefix": "kpl_live_3f9a",
		"scopes": ["actions:serve", "contracts:publish", "events:publish"], "createdAt": "2026-12-06T15:21:40.502Z", "lastUsedAt": null, "serverCredential": null}`
	okCode = `"id": "pc_4be27a10c9d3e865", "scopes": ["actions:serve"],
		"createdAt": "2026-12-06T15:20:15.091Z", "expiresAt": "2026-12-06T15:30:15.091Z"`
)

const okApp = `{"app": "budget", "group": "Finance", "firstSeenAt": "2026-12-01T09:12:44.218Z", "transport": {"kind": "http", "url": "https://budget.example/koopla"},
	"presence": {"status": "online", "lastSeenAt": "2026-12-06T15:20:15.091Z"},
	"current": {"app": "budget", "version": "3.0.2", "digest": "sha256:` + zeros64 + `", "publishedAt": "2026-12-01T09:12:44.218Z", "actions": 1, "events": 0}}`

const zeros64 = "0000000000000000000000000000000000000000000000000000000000000000"

const okTraffic = `{"at": "2026-12-06T15:20:15.091Z",
	"hub": {"callsPerMinute": 0.2, "lastHour": {"bucketSeconds": 60, "counts": [1, 0]}},
	"apps": [{"app": "budget", "callsPerMinute": 0.2, "lastHour": {"bucketSeconds": 300, "counts": [1]}, "failingCalls": 1,
		"lastFailure": {"action": "add_row", "outcome": "output_invalid", "at": "2026-12-06T15:18:02.410Z"},
		"lastCallAt": "2026-12-06T15:18:02.410Z"},
		{"app": "notes", "callsPerMinute": 0, "lastHour": {"bucketSeconds": 300, "counts": [0]}, "failingCalls": 0,
		"lastFailure": null, "lastCallAt": null}],
	"rules": [{"rule": "invoice-on-order", "callsPerMinute": 0.2,
		"lastCall": {"outcome": "refused", "at": "2026-12-06T15:18:02.410Z", "durationMs": null, "retrying": true}},
		{"rule": "quiet", "callsPerMinute": 0, "lastCall": null}]}`

// okPairingHead is a Pairing without its rules, and okPairing adds a
// paused rule.
const (
	okPairingHead = `{"secret": "kpl_live_3f9a` + zeros60 + `", "token": ` + okListEntry + `,
	"manifest": {"app": "shop", "version": "2.4.1", "digest": "sha256:` + zeros64 + `", "publishedAt": "2026-12-06T15:21:40.502Z", "actions": 3, "events": 2},
	"hub": {"name": "hub.local"}`
	okPairing = okPairingHead + `, "rules": {"using": 2, "paused": [{"rule": "invoice-on-order", "on": "shop.order.paid",
		"call": "invoicer.create_invoice", "findings": [{"code": "field_removed", "effect": "breaking",
		"at": "/actions/create_invoice/input", "path": ["currency"], "reason": "removed",
		"rules": [{"rule": "invoice-on-order", "fields": ["currency"]}]}]}]}}`
)

// okMCPSync is a first sync of an MCP server with three tools, one of them
// skipped, and okMCPPairing the pairing that made it.
const (
	okMCPSync = `{"app": "mailer", "outcome": "published", "version": "1.0.0", "previous": null, "tools": 3,
		"skipped": [{"tool": "2fa_verify", "code": "name_invalid", "message": "\"2fa_verify\" becomes \"2fa_verify\", which starts with a digit"}],
		"relaxed": [], "rules": {"using": 0, "paused": []}}`
	okMCPPairing = `{"token": ` + okListEntry + `,
		"manifest": {"app": "mailer", "version": "1.0.0", "digest": "sha256:` + zeros64 + `", "publishedAt": "2026-12-06T15:21:40.502Z", "actions": 2, "events": 0},
		"hub": {"name": "hub.local"}, "rules": {"using": 0, "paused": []}, "mcp": ` + okMCPSync + `}`
)

// okRuleState is a rule paused by a contract and pinned at its other app.
const okRuleState = `{"rule": "invoice-on-order", "state": "paused", "pauses": [{"cause": "contract", "app": "invoicer",
	"good": "1.2.0", "broken": "2.0.0", "findings": [{"code": "field_removed", "effect": "breaking",
	"at": "/actions/create_invoice/input", "path": ["currency"], "reason": "removed",
	"rules": [{"rule": "invoice-on-order", "fields": ["currency"]}]}], "at": "2026-12-07T10:00:00.000Z", "by": null}],
	"pins": [{"app": "shop", "version": "4.0.1", "at": "2026-12-07T10:00:00.000Z", "by": "tok_5d1c0b7e9a2f4c11"}], "held": 2}`

const zeros60 = "000000000000000000000000000000000000000000000000000000000000"

// okCheckHead is a ContractCheck without its rules, and okCheck has one
// breaking finding a rule uses.
const (
	okCheckHead = `{"app": "budget", "version": "3.1.0", "hub": {"name": "hub.local"},
	"live": {"app": "budget", "version": "3.0.2", "digest": "sha256:` + zeros64 + `", "publishedAt": "2026-12-01T09:12:44.218Z", "actions": 2, "events": 0},
	"publish": "new", "nextVersion": "4.0.0", "using": 2,
	"report": {"breaking": true, "affected": ["invoice-to-budget"], "findings": [{"code": "field_removed", "effect": "breaking",
		"at": "/actions/add_row/input", "path": ["amount"], "reason": "removed", "rules": [{"rule": "invoice-to-budget", "fields": ["amount"]}]}]}`
	okCheck = okCheckHead + `,
	"rules": [{"rule": "invoice-to-budget", "on": "invoicer.invoice.paid", "call": "budget.add_row", "map": {"amount": "$.total"}}]}`
)

// okMCPToken is a paired MCP server's serving token, with the bearer token
// the hub presents to it.
//
//nolint:gosec // G101: a made-up token's listing, which holds no secret
const okMCPToken = `{"id": "tok_5d1c0b7e9a2f4c13", "kind": "app", "app": "mailer", "prefix": "kpl_live_8e21",
	"scopes": ["actions:serve"], "createdAt": "2026-12-12T10:21:40.502Z", "lastUsedAt": null,
	"serverCredential": {"kind": "bearer", "origin": "https://mailer.acme.internal", "setAt": "2026-12-12T10:21:40.502Z", "state": "ok"}}`

// okOAuthToken is a paired MCP server's serving token, with the OAuth grant
// the hub signed in with (ADR-0034 §8).
//
//nolint:gosec // G101: a made-up token's listing, which holds no secret
const okOAuthToken = `{"id": "tok_5d1c0b7e9a2f4c14", "kind": "app", "app": "mailer", "prefix": "kpl_live_8e22",
	"scopes": ["actions:serve"], "createdAt": "2026-12-12T10:21:40.502Z", "lastUsedAt": null,
	"serverCredential": {"kind": "oauth", "origin": "https://mailer.acme.internal", "setAt": "2026-12-12T10:21:40.502Z", "state": "ok",
		"issuer": "https://auth.acme.internal", "expiresAt": "2026-12-12T11:21:40.502Z", "refreshFailure": null}}`

// okConsent is a pairing's sign-in, still pending.
const okConsent = `{"id": "cs_4f1c09a2e7b3d815", "app": "mailer", "token": null, "issuer": "https://auth.acme.internal",
	"authorizationUrl": "https://auth.acme.internal/authorize?response_type=code&client_id=c1&state=s",
	"redirectUri": "http://127.0.0.1:7400/api/v1/oauth/callback", "expiresAt": "2026-12-12T10:31:40.502Z",
	"state": "pending", "reason": null, "error": null}`

//nolint:gosec // G101: a made-up CI token's listing, which holds no secret
const okCIToken = `{"id": "tok_5d1c0b7e9a2f4c12", "kind": "ci", "app": "budget", "prefix": "kpl_ci_55f1",
	"scopes": ["contracts:check"], "createdAt": "2026-12-07T10:21:40.502Z", "lastUsedAt": null, "serverCredential": null}`

const okMember = `{"id": "mem_0123456789abcdef", "email": "mira@acme.io", "name": "Mira K.", "role": "editor",
	"joinedAt": "2026-12-13T09:00:00.000Z", "removedAt": null}`

const okHub = `{"name": "hub.local", "version": "0.1.0", "health": {"status": "ok", "checks": [{"name": "store", "status": "ok"}]},
	"you": {"kind": "operator", "role": "owner", "member": null}}`

const okLocalHub = `{"pid": 4242, "url": "http://127.0.0.1:7400", "version": "0.2.0", "startedAt": "2026-12-12T09:14:03.120Z"}`

func TestHubAPIAcceptsEachBody(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct{ def, doc string }{
		{def: "Hub", doc: okHub},
		{def: "Hub", doc: `{"name": "h", "version": "dev", "health": {"status": "degraded", "checks": [
			{"name": "store", "status": "failing", "detail": "The database can't be read.", "since": "2026-12-06T14:27:46.120Z"}]},
			"you": {"kind": "member", "role": "viewer", "member": ` + okMember + `}}`},
		{def: "Member", doc: okMember},
		{def: "MemberList", doc: `{"members": [` + okMember + `], "invites": [{"id": "inv_0123456789abcdef", "email": "sam@acme.io", "role": "editor",
			"createdAt": "2026-12-13T09:00:00.000Z", "expiresAt": "2026-12-20T09:00:00.000Z", "member": null}]}`},
		{def: "InviteRequest", doc: `{"email": "mira@acme.io"}`},
		{def: "InviteRequest", doc: `{"email": "mira@acme.io", "role": "editor"}`},
		{def: "InviteCreated", doc: `{"invite": {"id": "inv_0123456789abcdef", "email": "mira@acme.io", "role": "viewer",
			"createdAt": "2026-12-13T09:00:00.000Z", "expiresAt": "2026-12-20T09:00:00.000Z", "member": null},
			"link": "https://hub.example.com/invite#kpl_inv_` + zeros64 + `", "emailed": false, "emailError": "not_configured"}`},
		{def: "InviteAcceptRequest", doc: `{}`},
		{def: "InviteAcceptRequest", doc: `{"name": "Mira K."}`},
		{def: "InviteAccepted", doc: `{"secret": "kpl_mem_` + zeros64 + `", "member": ` + okMember + `}`},
		{def: "RoleRequest", doc: `{"role": "owner"}`},
		{def: "Settings", doc: `{"name": "acme-hub", "eventRetentionDays": 30, "publicUrl": "https://hub.example.com", "singleUser": false,
			"email": {"configured": true, "from": "koopla@acme.io"}}`},
		{def: "SettingsRequest", doc: `{"eventRetentionDays": 90}`},
		{def: "Notifications", doc: `{"channels": [
			{"channel": "email", "enabled": true, "kinds": ["contract_broke"], "configured": true, "origin": null, "state": "live", "lastError": null},
			{"channel": "slack", "enabled": true, "kinds": ["contract_broke", "rule_failing"], "configured": true, "origin": "https://hooks.slack.com", "state": "failing", "lastError": "slack answered 404"},
			{"channel": "webhook", "enabled": false, "kinds": [], "configured": false, "origin": null, "state": "off", "lastError": null}]}`},
		{def: "NotificationChannelRequest", doc: `{"enabled": true, "kinds": ["rule_failing"], "url": "https://hooks.example.com/T0/B0/xyz"}`},
		{def: "NotificationMessage", doc: `{"type": "notification.contract_broke", "timestamp": "2026-12-13T09:00:00.000Z",
			"data": {"app": "invoicer", "version": "2.0.0", "previous": "1.2.0", "paused": ["invoice-on-order"], "findings": 1}}`},
		{def: "StreamMessage", doc: `{"type": "hub", "hub": ` + okHub + `}`},
		{def: "LocalHub", doc: okLocalHub},
		{def: "LocalHub", doc: `{"pid": 1, "url": "http://[::1]:7400", "version": "dev", "startedAt": "2026-12-12T09:14:03.120Z"}`},
		{def: "StreamMessage", doc: `{"type": "invalidate", "topics": ["apps"]}`},
		{def: "StreamMessage", doc: `{"type": "invalidate", "topics": ["tokens", "pairing-codes"]}`},
		{def: "TokenList", doc: `{"tokens": []}`},
		{def: "RuleStates", doc: `{"rules": []}`},
		{def: "RuleState", doc: okRuleState},
		{def: "RuleState", doc: `{"rule": "r", "state": "paused", "pauses": [{"cause": "manual", "at": "2026-12-07T10:00:00.000Z",
			"by": "tok_5d1c0b7e9a2f4c11"}], "pins": [], "held": 0}`},
		{def: "PinRequest", doc: `{"version": "1.2.0"}`},
		{def: "AppCheck", doc: `{"app": "invoicer", "version": "1.0.0", "against": null,
			"report": {"breaking": false, "affected": [], "findings": []}}`},
		{def: "ContractComparison", doc: `{"app": "invoicer", "from": "1.2.0", "to": "2.0.0", "revision": 3,
			"report": {"breaking": true, "affected": ["invoice-on-order"], "findings": [{"code": "field_removed", "effect": "breaking",
			"at": "/actions/create_invoice/input", "path": ["currency"], "reason": "removed",
			"rules": [{"rule": "invoice-on-order", "fields": ["currency"]}]}]}}`},
		{def: "ContractComparison", doc: `{"app": "invoicer", "from": "1.2.0", "to": "1.2.0", "revision": 0,
			"report": {"breaking": false, "affected": [], "findings": []}}`},
		{def: "ContractComparisonQuery", doc: `{"from": "1.2.0", "to": "10.12.3-beta.4+build.77"}`},
		{def: "TokenList", doc: `{"tokens": [` + okListEntry + `]}`},
		{def: "Token", doc: `{"id": "tok_5d1c0b7e9a2f4c11", "kind": "app", "app": "shop", "prefix": "kpl_live_3f9a",
			"scopes": ["actions:call:notes"], "createdAt": "2026-12-06T15:21:40.502Z", "lastUsedAt": "2026-12-06T15:22:00.000Z", "serverCredential": null}`},
		{def: "PairingCode", doc: `{` + okCode + `, "code": "KPL-7Q4-M2X", "status": "active"}`},
		{def: "PairingCode", doc: `{` + okCode + `, "status": "active"}`},
		{def: "PairingCode", doc: `{` + okCode + `, "status": "expired"}`},
		{def: "PairingCode", doc: `{` + okCode + `, "status": "used",
			"usedAt": "2026-12-06T15:21:40.502Z", "app": "shop", "tokenId": "tok_5d1c0b7e9a2f4c11"}`},
		{def: "AppList", doc: `{"apps": []}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/not-found", "title": "Not found", "status": 404, "detail": "No.", "code": "not_found"}`},
		{def: "AppList", doc: `{"apps": [` + okApp + `]}`},
		{def: "StreamMessage", doc: `{"type": "invalidate", "topics": ["traffic"]}`},
		{def: "Traffic", doc: okTraffic},
		{def: "PairingCodeText", doc: `"KPL-7Q4-M2X"`},
		{def: "PairingRequest", doc: `{"code": "7q4 m2x", "manifest": {"koopla": "0.1"}}`},
		{def: "Pairing", doc: okPairing},
		{def: "Pairing", doc: okPairingHead + `, "rules": {"using": 0, "paused": []}}`},
		{def: "PairingRequest", doc: `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp"}}`},
		{def: "Pairing", doc: okMCPPairing},
		{def: "McpSync", doc: okMCPSync},
		{def: "McpSync", doc: strings.Replace(strings.Replace(okMCPSync, `"published"`, `"unchanged"`, 1), `"1.0.0"`, `"2.0.0"`, 1)},
		{def: "ContractCheck", doc: okCheck},
		{def: "ContractCheck", doc: `{"app": "budget", "version": "1.0.0", "hub": {"name": "hub.local"}, "live": null, "publish": "new",
			"nextVersion": null, "using": 0, "report": {"breaking": false, "affected": [], "findings": []}, "rules": []}`},
		{def: "ContractCheckRule", doc: `{"rule": "purge", "on": "budget.row.deleted", "call": "ledger.purge", "map": {}}`},
		{def: "TokenRequest", doc: `{"kind": "ci", "app": "budget"}`},
		{def: "CreatedToken", doc: `{"secret": "kpl_ci_55f1` + zeros60 + `", "token": ` + okCIToken + `}`},
		{def: "SignInLink", doc: `{"secret": "kpl_link_55f1` + zeros60 + `", "expiresAt": "2026-12-12T09:00:00.000Z"}`},
		{def: "Token", doc: okCIToken},
		{def: "Token", doc: okMCPToken},
		{def: "Token", doc: strings.Replace(okMCPToken, `"ok"`, `"unreadable"`, 1)},
		{def: "Token", doc: strings.Replace(okMCPToken, `"ok"`, `"other_origin"`, 1)},
		{def: "PairingRequest", doc: `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp",
			"bearer": "made-up.bearer_4f9a~token"}}`},
		{def: "Token", doc: okOAuthToken},
		{def: "Token", doc: strings.Replace(okOAuthToken, `"ok"`, `"needs_consent"`, 1)},
		{def: "Token", doc: strings.Replace(okOAuthToken, `"expiresAt": "2026-12-12T11:21:40.502Z", "refreshFailure": null`,
			`"expiresAt": null, "refreshFailure": {"at": "2026-12-12T11:16:40.502Z", "failure": "refused", "error": "invalid_grant"}`, 1)},
		{def: "Token", doc: strings.Replace(okOAuthToken, `"refreshFailure": null`,
			`"refreshFailure": {"at": "2026-12-12T11:16:40.502Z", "failure": "unreachable", "error": null}`, 1)},
		{def: "PairingRequest", doc: `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp", "oauth": {}}}`},
		{def: "PairingRequest", doc: `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp",
			"oauth": {"consent": "cs_4f1c09a2e7b3d815"}}}`},
		{def: "PairingPending", doc: `{"consent": ` + okConsent + `}`},
		{def: "Consent", doc: okConsent},
		{def: "Consent", doc: strings.Replace(strings.Replace(okConsent, `"token": null`, `"token": "tok_5d1c0b7e9a2f4c14"`, 1), `"pending"`, `"done"`, 1)},
		{def: "Consent", doc: strings.Replace(okConsent, `"state": "pending", "reason": null, "error": null`,
			`"state": "failed", "reason": "refused", "error": "invalid_scope"`, 1)},
		{def: "Consent", doc: strings.Replace(okConsent, `"state": "pending", "reason": null`, `"state": "failed", "reason": "expired"`, 1)},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/mcp-unreachable", "title": "MCP server unreachable", "status": 502,
			"detail": "The MCP server needs authorization.", "code": "mcp_unreachable", "reason": "authorization",
			"authorizationServer": "https://auth.acme.internal"}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/oauth-unavailable", "title": "OAuth unavailable", "status": 502,
			"detail": "No registration endpoint.", "code": "oauth_unavailable", "reason": "no_registration",
			"authorizationServer": "https://auth.acme.internal"}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/consent-failed", "title": "Sign-in failed", "status": 409,
			"detail": "Refused.", "code": "consent_failed", "reason": "refused", "error": "invalid_scope"}`},
		{def: "StreamMessage", doc: `{"type": "invalidate", "topics": ["consents", "tokens"]}`},
		{def: "ServerCredentialRequest", doc: `{"bearer": "a!b#c$d%e&f*g+h/i=j?k^l|m~n"}`},
		{def: "ServerCredentialRequest", doc: `{"bearer": "` + strings.Repeat("~", 4096) + `"}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/mcp-unreachable", "title": "MCP server unreachable", "status": 502,
			"detail": "The MCP server refused the bearer token (HTTP status 401).", "code": "mcp_unreachable", "reason": "authorization_refused"}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/forbidden", "title": "Forbidden", "status": 403,
			"detail": "No.", "code": "forbidden", "scope": "actions:serve"}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/forbidden", "title": "Forbidden", "status": 403,
			"detail": "No.", "code": "forbidden", "role": "editor"}`},
	} {
		if err := validate.HubAPI(tt.def, []byte(tt.doc)); err != nil {
			t.Errorf("HubAPI(%s, %s): %v", tt.def, tt.doc, err)
		}
	}
}

func TestHubAPIRejectsBodiesThatBreakTheSchema(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name, def, doc string
		want           []validate.Problem
	}{
		{
			name: "an invite for a role that doesn't exist",
			def:  "InviteRequest",
			doc:  `{"email": "mira@acme.io", "role": "admin"}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/role", Message: `value must be one of 'viewer', 'editor', 'owner'`}},
		},
		{
			name: "retention of 14 days",
			def:  "SettingsRequest",
			doc:  `{"eventRetentionDays": 14}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/eventRetentionDays", Message: `value must be one of 7, 30, 90`}},
		},
		{
			name: "settings that change nothing",
			def:  "SettingsRequest",
			doc:  `{}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: `minProperties: got 0, want 1`}},
		},
		{
			name: "a notification kind that doesn't exist",
			def:  "NotificationChannelRequest",
			doc:  `{"enabled": true, "kinds": ["app_offline"]}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/kinds/0", Message: `value must be one of 'contract_broke', 'rule_failing'`}},
		},
		{
			name: "unknown member",
			def:  "Hub",
			doc:  `{"name": "h", "version": "dev", "uptime": 3, "health": {"status": "ok", "checks": []}, "you": {"kind": "operator", "role": "owner", "member": null}}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/uptime", Message: `"uptime" is not allowed`}},
		},
		{
			name: "failing check without its detail",
			def:  "Hub",
			doc:  `{"name": "h", "version": "dev", "health": {"status": "degraded", "checks": [{"name": "store", "status": "failing"}]}, "you": {"kind": "operator", "role": "owner", "member": null}}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/health/checks/0", Message: "missing properties 'detail', 'since'"}},
		},
		{
			name: "app without firstSeenAt",
			def:  "App",
			doc:  strings.Replace(okApp, `"firstSeenAt": "2026-12-01T09:12:44.218Z", `, "", 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'firstSeenAt'"}},
		},
		{
			name: "empty group",
			def:  "App",
			doc:  strings.Replace(okApp, `"group": "Finance"`, `"group": ""`, 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/group", Message: "minLength: got 0, want 1"}},
		},
		{
			name: "ok as a failure",
			def:  "Traffic",
			doc:  strings.Replace(okTraffic, `"outcome": "output_invalid"`, `"outcome": "ok"`, 1),
		},
		{
			name: "a rule's last call with a negative duration",
			def:  "Traffic",
			doc:  strings.Replace(okTraffic, `"durationMs": null`, `"durationMs": -1`, 1),
		},
		{
			name: "a contract pause without its versions",
			def:  "RuleState",
			doc:  strings.Replace(okRuleState, `"good": "1.2.0", `, "", 1),
		},
		{
			name: "a manual pause that names an app",
			def:  "RuleState",
			doc:  strings.Replace(okRuleState, `"cause": "contract"`, `"cause": "manual"`, 1),
		},
		{
			name: "an unknown rule state",
			def:  "RuleState",
			doc:  strings.Replace(okRuleState, `"state": "paused"`, `"state": "stopped"`, 1),
		},
		{
			name: "a comparison query without to",
			def:  "ContractComparisonQuery",
			doc:  `{"from": "1.2.0"}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'to'"}},
		},
		{
			name: "a comparison query with a version given twice",
			def:  "ContractComparisonQuery",
			doc:  `{"from": ["1.2.0", "1.3.0"], "to": "2.0.0"}`,
		},
		{
			name: "a comparison query with a version that isn't one",
			def:  "ContractComparisonQuery",
			doc:  `{"from": "latest", "to": "2.0.0"}`,
		},
		{
			name: "a comparison with a negative revision",
			def:  "ContractComparison",
			doc: `{"app": "invoicer", "from": "1.2.0", "to": "2.0.0", "revision": -1,
				"report": {"breaking": false, "affected": [], "findings": []}}`,
		},
		{
			name: "unknown topic",
			def:  "StreamMessage",
			doc:  `{"type": "invalidate", "topics": ["rulez"]}`,
		},
		{
			name: "a used code without its token",
			def:  "PairingCode",
			doc:  `{` + okCode + `, "status": "used", "usedAt": "2026-12-06T15:21:40.502Z", "app": "shop"}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'tokenId'"}},
		},
		{
			name: "an active code that names an app",
			def:  "PairingCode",
			doc:  `{` + okCode + `, "status": "active", "app": "shop"}`,
		},
		{
			name: "a code in another format",
			def:  "PairingCode",
			doc:  `{` + okCode + `, "status": "active", "code": "KPL-OOO-111"}`,
		},
		{
			name: "a token without lastUsedAt",
			def:  "Token",
			doc:  `{"id": "tok_5d1c0b7e9a2f4c11", "kind": "app", "app": "shop", "prefix": "kpl_live_3f9a", "scopes": ["actions:serve"], "createdAt": "2026-12-06T15:21:40.502Z", "serverCredential": null}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'lastUsedAt'"}},
		},
		{
			name: "a token that shows its secret",
			def:  "Token",
			doc:  `{"id": "tok_5d1c0b7e9a2f4c11", "kind": "app", "app": "shop", "prefix": "kpl_live_3f9a2c0000", "scopes": ["actions:serve"], "createdAt": "2026-12-06T15:21:40.502Z", "lastUsedAt": null, "serverCredential": null}`,
		},
		{
			name: "a pairing code in lower case",
			def:  "PairingCodeText",
			doc:  `"kpl-7q4-m2x"`,
		},
		{
			name: "a pairing code without its second group",
			def:  "PairingCodeText",
			doc:  `"KPL-7Q4"`,
		},
		{
			name: "a pairing code with letters people confuse",
			def:  "PairingCodeText",
			doc:  `"KPL-OIL-012"`,
		},
		{
			name: "a pairing request with neither a manifest nor an MCP server",
			def:  "PairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X"}`,
			want: []validate.Problem{
				{Code: validate.CodeSchema, At: "", Message: "missing property 'manifest'"},
				{Code: validate.CodeSchema, At: "", Message: "missing property 'mcp'"},
			},
		},
		{
			name: "a pairing request with both a manifest and an MCP server",
			def:  "PairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "manifest": {}, "mcp": {"app": "mailer", "url": "https://mailer.example/mcp"}}`,
		},
		{
			name: "an MCP pairing request for a stdio server",
			def:  "PairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "stdio:node main.js"}}`,
		},
		{
			name: "an MCP pairing request with an app id that isn't one",
			def:  "McpPairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "mcp": {"app": "Mailer", "url": "https://mailer.example/mcp"}}`,
		},
		{
			name: "a pairing with a secret and an MCP sync",
			def:  "Pairing",
			doc:  strings.Replace(okMCPPairing, `{"token"`, `{"secret": "kpl_live_3f9a`+zeros60+`", "token"`, 1),
		},
		{
			name: "a pairing with neither a secret nor an MCP sync",
			def:  "Pairing",
			doc:  strings.Replace(okPairing, `"secret": "kpl_live_3f9a`+zeros60+`", `, "", 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'secret'"}},
		},
		{
			name: "a sync with a skip code of no kind",
			def:  "McpSync",
			doc:  strings.Replace(okMCPSync, `"name_invalid"`, `"renamed"`, 1),
		},
		{
			name: "a sync without its relaxed patterns",
			def:  "McpSync",
			doc:  strings.Replace(okMCPSync, `"relaxed": [], `, "", 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'relaxed'"}},
		},
		{
			name: "a token without its server credential",
			def:  "Token",
			doc:  strings.Replace(okListEntry, `, "serverCredential": null`, "", 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'serverCredential'"}},
		},
		{
			name: "a server credential that shows its value",
			def:  "Token",
			doc:  strings.Replace(okMCPToken, `"state": "ok"`, `"state": "ok", "bearer": "secret"`, 1),
		},
		{
			name: "a server credential for a url, not an origin",
			def:  "Token",
			doc:  strings.Replace(okMCPToken, `"https://mailer.acme.internal"`, `"https://mailer.acme.internal/mcp"`, 1),
		},
		{
			name: "a server credential in a state of no kind",
			def:  "Token",
			doc:  strings.Replace(okMCPToken, `"ok"`, `"expired"`, 1),
		},
		{
			name: "an oauth grant without its issuer",
			def:  "Token",
			doc:  strings.Replace(okOAuthToken, `"issuer": "https://auth.acme.internal", `, "", 1),
		},
		{
			name: "a bearer token with an issuer",
			def:  "Token",
			doc:  strings.Replace(okMCPToken, `"state": "ok"`, `"state": "ok", "issuer": "https://auth.acme.internal"`, 1),
		},
		{
			name: "an oauth grant that shows its access token",
			def:  "Token",
			doc:  strings.Replace(okOAuthToken, `"refreshFailure": null`, `"refreshFailure": null, "access": "secret"`, 1),
		},
		{
			name: "a pairing with both a bearer token and oauth",
			def:  "PairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp", "bearer": "t", "oauth": {}}}`,
		},
		{
			name: "a sign-in that waits for a consent of another form",
			def:  "PairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.acme.internal/mcp", "oauth": {"consent": "cs_1"}}}`,
		},
		{
			name: "a pending sign-in with a reason",
			def:  "Consent",
			doc:  strings.Replace(okConsent, `"reason": null`, `"reason": "denied"`, 1),
		},
		{
			name: "a failed sign-in without a reason",
			def:  "Consent",
			doc:  strings.Replace(okConsent, `"pending"`, `"failed"`, 1),
		},
		{
			name: "a sign-in that holds a code",
			def:  "Consent",
			doc:  strings.Replace(okConsent, `"error": null`, `"error": null, "code": "secret"`, 1),
		},
		{
			name: "an OAuth error code with a quote",
			def:  "OAuthErrorCode",
			doc:  `"invalid\"scope"`,
		},
		{
			name: "an OAuth error code over 64 characters",
			def:  "OAuthErrorCode",
			doc:  `"` + strings.Repeat("e", 65) + `"`,
		},
		{
			name: "an empty bearer token",
			def:  "ServerCredentialRequest",
			doc:  `{"bearer": ""}`,
		},
		{
			name: "a bearer token with its scheme",
			def:  "ServerCredentialRequest",
			doc:  `{"bearer": "Bearer abc"}`,
		},
		{
			name: "a bearer token with a line break",
			def:  "BearerToken",
			doc:  `"abc\r\nX-Injected: 1"`,
		},
		{
			name: "a bearer token over 4,096 characters",
			def:  "BearerToken",
			doc:  `"` + strings.Repeat("a", 4097) + `"`,
		},
		{
			name: "an MCP pairing request with an empty bearer token",
			def:  "McpPairingRequest",
			doc:  `{"code": "KPL-7Q4-M2X", "mcp": {"app": "mailer", "url": "https://mailer.example/mcp", "bearer": ""}}`,
		},
		{
			name: "a problem with a reason of no kind",
			def:  "Problem",
			doc:  `{"type": "https://koopla.dev/docs/errors/mcp-unreachable", "title": "t", "status": 502, "detail": "d", "code": "mcp_unreachable", "reason": "unauthorized"}`,
		},
		{
			name: "a pairing without its rules",
			def:  "Pairing",
			doc:  okPairingHead + `}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'rules'"}},
		},
		{
			name: "a paused rule without findings",
			def:  "Pairing",
			doc: okPairingHead + `, "rules": {"using": 1, "paused": [{"rule": "invoice-on-order", "on": "shop.order.paid",
				"call": "invoicer.create_invoice", "findings": []}]}}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/rules/paused/0/findings", Message: "minItems: got 0, want 1"}},
		},
		{
			name: "a pairing with a secret of another kind",
			def:  "Pairing",
			doc:  strings.Replace(okPairing, `"kpl_live_3f9a`, `"kpl_op_3f9a`, 1),
		},
		{
			name: "a token without its kind",
			def:  "Token",
			doc:  strings.Replace(okCIToken, `"kind": "ci", `, "", 1),
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'kind'"}},
		},
		{
			name: "a token request of another kind",
			def:  "TokenRequest",
			doc:  `{"kind": "app", "app": "budget"}`,
		},
		{
			name: "a created token with an app token's secret",
			def:  "CreatedToken",
			doc:  `{"secret": "kpl_live_55f1` + zeros60 + `", "token": ` + okCIToken + `}`,
		},
		{
			name: "a sign-in link with a session's secret",
			def:  "SignInLink",
			doc:  `{"secret": "kpl_sess_55f1` + zeros60 + `", "expiresAt": "2026-12-12T09:00:00.000Z"}`,
		},
		{
			name: "a sign-in link without its expiry",
			def:  "SignInLink",
			doc:  `{"secret": "kpl_link_55f1` + zeros60 + `"}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'expiresAt'"}},
		},
		{
			name: "a check without its rules",
			def:  "ContractCheck",
			doc:  okCheckHead + `}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'rules'"}},
		},
		{
			name: "a check with an unknown publish outcome",
			def:  "ContractCheck",
			doc:  strings.Replace(okCheck, `"publish": "new"`, `"publish": "maybe"`, 1),
		},
		{
			name: "a finding with an unknown code",
			def:  "CompatFinding",
			doc:  `{"code": "renamed", "effect": "breaking", "at": "/actions/add_row/input", "path": [], "reason": "renamed", "rules": []}`,
		},
		{
			name: "a finding without its reason",
			def:  "CompatFinding",
			doc:  `{"code": "field_removed", "effect": "breaking", "at": "/actions/add_row/input", "path": ["amount"], "rules": []}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'reason'"}},
		},
		{
			name: "a local hub without its pid",
			def:  "LocalHub",
			doc:  `{"url": "http://127.0.0.1:7400", "version": "0.2.0", "startedAt": "2026-12-12T09:14:03.120Z"}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "", Message: "missing property 'pid'"}},
		},
		{
			name: "a local hub on https",
			def:  "LocalHub",
			doc:  strings.Replace(okLocalHub, "http://", "https://", 1),
		},
		{
			name: "a local hub's url with a path",
			def:  "LocalHub",
			doc:  strings.Replace(okLocalHub, ":7400", ":7400/api", 1),
		},
		{
			name: "a local hub's pid of zero",
			def:  "LocalHub",
			doc:  strings.Replace(okLocalHub, "4242", "0", 1),
		},
		{
			name: "unknown message type",
			def:  "StreamMessage",
			doc:  `{"type": "activity"}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got := problems(t, validate.HubAPI(tt.def, []byte(tt.doc)))
			if tt.want == nil {
				return // only that it fails: oneOf messages depend on the validator
			}
			if diff := cmp.Diff(tt.want, got); diff != "" {
				t.Errorf("problems (-want +got):\n%s", diff)
			}
		})
	}
}

func TestHubAPIErrors(t *testing.T) {
	t.Parallel()

	if err := validate.HubAPI("Hub", []byte(`{"name":`)); !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrNotJSON", err)
	}
	for _, def := range []string{"Nope", "", "Hub/properties/name"} {
		if err := validate.HubAPI(def, []byte(okHub)); !errors.Is(err, validate.ErrUnknownDefinition) {
			t.Errorf("HubAPI(%q): got %v, want ErrUnknownDefinition", def, err)
		}
	}
}
