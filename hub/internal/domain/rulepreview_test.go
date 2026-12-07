package domain_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestParseRulePreviewRequest(t *testing.T) {
	t.Parallel()

	got, err := domain.ParseRulePreviewRequest([]byte(`{"rule": {"rule": "a", "on": "shop.order.paid"}, "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1"}`))
	if err != nil {
		t.Fatalf("ParseRulePreviewRequest: %v", err)
	}
	want := domain.RulePreviewRequest{Document: []byte(`{"rule": "a", "on": "shop.order.paid"}`), Event: "evt_01M95W1M3YKGZ538QGFD6HHSN1"}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("event (-want +got):\n%s", diff)
	}

	got, err = domain.ParseRulePreviewRequest([]byte(`{"rule": {}, "sample": "least"}`))
	if err != nil || got.Sample != validate.SampleLeast {
		t.Errorf("sample: got %+v, %v", got, err)
	}

	for _, doc := range []string{
		`{"rule": {}}`,
		`{"rule": {}, "sample": "one", "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1"}`,
		`{"rule": {}, "sample": "three"}`,
		`{"rule": [], "sample": "one"}`,
		`{"sample": "one"}`,
	} {
		_, err := domain.ParseRulePreviewRequest([]byte(doc))
		var invalid *domain.InvalidRulesError
		if !errors.As(err, &invalid) {
			t.Errorf("ParseRulePreviewRequest(%s) = %v, want an *InvalidRulesError", doc, err)
		}
	}
	if _, err := domain.ParseRulePreviewRequest([]byte(`{`)); !errors.Is(err, domain.ErrRulesNotJSON) {
		t.Errorf("not JSON: got %v, want ErrRulesNotJSON", err)
	}
}

func TestContractSample(t *testing.T) {
	t.Parallel()

	shop := contract(t, "manifests/valid/shop.json")
	one, err := shop.Sample("order.paid", validate.SampleOne)
	if err != nil {
		t.Fatalf("Sample(one): %v", err)
	}
	var got struct {
		Customer struct {
			Email string `json:"email"`
		} `json:"customer"`
	}
	if err := json.Unmarshal(one, &got); err != nil || got.Customer.Email == "" {
		t.Errorf("Sample(one) = %s, %v; want a payload with customer.email", one, err)
	}
	least, err := shop.Sample("order.paid", validate.SampleLeast)
	if err != nil || string(least) == string(one) {
		t.Errorf("Sample(least) = %s, %v; want another payload", least, err)
	}
	if _, err := shop.Sample("order.lost", validate.SampleOne); !errors.Is(err, domain.ErrEventNotFound) {
		t.Errorf("an unknown event: got %v, want ErrEventNotFound", err)
	}
}

func TestPreviewRun(t *testing.T) {
	t.Parallel()

	invoicer := contract(t, "manifests/valid/invoicer.json")
	payload := []byte(`{"customer":{"email":"ana@example.com"},"total":129.9,"currency":"EUR"}`)
	for name, tc := range map[string]struct {
		rule string
		to   *domain.Contract
		want domain.PreviewRun
	}{
		"everything works": {
			`{"rule": "r", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}}`,
			invoicer,
			domain.PreviewRun{Input: []byte(`{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`)},
		},
		"a missing field and a failing one keep the rest": {
			`{"rule": "r", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": {"billTo": "$.customer.emial", "amount": "$.total + \"x\"", "currency": "$.currency"}}`,
			invoicer,
			domain.PreviewRun{
				Input:   []byte(`{"currency":"EUR"}`),
				Missing: []string{"billTo"},
				Problems: []validate.Problem{
					{Code: validate.CodeMappingError, At: "/map/amount"},
					{Code: validate.CodeSchema, At: "/input"},
				},
			},
		},
		"the input breaks the action's schema": {
			`{"rule": "r", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": {"billTo": "$.customer.email", "amount": "$.total", "currency": "\"eur\""}}`,
			invoicer,
			domain.PreviewRun{
				Input:    []byte(`{"amount":129.9,"billTo":"ana@example.com","currency":"eur"}`),
				Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/input/currency"}},
			},
		},
		"no action to check against": {
			`{"rule": "r", "on": "shop.order.paid", "call": "invoicer.send", "map": {"to": "$.customer.email"}}`,
			invoicer,
			domain.PreviewRun{Input: []byte(`{"to":"ana@example.com"}`)},
		},
		"no app to check against": {
			`{"rule": "r", "on": "shop.order.paid", "call": "ledger.add", "map": {"to": "$.customer.email"}}`,
			nil,
			domain.PreviewRun{Input: []byte(`{"to":"ana@example.com"}`)},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got, err := domain.RunPreview(context.Background(), parseRule(t, "r.yaml", tc.rule), payload, tc.to)
			if err != nil {
				t.Fatalf("RunPreview: %v", err)
			}
			opts := cmp.Options{cmpopts.EquateEmpty(), cmpopts.IgnoreFields(validate.Problem{}, "Message")}
			if diff := cmp.Diff(tc.want, got, opts); diff != "" {
				t.Errorf("RunPreview (-want +got):\n%s", diff)
			}
		})
	}
}
