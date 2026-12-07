package core_test

import (
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// shopManifest declares order.paid with a customer whose email has the
// given JSON Schema type, as the shop.json fixture does with "string".
func shopManifest(version, emailType string) []byte {
	return []byte(`{"koopla":"0.1","app":"shop","version":"` + version + `",
		"transport":{"kind":"http","url":"https://shop.example/koopla"},
		"events":{"order.paid":{"payload":{"type":"object","required":["customer","total","currency"],"properties":{
			"customer":{"type":"object","required":["email"],"properties":{"email":{"type":"` + emailType + `"}}},
			"total":{"type":"number"},"currency":{"type":"string","pattern":"^[A-Z]{3}$"}}}}}}`)
}

// loopManifest is an app whose ball.hit event a rule maps to its own pong
// action. n is the JSON Schema type of ball.hit's n.
func loopManifest(version, n string) []byte {
	return []byte(`{"koopla":"0.1","app":"loop","version":"` + version + `",
		"transport":{"kind":"http","url":"https://loop.example/koopla"},
		"actions":{"pong":{"input":{"type":"object","required":["n"],"properties":{"n":{"type":"number"}}},"output":{"type":"object"}}},
		"events":{"ball.hit":{"payload":{"type":"object","required":["n"],"properties":{"n":{"type":"` + n + `"}}}}}}`)
}

const loopRule = `{"rule": "ping-pong", "on": "loop.ball.hit", "call": "loop.pong", "map": {"n": "$.n"}}`

// invoicerWithout declares no create_invoice: the quickstart rule's call
// then names an action the app doesn't have.
func invoicerWithout(version string) []byte {
	return []byte(`{"koopla":"0.1","app":"invoicer","version":"` + version + `",
		"transport":{"kind":"http","url":"https://invoicer.example/koopla"},
		"actions":{"void_invoice":{"input":{"type":"object"},"output":{"type":"object"}}}}`)
}

func TestPairReportsTheRulesThatUseTheApp(t *testing.T) {
	t.Parallel()

	quickstart := func(problems ...validate.Problem) domain.BrokenRule {
		return domain.BrokenRule{
			Rule:     "invoice-on-order",
			On:       domain.EventAddress{App: "shop", Event: "order.paid"},
			Call:     domain.ActionAddress{App: "invoicer", Action: "create_invoice"},
			Problems: problems,
		}
	}
	for _, tt := range []struct {
		name     string
		rules    []string
		manifest []byte
		want     domain.AppRules
	}{
		{
			name:     "no rules",
			manifest: invoicerManifest("1.3.0", "http"),
			want:     domain.AppRules{},
		},
		{
			name:     "a rule that uses another app",
			rules:    []string{quickstartRule},
			manifest: loopManifest("1.0.0", "number"),
			want:     domain.AppRules{},
		},
		{
			name:     "a compatible rule",
			rules:    []string{quickstartRule},
			manifest: invoicerManifest("1.3.0", "http"),
			want:     domain.AppRules{Using: 1},
		},
		{
			name:     "a compatible rule, at its on",
			rules:    []string{quickstartRule},
			manifest: shopManifest("4.1.0", "string"),
			want:     domain.AppRules{Using: 1},
		},
		{
			name:     "a rule broken at its on",
			rules:    []string{quickstartRule},
			manifest: shopManifest("4.1.0", "number"),
			want: domain.AppRules{Using: 1, Broken: []domain.BrokenRule{
				quickstart(validate.Problem{Code: validate.CodeTypeMismatch, At: "/map/billTo"}),
			}},
		},
		{
			name:     "a rule broken at its call",
			rules:    []string{quickstartRule},
			manifest: invoicerWithout("2.0.0"),
			want: domain.AppRules{Using: 1, Broken: []domain.BrokenRule{
				quickstart(validate.Problem{Code: validate.CodeActionNotFound, At: "/call"}),
			}},
		},
		{
			name:     "a rule with the app at both ends",
			rules:    []string{quickstartRule, loopRule},
			manifest: loopManifest("2.0.0", "string"),
			want: domain.AppRules{Using: 1, Broken: []domain.BrokenRule{{
				Rule:     "ping-pong",
				On:       domain.EventAddress{App: "loop", Event: "ball.hit"},
				Call:     domain.ActionAddress{App: "loop", Action: "pong"},
				Problems: []validate.Problem{{Code: validate.CodeTypeMismatch, At: "/map/n"}},
			}}},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newRuleHub(t)
			h.pair(t, domain.DefaultScopes(), loopManifest("1.0.0", "number"))
			if len(tt.rules) > 0 {
				h.apply(t, tt.rules...)
			}

			paired, err := h.access.Pair(t.Context(), h.code(t), tt.manifest)
			if err != nil {
				t.Fatalf("Pair: %v", err)
			}
			if diff := cmp.Diff(tt.want, paired.Rules, ignoreMessages); diff != "" {
				t.Errorf("Rules (-want +got):\n%s", diff)
			}
			for _, b := range paired.Rules.Broken {
				for _, p := range b.Problems {
					if p.Message == "" {
						t.Errorf("%s: problem %s has no message", b.Rule, p.At)
					}
				}
			}
		})
	}
}

// TestPairReportsBrokenRulesAfterPairing: a broken rule doesn't stop the
// pairing. The code is spent and the version published (ADR-0016 §4).
func TestPairReportsBrokenRulesAfterPairing(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)

	paired, err := h.access.Pair(t.Context(), h.code(t), invoicerWithout("2.0.0"))
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	if len(paired.Rules.Broken) != 1 || !paired.Published.Created || paired.Secret == "" {
		t.Errorf("Pair = %+v, want the token and 2.0.0 published, with one broken rule", paired)
	}
}

func TestPairWithAnUnknownCodeGetsNoReport(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)

	paired, err := h.access.Pair(t.Context(), "KPL-NOT-ACO", invoicerWithout("2.0.0"))
	if !errors.Is(err, domain.ErrPairingCodeInvalid) {
		t.Fatalf("error = %v, want ErrPairingCodeInvalid", err)
	}
	if paired.Rules.Using != 0 || paired.Rules.Broken != nil {
		t.Errorf("Rules = %+v, want no report", paired.Rules)
	}
}

// TestPairCheckErrorLeavesTheCodeActive: the check runs before the
// exchange's transaction, so when it fails the code isn't spent and no
// attempt is used (ADR-0016 §4).
func TestPairCheckErrorLeavesTheCodeActive(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.undecodableDelivery(t)
	created, err := h.access.CreatePairingCode(t.Context(), h.operator, nil)
	if err != nil {
		t.Fatal(err)
	}

	for range 20 {
		_, err = h.access.Pair(t.Context(), created.Code, invoicerManifest("1.3.0", "http"))
		var tooMany *domain.TooManyAttemptsError
		if err == nil || errors.Is(err, domain.ErrPairingCodeInvalid) || errors.As(err, &tooMany) {
			t.Fatalf("Pair with an undecodable rule = %v, want the check's error", err)
		}
	}
	status, err := h.access.PairingCode(t.Context(), h.operator, created.PairingCode.ID)
	if err != nil {
		t.Fatal(err)
	}
	if status.Status != domain.PairingCodeActive {
		t.Errorf("status = %s, want active", status.Status)
	}
}
