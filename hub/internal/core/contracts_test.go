package core_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// invoicerWithoutCurrency is invoicerManifest whose create_invoice no
// longer takes currency, which the quickstart rule maps.
func invoicerWithoutCurrency(version string) []byte {
	doc := string(invoicerManifest(version, "http"))
	doc = strings.Replace(doc, `"required":["billTo","amount","currency"]`, `"required":["billTo","amount"]`, 1)
	doc = strings.Replace(doc, `,
					"currency":{"type":"string","pattern":"^[A-Z]{3}$"}`, "", 1)
	return []byte(doc)
}

// newContractsHub is a ruleHub with the quickstart rule applied, and the
// Contracts use case on its store.
func newContractsHub(t *testing.T) (*ruleHub, *core.Contracts) {
	t.Helper()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	return h, core.NewContracts(h.store)
}

// ciToken creates a CI token for app and returns who it authenticates as.
func ciToken(t *testing.T, h *ruleHub, app domain.AppID) domain.Principal {
	t.Helper()
	created, err := h.access.CreateToken(t.Context(), h.operator, domain.TokenRequest{Kind: domain.TokenCI, App: app})
	if err != nil {
		t.Fatalf("CreateToken: %v", err)
	}
	who, err := h.access.Authenticate(t.Context(), created.Secret)
	if err != nil {
		t.Fatalf("Authenticate the CI token: %v", err)
	}
	return who
}

func TestCheckWhoMayCheck(t *testing.T) {
	t.Parallel()
	h, contracts := newContractsHub(t)
	ctx := t.Context()

	// loop paired with contracts:check and without contracts:publish.
	loop := h.pair(t, []domain.Scope{domain.ScopeActionsServe, domain.ScopeContractsCheck, domain.ScopeEventsPublish},
		loopManifest("1.0.0", "number")).Principal()
	ci := ciToken(t, h, "invoicer")

	for _, tt := range []struct {
		name string
		who  domain.Principal
		doc  []byte
		// want is the ForbiddenError, or nil when the check is allowed.
		want *domain.ForbiddenError
	}{
		{"the operator, any app", h.operator, shopManifest("4.2.0", "string"), nil},
		{"an app token with contracts:publish, its own app", h.invoicer, invoicerManifest("1.3.0", "http"), nil},
		{"an app token with contracts:check, its own app", loop, loopManifest("1.1.0", "number"), nil},
		{"a CI token, its own app", ci, invoicerManifest("1.3.0", "http"), nil},
		{"an app token, another app", h.invoicer, shopManifest("4.1.0", "string"), &domain.ForbiddenError{App: "shop"}},
		{"a CI token, another app", ci, shopManifest("4.1.0", "string"), &domain.ForbiddenError{App: "shop"}},
		{
			"a token with neither scope, before the manifest is parsed",
			domain.Principal{Kind: domain.PrincipalApp, App: "invoicer", Scopes: []domain.Scope{domain.ScopeActionsServe}},
			[]byte("not a manifest"), &domain.ForbiddenError{Scope: domain.ScopeContractsCheck},
		},
	} {
		_, err := contracts.Check(ctx, tt.who, tt.doc)
		if tt.want == nil {
			if err != nil {
				t.Errorf("%s: Check = %v, want allowed", tt.name, err)
			}
			continue
		}
		var forbidden *domain.ForbiddenError
		if !errors.As(err, &forbidden) || *forbidden != *tt.want {
			t.Errorf("%s: Check = %v, want %+v", tt.name, err, *tt.want)
		}
	}
	if _, err := contracts.Check(ctx, domain.Principal{}, invoicerManifest("1.3.0", "http")); err == nil {
		t.Error("the zero principal may check")
	}
}

func TestCheck(t *testing.T) {
	t.Parallel()
	h, contracts := newContractsHub(t)
	ctx := t.Context()

	var headBefore domain.AuditHead
	read := func() (domain.AuditHead, domain.Version) {
		t.Helper()
		var (
			head domain.AuditHead
			app  domain.App
		)
		err := h.store.View(ctx, func(tx core.ReadTx) error {
			var err error
			if head, err = tx.AuditHead(ctx); err != nil {
				return err
			}
			app, err = tx.App(ctx, "invoicer")
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return head, app.Current
	}
	headBefore, _ = read()

	for _, tt := range []struct {
		name     string
		doc      []byte
		publish  domain.PublishOutcome
		next     string
		findings int
		rules    []domain.RuleUse
	}{
		{"a new version, the same contract", invoicerManifest("1.3.0", "http"), domain.PublishNew, "", 0, []domain.RuleUse{}},
		{"the live version again", invoicerManifest("1.2.0", "http"), domain.PublishUnchanged, "", 0, []domain.RuleUse{}},
		{"the live version over websocket: transport isn't compared", invoicerManifest("1.2.0", "websocket"), domain.PublishUnchanged, "", 0, []domain.RuleUse{}},
		{
			"a field the rule maps removed under the live version", invoicerWithoutCurrency("1.2.0"),
			domain.PublishConflict, "2.0.0", 1,
			[]domain.RuleUse{{
				ID: "invoice-on-order", On: domain.EventAddress{App: "shop", Event: "order.paid"},
				Call: domain.ActionAddress{App: "invoicer", Action: "create_invoice"}, Entries: map[string]string{"currency": "$.currency"},
			}},
		},
	} {
		got, err := contracts.Check(ctx, h.invoicer, tt.doc)
		if err != nil {
			t.Fatalf("%s: Check: %v", tt.name, err)
		}
		if got.Live == nil || got.Live.Version.String() != "1.2.0" || got.Using != 1 {
			t.Errorf("%s: Live, Using = %v, %d; want invoicer 1.2.0 and 1 rule", tt.name, got.Live, got.Using)
		}
		if got.Publish != tt.publish || got.NextVersion.String() != tt.next || len(got.Report.Findings) != tt.findings {
			t.Errorf("%s: Publish, NextVersion, findings = %s, %q, %d; want %s, %q, %d",
				tt.name, got.Publish, got.NextVersion, len(got.Report.Findings), tt.publish, tt.next, tt.findings)
		}
		if diff := cmp.Diff(tt.rules, got.Rules); diff != "" {
			t.Errorf("%s: Rules (-want +got):\n%s", tt.name, diff)
		}
	}
	// A check changes nothing: no version, no audit entry.
	if head, current := read(); head != headBefore || current.String() != "1.2.0" {
		t.Errorf("after the checks: audit head %+v and invoicer at %s, want %+v and 1.2.0", head, current, headBefore)
	}

	// An app the hub doesn't have yet has nothing to compare.
	got, err := contracts.Check(ctx, h.operator, []byte(strings.ReplaceAll(string(loopManifest("1.0.0", "number")), `"app":"loop"`, `"app":"notes"`)))
	if err != nil {
		t.Fatalf("Check of a new app: %v", err)
	}
	if got.Live != nil || got.Publish != domain.PublishNew || got.Using != 0 || len(got.Report.Findings) != 0 {
		t.Errorf("Check of a new app = %+v, want no live manifest and nothing to compare", got)
	}

	// The checker's problems for a manifest that breaks the spec.
	var invalid *domain.InvalidManifestError
	if _, err := contracts.Check(ctx, h.invoicer, []byte(`{"koopla":"0.1","app":"invoicer"}`)); !errors.As(err, &invalid) {
		t.Errorf("Check of an invalid manifest = %v, want an *InvalidManifestError", err)
	}
}

// TestCheckPredictsThePublish: a check's report is the one the publish step
// stores and pauses by (ADR-0021 §1, ADR-0022 §3), so koopla test names
// exactly the rules a deploy pauses.
func TestCheckPredictsThePublish(t *testing.T) {
	t.Parallel()
	h, contracts := newContractsHub(t)
	ctx := t.Context()
	doc := invoicerWithoutCurrency("2.0.0")

	checked, err := contracts.Check(ctx, h.invoicer, doc)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if _, err := h.registry.Publish(ctx, h.invoicer, doc); err != nil {
		t.Fatalf("Publish: %v", err)
	}
	stored, err := h.registry.Check(ctx, h.operator, "invoicer")
	if err != nil {
		t.Fatalf("Registry.Check: %v", err)
	}
	if diff := cmp.Diff(stored.Report, checked.Report); diff != "" {
		t.Errorf("the check's report differs from the publish's (-publish +check):\n%s", diff)
	}
	states, err := h.rules.States(ctx, h.operator)
	if err != nil {
		t.Fatalf("States: %v", err)
	}
	var paused []string
	for _, s := range states {
		if s.Paused() {
			paused = append(paused, string(s.Rule))
		}
	}
	if diff := cmp.Diff(checked.Report.Affected(), paused); diff != "" {
		t.Errorf("paused rules differ from the check's affected (-check +paused):\n%s", diff)
	}
}

// TestCITokenOnlyChecks: a CI token doesn't act for its app, so it can't
// publish, send heartbeats or events, or read anything else (ADR-0021 §3).
func TestCITokenOnlyChecks(t *testing.T) {
	t.Parallel()
	h, _ := newContractsHub(t)
	ctx := t.Context()
	ci := ciToken(t, h, "invoicer")

	_, err := h.registry.Publish(ctx, ci, invoicerManifest("1.3.0", "http"))
	wantForbidden(t, "Publish", err)
	wantForbidden(t, "Heartbeat", h.registry.Heartbeat(ctx, ci, "invoicer"))
	_, err = h.events.Publish(ctx, ci, "invoicer", []byte(`{"event": "invoice.paid", "payload": {}}`))
	wantForbidden(t, "events.Publish", err)
	_, err = h.access.CallKeys(ctx, ci)
	wantForbidden(t, "CallKeys", err)
	_, err = h.access.Tokens(ctx, ci)
	wantForbidden(t, "Tokens", err)
	_, err = h.rules.Active(ctx, ci)
	wantForbidden(t, "rules.Active", err)
	_, err = h.registry.App(ctx, ci, "invoicer")
	wantForbidden(t, "App", err)
}

func TestCreateToken(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	ctx := t.Context()
	h.clock.Advance(time.Minute)
	req := domain.TokenRequest{Kind: domain.TokenCI, App: "invoicer"}

	created, err := h.access.CreateToken(ctx, h.operator, req)
	if err != nil {
		t.Fatalf("CreateToken: %v", err)
	}
	if !strings.HasPrefix(created.Secret, "kpl_ci_") || len(created.Secret) != len("kpl_ci_")+64 {
		t.Errorf("Secret = %q, want kpl_ci_ and 64 hex characters", created.Secret)
	}
	tok := created.Token
	if tok.Kind != domain.TokenCI || tok.App != "invoicer" || tok.Prefix != created.Secret[:len("kpl_ci_")+4] ||
		tok.Hash != domain.HashSecret(created.Secret) || !cmp.Equal(tok.Scopes, domain.CIScopes()) {
		t.Errorf("Token = %+v", tok)
	}
	who, err := h.access.Authenticate(ctx, created.Secret)
	if err != nil {
		t.Fatalf("Authenticate: %v", err)
	}
	want := domain.Principal{Kind: domain.PrincipalCI, App: "invoicer", Scopes: domain.CIScopes(), Token: tok.ID}
	if diff := cmp.Diff(want, who); diff != "" {
		t.Errorf("Principal (-want +got):\n%s", diff)
	}

	// Listed with the app tokens, under its app, newest first.
	tokens, err := h.access.Tokens(ctx, h.operator)
	if err != nil {
		t.Fatal(err)
	}
	if len(tokens) != 3 || tokens[0].ID != tok.ID || tokens[1].ID != h.invoicer.Token || tokens[2].App != "shop" {
		t.Errorf("Tokens = %+v, want the CI token, invoicer's app token, then shop's", tokens)
	}

	// The audit log records it, naming the token and never its secret.
	var last []domain.AuditEntry
	err = h.store.View(ctx, func(tx core.ReadTx) error {
		var err error
		last, err = tx.AuditEntriesBefore(ctx, 0, 1)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if e := last[0]; e.Action != domain.AuditTokenCICreated || e.Actor != domain.AuditByOperator ||
		string(e.Detail) != `{"app":"invoicer","token":"`+string(tok.ID)+`","prefix":"`+tok.Prefix+`"}` {
		t.Errorf("the last audit entry = %+v %s", e, e.Detail)
	}

	// A reset of the operator token keeps it; revoking it ends it.
	if _, err := h.access.ResetOperator(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := h.access.Authenticate(ctx, created.Secret); err != nil {
		t.Errorf("the CI token after an operator reset: %v", err)
	}
	if err := h.access.RevokeToken(ctx, h.operator, tok.ID); err != nil {
		t.Fatalf("RevokeToken: %v", err)
	}
	if _, err := h.access.Authenticate(ctx, created.Secret); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("the CI token after revoking it: %v, want ErrUnauthenticated", err)
	}

	for _, who := range []domain.Principal{h.invoicer, who, {}} {
		_, err := h.access.CreateToken(ctx, who, req)
		wantForbidden(t, "CreateToken", err)
	}
	var notFound *domain.NotFoundError
	if _, err := h.access.CreateToken(ctx, h.operator, domain.TokenRequest{Kind: domain.TokenCI, App: "nope"}); !errors.As(err, &notFound) || notFound.App != "nope" {
		t.Errorf("CreateToken for an unknown app = %v, want a *domain.NotFoundError naming it", err)
	}
}
