package compat_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec/compat"
)

// base is the invoicer the tests of ADR-0020 §5 change, one thing each.
const base = `{
	"actions": {"create_invoice": {
		"input": {"type": "object", "required": ["billTo", "amount"], "properties": {
			"billTo": {"type": "string"}, "amount": {"type": "number"}, "currency": {"type": "string"},
			"address": {"type": "object", "properties": {"city": {"type": "string"}}}}},
		"output": {"type": "object", "properties": {"id": {"type": "string"}}}}},
	"events": {"invoice.paid": {"payload": {"type": "object", "properties": {
		"id": {"type": "string"}, "amount": {"type": "number"},
		"customer": {"type": "object", "properties": {"email": {"type": "string"}}}}}}}
}`

// members returns base with edit applied, as manifest members.
func members(t *testing.T, edit func(m map[string]any)) string {
	t.Helper()

	var m map[string]any
	if err := json.Unmarshal([]byte(base), &m); err != nil {
		t.Fatal(err)
	}
	edit(m)
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSuffix(strings.TrimPrefix(string(out), "{"), "}")
}

// get walks m by member names.
func get(m map[string]any, names ...string) map[string]any {
	for _, n := range names {
		m = m[n].(map[string]any)
	}
	return m
}

func useRules(t *testing.T) []compat.Rule {
	t.Helper()

	paid := compat.Ref{App: "invoicer", Name: "invoice.paid"}
	create := compat.Ref{App: "invoicer", Name: "create_invoice"}
	return []compat.Rule{
		{ID: "reads-email", On: paid, Call: compat.Ref{App: "mailer", Name: "send"}, Map: compile(t, map[string]string{"to": "$.customer.email"})},
		{ID: "reads-customer", On: paid, Call: compat.Ref{App: "mailer", Name: "send"}, Map: compile(t, map[string]string{"who": "$.customer", "note": `"paid"`})},
		{ID: "reads-all", On: paid, Call: compat.Ref{App: "ledger", Name: "record"}, Map: compile(t, map[string]string{"entry": "$string($)"})},
		{ID: "calls", On: compat.Ref{App: "shop", Name: "order.paid"}, Call: create, Map: compile(t, map[string]string{
			"billTo": "$.email", "amount": "$.total", "address": "$.address",
		})},
		{ID: "both", On: paid, Call: create, Map: compile(t, map[string]string{"billTo": "$.customer.email", "amount": "$.amount"})},
		{ID: "empty", On: paid, Call: create},
		{ID: "elsewhere", On: compat.Ref{App: "shop", Name: "order.paid"}, Call: compat.Ref{App: "mailer", Name: "send"}, Map: compile(t, map[string]string{"x": "$string($)"})},
	}
}

// uses writes a finding's rules as "rule:field,field".
func uses(f compat.Finding) []string {
	out := []string{}
	for _, u := range f.Rules {
		out = append(out, u.Rule+":"+strings.Join(u.Fields, ","))
	}
	return out
}

func TestWhatRulesUse(t *testing.T) {
	t.Parallel()

	payload := []string{"events", "invoice.paid", "payload", "properties"}
	input := []string{"actions", "create_invoice", "input"}
	tests := []struct {
		name string
		edit func(m map[string]any)
		// want is the one finding, as summary writes it, and its uses.
		want string
		uses []string
	}{
		{
			name: "a payload field a rule reads, and the field it is in",
			edit: func(m map[string]any) {
				get(m, append(payload, "customer", "properties", "email")...)["type"] = "integer"
			},
			want: "type_changed breaking /events/invoice.paid/payload customer.email",
			uses: []string{"both:billTo", "reads-all:entry", "reads-customer:who", "reads-email:to"},
		},
		{
			name: "a payload field that contains what a rule reads",
			edit: func(m map[string]any) { get(m, append(payload, "customer")...)["type"] = []any{"object", "null"} },
			want: "type_changed breaking /events/invoice.paid/payload customer",
			uses: []string{"both:billTo", "reads-all:entry", "reads-customer:who", "reads-email:to"},
		},
		{
			name: "a payload field one rule reads",
			edit: func(m map[string]any) { delete(get(m, payload...), "amount") },
			want: "field_removed breaking /events/invoice.paid/payload amount",
			uses: []string{"both:amount", "reads-all:entry"},
		},
		{
			name: "a payload field only an incomplete read may read",
			edit: func(m map[string]any) { get(m, append(payload, "id")...)["type"] = "integer" },
			want: "type_changed breaking /events/invoice.paid/payload id",
			uses: []string{"reads-all:entry"},
		},
		{
			name: "the payload's root",
			edit: func(m map[string]any) { get(m, "events", "invoice.paid", "payload")["minProperties"] = 1 },
			want: "constraint_changed safe /events/invoice.paid/payload",
			uses: []string{"both:amount,billTo", "reads-all:entry", "reads-customer:who", "reads-email:to"},
		},
		{
			name: "the event",
			edit: func(m map[string]any) { delete(m, "events") },
			want: "event_removed breaking /events/invoice.paid",
			uses: []string{"both:", "empty:", "reads-all:", "reads-customer:", "reads-email:"},
		},
		{
			name: "the action",
			edit: func(m map[string]any) {
				m["actions"] = map[string]any{"other": map[string]any{"input": map[string]any{"type": "object"}, "output": map[string]any{"type": "object"}}}
			},
			want: "action_removed breaking /actions/create_invoice",
			uses: []string{"both:", "calls:", "empty:"},
		},
		{
			name: "an input field a rule sets",
			edit: func(m map[string]any) { get(m, append(input, "properties", "amount")...)["type"] = "integer" },
			want: "type_changed breaking /actions/create_invoice/input amount",
			uses: []string{"both:amount", "calls:amount"},
		},
		{
			name: "an input field no rule sets",
			edit: func(m map[string]any) { delete(get(m, append(input, "properties")...), "currency") },
			want: "field_removed breaking /actions/create_invoice/input currency",
			uses: []string{},
		},
		{
			name: "a new required input field",
			edit: func(m map[string]any) {
				get(m, append(input, "properties")...)["dueDate"] = map[string]any{"type": "string"}
				get(m, input...)["required"] = []any{"billTo", "amount", "dueDate"}
			},
			want: "field_added breaking /actions/create_invoice/input dueDate",
			uses: []string{"both:", "calls:", "empty:"},
		},
		{
			name: "an input field now required",
			edit: func(m map[string]any) { get(m, input...)["required"] = []any{"billTo", "amount", "currency"} },
			want: "required_added breaking /actions/create_invoice/input currency",
			uses: []string{"both:", "calls:", "empty:"},
		},
		{
			name: "a nested input field now required, through its parent's entry",
			edit: func(m map[string]any) { get(m, append(input, "properties", "address")...)["required"] = []any{"city"} },
			want: "required_added breaking /actions/create_invoice/input address.city",
			uses: []string{"calls:address"},
		},
		{
			name: "a new optional input field",
			edit: func(m map[string]any) {
				get(m, append(input, "properties")...)["dueDate"] = map[string]any{"type": "string"}
			},
			want: "field_added safe /actions/create_invoice/input dueDate",
			uses: []string{},
		},
		{
			name: "the input's root",
			edit: func(m map[string]any) { get(m, input...)["maxProperties"] = 9 },
			want: "constraint_changed breaking /actions/create_invoice/input",
			uses: []string{"both:", "calls:", "empty:"},
		},
		{
			name: "an output field",
			edit: func(m map[string]any) {
				get(m, "actions", "create_invoice", "output", "properties", "id")["type"] = "integer"
			},
			want: "type_changed breaking /actions/create_invoice/output id",
			uses: []string{},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			r, err := compat.Compare(
				manifest(t, "invoicer", "1.0.0", members(t, func(map[string]any) {})),
				manifest(t, "invoicer", "2.0.0", members(t, tt.edit)),
				useRules(t))
			if err != nil {
				t.Fatal(err)
			}
			got := summary(r)
			if len(got) == 0 || got[0] != tt.want {
				t.Fatalf("findings = %q, want %q first", got, tt.want)
			}
			if diff := cmp.Diff(tt.uses, uses(r.Findings[0])); diff != "" {
				t.Errorf("uses (-want +got):\n%s", diff)
			}
		})
	}
}

// TestNoRules: without rules, every finding is unused and Affected is empty.
func TestNoRules(t *testing.T) {
	t.Parallel()

	r, err := compat.Compare(
		manifest(t, "invoicer", "1.0.0", members(t, func(map[string]any) {})),
		manifest(t, "invoicer", "2.0.0", members(t, func(m map[string]any) { delete(m, "events") })),
		nil)
	if err != nil {
		t.Fatal(err)
	}
	if !r.Breaking() || len(r.Affected()) != 0 || r.Findings[0].Used() {
		t.Errorf("Breaking() = %t, Affected() = %q, Used() = %t", r.Breaking(), r.Affected(), r.Findings[0].Used())
	}
	if fmt.Sprint(r.Findings[0].Rules) != "[]" {
		t.Errorf("Rules = %#v, want empty", r.Findings[0].Rules)
	}
}

// TestRulesReadThroughALoop: a change in a recursive schema is reported
// once, and a rule that reads it through the recursion still uses it
// (ADR-0020 §5).
func TestRulesReadThroughALoop(t *testing.T) {
	t.Parallel()

	changed := compat.Ref{App: "invoicer", Name: "category.changed"}
	mailer := compat.Ref{App: "mailer", Name: "send"}
	rules := []compat.Rule{
		{ID: "grandchild", On: changed, Call: mailer, Map: compile(t, map[string]string{"x": "$.children.children.name"})},
		{ID: "grandparent", On: changed, Call: mailer, Map: compile(t, map[string]string{"x": "$.parent.parent.name"})},
		{ID: "children", On: changed, Call: mailer, Map: compile(t, map[string]string{"x": "$.children"})},
		{ID: "slug", On: changed, Call: mailer, Map: compile(t, map[string]string{"x": "$.children.slug"})},
	}
	tests := []struct {
		name          string
		before, after string
		want          string
		uses          []string
	}{
		{
			name:   "a field of every category",
			before: category(""), after: category(`, "name2": {"type": "string"}`),
			want: "field_added safe /events/category.changed/payload name2",
			uses: []string{"children:x"},
		},
		{
			name:   "a field read through the loop",
			before: category(""), after: strings.Replace(category(""), `"name": {"type": "string"}`, `"name": {"type": "integer"}`, 1),
			want: "type_changed breaking /events/category.changed/payload name",
			uses: []string{"children:x", "grandchild:x", "grandparent:x"},
		},
		{
			name:   "a field that contains what a rule reads through the loop",
			before: category(""), after: strings.Replace(category(""), `"type": "array",`, `"type": "array", "maxItems": 9,`, 1),
			want: "constraint_changed safe /events/category.changed/payload children",
			uses: []string{"children:x", "grandchild:x", "slug:x"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			r, err := compat.Compare(manifest(t, "invoicer", "1.0.0", tt.before), manifest(t, "invoicer", "2.0.0", tt.after), rules)
			if err != nil {
				t.Fatal(err)
			}
			if diff := cmp.Diff([]string{tt.want}, summary(r)); diff != "" {
				t.Fatalf("findings (-want +got):\n%s", diff)
			}
			if diff := cmp.Diff(tt.uses, uses(r.Findings[0])); diff != "" {
				t.Errorf("uses (-want +got):\n%s", diff)
			}
		})
	}
}

// TestInputSetThroughALoop: a map entry that sets a recursive field uses a
// change to the schema it recurses into.
func TestInputSetThroughALoop(t *testing.T) {
	t.Parallel()

	r, err := compat.Compare(
		manifest(t, "invoicer", "1.0.0", wide(2, "")),
		manifest(t, "invoicer", "2.0.0", wide(2, `, "z": {"type": "string"}`)),
		[]compat.Rule{
			{ID: "sets-p1", Call: compat.Ref{App: "invoicer", Name: "act"}, Map: compile(t, map[string]string{"p1": "$.tree"})},
			{ID: "sets-other", Call: compat.Ref{App: "invoicer", Name: "act"}, Map: compile(t, map[string]string{"q": "$.q"})},
		})
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]string{"field_added safe /actions/act/input z"}, summary(r)); diff != "" {
		t.Fatalf("findings (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]string{"sets-p1:p1"}, uses(r.Findings[0])); diff != "" {
		t.Errorf("uses (-want +got):\n%s", diff)
	}
}
