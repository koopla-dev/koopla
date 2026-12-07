package core_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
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

// pausedBy is what a pairing report says of a paused rule: its id, and
// each finding it uses as "code at path".
type pausedBy map[domain.RuleID][]string

func pausedOf(r domain.AppRules) pausedBy {
	if len(r.Paused) == 0 {
		return nil
	}
	out := pausedBy{}
	for _, p := range r.Paused {
		for _, f := range p.Findings {
			out[p.Rule] = append(out[p.Rule], string(f.Code)+" "+f.At+"/"+strings.Join(f.Path, "."))
		}
	}
	return out
}

// TestPairReportsTheRulesThatUseTheApp: the pairing's report comes from
// the publish step, which pauses the rules a new version breaks (ADR-0022
// §3).
func TestPairReportsTheRulesThatUseTheApp(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name     string
		rules    []string
		manifest []byte
		using    int
		paused   pausedBy
	}{
		{
			name:     "no rules",
			manifest: invoicerManifest("1.3.0", "http"),
		},
		{
			name:     "a rule that uses another app",
			rules:    []string{quickstartRule},
			manifest: loopManifest("1.0.1", "number"),
		},
		{
			name:     "a compatible rule",
			rules:    []string{quickstartRule},
			manifest: invoicerManifest("1.3.0", "http"),
			using:    1,
		},
		{
			name:     "a compatible rule, at its on",
			rules:    []string{quickstartRule},
			manifest: shopManifest("4.1.0", "string"),
			using:    1,
		},
		{
			name:     "a rule broken at its on",
			rules:    []string{quickstartRule},
			manifest: shopManifest("5.0.0", "number"),
			using:    1,
			paused:   pausedBy{"invoice-on-order": {"type_changed /events/order.paid/payload/customer.email"}},
		},
		{
			name:     "a rule broken at its call",
			rules:    []string{quickstartRule},
			manifest: invoicerWithout("2.0.0"),
			using:    1,
			paused:   pausedBy{"invoice-on-order": {"action_removed /actions/create_invoice/"}},
		},
		{
			name:     "a rule with the app at both ends",
			rules:    []string{quickstartRule, loopRule},
			manifest: loopManifest("2.0.0", "string"),
			using:    1,
			paused:   pausedBy{"ping-pong": {"type_changed /events/ball.hit/payload/n"}},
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
			if paired.Rules.Using != tt.using {
				t.Errorf("Using = %d, want %d", paired.Rules.Using, tt.using)
			}
			if diff := cmp.Diff(tt.paused, pausedOf(paired.Rules)); diff != "" {
				t.Errorf("Paused (-want +got):\n%s", diff)
			}
			states, err := h.rules.States(t.Context(), h.operator)
			if err != nil {
				t.Fatal(err)
			}
			for _, s := range states {
				if _, want := tt.paused[s.Rule]; s.Paused() != want {
					t.Errorf("rule %s paused = %t, want %t", s.Rule, s.Paused(), want)
				}
			}
		})
	}
}

// TestPairPausesAfterPairing: a breaking change doesn't stop the pairing.
// The code is spent, the version published and the rule paused (ADR-0022
// §3).
func TestPairPausesAfterPairing(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)

	paired, err := h.access.Pair(t.Context(), h.code(t), invoicerWithout("2.0.0"))
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	if len(paired.Rules.Paused) != 1 || !paired.Published.Created || paired.Secret == "" {
		t.Errorf("Pair = %+v, want the token and 2.0.0 published, with one paused rule", paired)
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
	if paired.Rules.Using != 0 || paired.Rules.Paused != nil {
		t.Errorf("Rules = %+v, want no report", paired.Rules)
	}
}

// TestPairCheckErrorLeavesTheCodeActive: the check runs in the
// exchange's transaction, so when it fails the code isn't spent and no
// attempt is used (ADR-0022 §3).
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
