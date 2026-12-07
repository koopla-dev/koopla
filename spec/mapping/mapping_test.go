// The mappings/ fixtures test Check through spec/conformance. These tests
// cover what a fixture can't: Apply, the limits, the report and the messages.
package mapping_test

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/mapping"
	"github.com/koopla-dev/koopla/spec/validate"
)

func compile(t *testing.T, fields map[string]string) *mapping.Mapping {
	t.Helper()

	m, err := mapping.Compile(fields)
	if err != nil {
		t.Fatalf("Compile(%v): %v", fields, err)
	}
	return m
}

func problems(t *testing.T, err error) []validate.Problem {
	t.Helper()

	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("got %v, want an *InvalidError", err)
	}
	return invalid.Problems
}

func manifest(t *testing.T, name string) *validate.CheckedManifest {
	t.Helper()

	raw, err := fs.ReadFile(spec.Fixtures, "manifests/valid/"+name+".json")
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	m, err := validate.Manifest(raw)
	if err != nil {
		t.Fatalf("Manifest(%s): %v", name, err)
	}
	return m
}

func TestCompileReportsEverySyntaxError(t *testing.T) {
	t.Parallel()

	_, err := mapping.Compile(map[string]string{
		"lines":  "$.items.{sku, qty}",
		"amount": "$.total",
		"a/b":    "(",
	})
	got := problems(t, err)
	if len(got) != 2 || got[0].At != "/map/a~1b" || got[1].At != "/map/lines" {
		t.Fatalf("problems = %v, want one at /map/a~1b and one at /map/lines", got)
	}
	for _, p := range got {
		if p.Code != validate.CodeMappingSyntax {
			t.Errorf("code = %s, want mapping_syntax", p.Code)
		}
	}
	if !strings.Contains(got[1].Message, "S0202") {
		t.Errorf("message %q doesn't quote the JSONata error", got[1].Message)
	}
}

func TestApply(t *testing.T) {
	t.Parallel()

	payload := []byte(`{"customer":{"email":"ana@example.com"},"total":129.9,"note":null,"items":[{"sku":"A"}]}`)
	for name, tc := range map[string]struct {
		fields map[string]string
		want   string
	}{
		"quickstart": {
			map[string]string{"billTo": "$.customer.email", "amount": "$.total", "currency": `"EUR"`},
			`{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`,
		},
		"leaves out a field that gives nothing": {
			map[string]string{"billTo": "$.customer.emial", "amount": "$.total"},
			`{"amount":129.9}`,
		},
		"keeps null": {
			map[string]string{"note": "$.note"},
			`{"note":null}`,
		},
		"keeps the order of a built object": {
			map[string]string{"line": `{"sku": $.items[0].sku, "qty": 1}`},
			`{"line":{"sku":"A","qty":1}}`,
		},
		"a one-item path gives the item": {
			map[string]string{"sku": "$.items.sku", "skus": "$.items[].sku"},
			`{"sku":"A","skus":["A"]}`,
		},
		"an empty map": {map[string]string{}, `{}`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got, err := compile(t, tc.fields).Apply(context.Background(), payload)
			if err != nil {
				t.Fatalf("Apply: %v", err)
			}
			if string(got) != tc.want {
				t.Errorf("Apply = %s, want %s", got, tc.want)
			}
		})
	}
}

func TestApplyFails(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	for name, tc := range map[string]struct {
		fields  map[string]string
		payload string
		code    string // in the message
	}{
		"a failing expression":              {map[string]string{"amount": `$.total + "x"`}, `{"total":1}`, "T2002"},
		"a function, which JSON can't hold": {map[string]string{"amount": `$sum`}, `{}`, "not JSON"},
		"the sequence limit":                {map[string]string{"amount": `$count([1..200000])`}, `{}`, "D2015"},
		"the time limit": {
			map[string]string{"amount": `$sum([1..1000].($count([1..90000])))`},
			`{}`, "D1012",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := compile(t, tc.fields).Apply(ctx, []byte(tc.payload))
			got := problems(t, err)
			if len(got) != 1 || got[0].Code != validate.CodeMappingError || got[0].At != "/map/amount" {
				t.Fatalf("problems = %v, want one mapping_error at /map/amount", got)
			}
			if !strings.Contains(got[0].Message, tc.code) {
				t.Errorf("message %q doesn't contain %q", got[0].Message, tc.code)
			}
		})
	}
}

func TestApplyNotJSON(t *testing.T) {
	t.Parallel()

	_, err := compile(t, map[string]string{"a": "$.a"}).Apply(context.Background(), []byte(`{a:`))
	if !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("got %v, want ErrNotJSON", err)
	}
}

func TestCheckReport(t *testing.T) {
	t.Parallel()

	shop, invoicer := manifest(t, "shop"), manifest(t, "invoicer")
	for name, tc := range map[string]struct {
		fields map[string]string
		want   mapping.Report
	}{
		"quickstart": {
			map[string]string{"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"},
			mapping.Report{Fields: []string{"amount", "billTo", "currency"}, Unchecked: []string{}},
		},
		"a descendant path is unchecked": {
			map[string]string{"billTo": "$.customer.email", "amount": "$sum(**.quantity)", "currency": "$.currency"},
			mapping.Report{Fields: []string{"amount", "billTo", "currency"}, Unchecked: []string{"amount"}},
		},
		"$keys($) is unchecked": {
			map[string]string{"billTo": "$keys($)[0]", "amount": "$.total", "currency": "$.currency"},
			mapping.Report{Fields: []string{"amount", "billTo", "currency"}, Unchecked: []string{"billTo"}},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got, err := compile(t, tc.fields).Check(context.Background(), shop, "order.paid", invoicer, "create_invoice")
			if err != nil {
				t.Fatalf("Check: %v", err)
			}
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("Report (-want +got):\n%s", diff)
			}
		})
	}
}

func TestCheckPayloadTooLargeToSample(t *testing.T) {
	t.Parallel()

	// Eight shared schemas of ten properties each, every one the next schema:
	// 10^8 paths, which no sample can hold.
	shared := make([]string, 0, 9)
	for i := range 8 {
		props := make([]string, 10)
		for j := range props {
			props[j] = fmt.Sprintf(`"p%d": {"$ref": "#/schemas/S%d"}`, j, i+1)
		}
		shared = append(shared, fmt.Sprintf(`"S%d": {"type": "object", "properties": {%s}}`, i, strings.Join(props, ", ")))
	}
	shared = append(shared, `"S8": {"type": "string"}`)
	shop, err := validate.Manifest([]byte(`{
		"koopla": "0.1", "app": "shop", "version": "1.0.0",
		"transport": {"kind": "websocket"},
		"events": {"order.paid": {"payload": {"type": "object", "properties": {
			"email": {"type": "string"}, "total": {"type": "number"}, "currency": {"type": "string"},
			"tree": {"$ref": "#/schemas/S0"}}}}},
		"schemas": {` + strings.Join(shared, ", ") + `}
	}`))
	if err != nil {
		t.Fatalf("Manifest: %v", err)
	}

	m := compile(t, map[string]string{"billTo": "$.email", "amount": "$.total", "currency": "$.currency"})
	got, err := m.Check(context.Background(), shop, "order.paid", manifest(t, "invoicer"), "create_invoice")
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	want := mapping.Report{Fields: []string{"amount", "billTo", "currency"}, Unchecked: []string{"amount", "billTo", "currency"}}
	if diff := cmp.Diff(want, got); diff != "" {
		t.Errorf("Report (-want +got):\n%s", diff)
	}
}

func TestCheckMessages(t *testing.T) {
	t.Parallel()

	shop, invoicer := manifest(t, "shop"), manifest(t, "invoicer")
	quickstart := map[string]string{"billTo": "$.customer.email", "amount": "$.total", "currency": "$.currency"}
	with := func(field, expr string) map[string]string {
		out := map[string]string{}
		for k, v := range quickstart {
			out[k] = v
		}
		out[field] = expr
		return out
	}
	for name, tc := range map[string]struct {
		fields map[string]string
		code   validate.Code
		at     string
		says   string
	}{
		"a misspelled field is named":               {with("billTo", "$.customer.emial"), validate.CodeSourceNotFound, "/map/billTo", "customer.emial"},
		"a two-item array names its sample":         {with("billTo", "$.order.lines.sku"), validate.CodeTypeMismatch, "/map/billTo", "two items"},
		"a missing optional field names its sample": {with("billTo", "$.paidAt"), validate.CodeValueMissing, "/map/billTo", "only its required fields"},
		"a field the action lacks":                  {with("total", "$.total"), validate.CodeFieldNotFound, "/map/total", `"total"`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := compile(t, tc.fields).Check(context.Background(), shop, "order.paid", invoicer, "create_invoice")
			got := problems(t, err)
			if len(got) != 1 || got[0].Code != tc.code || got[0].At != tc.at {
				t.Fatalf("problems = %v, want one %s at %s", got, tc.code, tc.at)
			}
			if !strings.Contains(got[0].Message, tc.says) {
				t.Errorf("message %q doesn't say %q", got[0].Message, tc.says)
			}
		})
	}
}

func TestCheckUnknownEventAndAction(t *testing.T) {
	t.Parallel()

	shop, invoicer := manifest(t, "shop"), manifest(t, "invoicer")
	_, err := compile(t, nil).Check(context.Background(), shop, "order.shipped", invoicer, "send_invoice")
	got := problems(t, err)
	want := []validate.Code{validate.CodeActionNotFound, validate.CodeEventNotFound}
	if len(got) != 2 || got[0].Code != want[0] || got[0].At != "/call" || got[1].Code != want[1] || got[1].At != "/on" {
		t.Errorf("problems = %v, want action_not_found at /call and event_not_found at /on", got)
	}
}

func TestConcurrentUse(t *testing.T) {
	t.Parallel()

	m := compile(t, map[string]string{"amount": "$.total"})
	done := make(chan struct{})
	for range 8 {
		go func() {
			defer func() { done <- struct{}{} }()
			if _, err := m.Apply(context.Background(), []byte(`{"total":1}`)); err != nil {
				t.Errorf("Apply: %v", err)
			}
		}()
	}
	for range 8 {
		<-done
	}
}

func TestReads(t *testing.T) {
	t.Parallel()

	m := compile(t, map[string]string{
		"email":  "$.customer.email",
		"amount": "$.total",
		"lines":  "$.items.{\"sku\": sku, \"qty\": qty}",
		"entry":  "$string($)",
		"note":   `"paid"`,
	})
	want := []mapping.Read{
		{Field: "amount", Paths: [][]string{{"total"}}, Complete: true},
		{Field: "email", Paths: [][]string{{"customer", "email"}}, Complete: true},
		{Field: "entry", Complete: false},
		{Field: "lines", Paths: [][]string{{"items"}, {"items", "qty"}, {"items", "sku"}}, Complete: true},
		{Field: "note", Complete: true},
	}
	got := m.Reads()
	if diff := cmp.Diff(want, got, cmpopts.EquateEmpty()); diff != "" {
		t.Errorf("Reads() mismatch (-want +got):\n%s", diff)
	}

	got[0].Paths[0][0] = "changed"
	if m.Reads()[0].Paths[0][0] != "total" {
		t.Error("changing what Reads returns changes the mapping")
	}
}

func TestEvaluateKeepsWhatWorked(t *testing.T) {
	t.Parallel()

	m := compile(t, map[string]string{
		"billTo":   "$.customer.email",
		"amount":   `$.total + "x"`,
		"currency": `"EUR"`,
		"note":     "$.customer.note",
		"paidAt":   "$.paidAt",
	})
	got, err := m.Evaluate(context.Background(), []byte(`{"customer":{"email":"ana@example.com"},"total":1}`))
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	if want := `{"billTo":"ana@example.com","currency":"EUR"}`; string(got.Input) != want {
		t.Errorf("Input = %s, want %s", got.Input, want)
	}
	if diff := cmp.Diff([]string{"note", "paidAt"}, got.Missing); diff != "" {
		t.Errorf("Missing (-want +got):\n%s", diff)
	}
	if len(got.Problems) != 1 || got.Problems[0].Code != validate.CodeMappingError || got.Problems[0].At != "/map/amount" {
		t.Errorf("Problems = %v, want one mapping_error at /map/amount", got.Problems)
	}
}

func TestEvaluateStopsAtTheLimits(t *testing.T) {
	t.Parallel()

	m := compile(t, map[string]string{
		"many": `$count([1..200000])`,
		"slow": `$sum([1..1000].($count([1..90000])))`,
		"ok":   "$.a",
	})
	got, err := m.Evaluate(context.Background(), []byte(`{"a":1}`))
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	if want := `{"ok":1}`; string(got.Input) != want {
		t.Errorf("Input = %s, want %s", got.Input, want)
	}
	var at []string
	for _, p := range got.Problems {
		at = append(at, p.At)
	}
	if diff := cmp.Diff([]string{"/map/many", "/map/slow"}, at); diff != "" {
		t.Errorf("problem locations (-want +got):\n%s", diff)
	}
}

func TestEvaluateEverythingWorks(t *testing.T) {
	t.Parallel()

	got, err := compile(t, map[string]string{"a": "$.a"}).Evaluate(context.Background(), []byte(`{"a":1}`))
	if err != nil {
		t.Fatalf("Evaluate: %v", err)
	}
	if diff := cmp.Diff(mapping.Result{Input: []byte(`{"a":1}`)}, got, cmpopts.EquateEmpty()); diff != "" {
		t.Errorf("Result (-want +got):\n%s", diff)
	}
}

func TestEvaluateNotJSON(t *testing.T) {
	t.Parallel()

	_, err := compile(t, map[string]string{"a": "$.a"}).Evaluate(context.Background(), []byte(`{a:`))
	if !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("got %v, want ErrNotJSON", err)
	}
}
