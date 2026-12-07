package core_test

import (
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The tests of the preview (ADR-0023 §12).

func (h *ruleHub) preview(t *testing.T, rule string, event domain.EventID, sample string) domain.RulePreview {
	t.Helper()
	p, err := h.rules.Preview(t.Context(), h.operator, domain.RulePreviewRequest{Document: []byte(rule), Event: event, Sample: sample})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	return p
}

// codesAt lists each problem as code@at.
func codesAt(problems []validate.Problem) []string {
	out := []string{}
	for _, p := range problems {
		out = append(out, string(p.Code)+"@"+p.At)
	}
	return out
}

func TestPreviewChange(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)

	added := h.preview(t, quickstartRule, "", validate.SampleOne)
	if added.Check.Change != domain.RuleAdded || added.Check.Passed == nil {
		t.Fatalf("with no rules: check = %+v, want added and passing", added.Check)
	}
	if got := added.Check.Passed.From.String() + " " + added.Check.Passed.To.String(); got != "shop@4.0.1 invoicer@1.2.0" {
		t.Errorf("checked against %s, want shop@4.0.1 invoicer@1.2.0", got)
	}
	if added.Against == nil || added.Against.Sample != validate.SampleOne || added.Against.Version.String() != "4.0.1" || added.Against.Event != "" {
		t.Errorf("against = %+v, want sample one of shop 4.0.1", added.Against)
	}

	h.apply(t, quickstartRule)
	if got := h.preview(t, quickstartRule, "", validate.SampleOne).Check.Change; got != domain.RuleUnchanged {
		t.Errorf("the active rule: change = %s, want unchanged", got)
	}
	if got := h.preview(t, eurRule, "", validate.SampleOne).Check.Change; got != domain.RuleChanged {
		t.Errorf("an edit: change = %s, want changed", got)
	}
}

func TestPreviewKeepsPartialResults(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	receipt := h.publishOrderPaid(t)

	p := h.preview(t, emialRule, receipt.ID, "")
	if diff := cmp.Diff([]string{"source_not_found@/map/billTo"}, codesAt(p.Check.Problems)); diff != "" {
		t.Errorf("check problems (-want +got):\n%s", diff)
	}
	if p.Run == nil {
		t.Fatal("no run")
	}
	if want := `{"amount":129.9,"currency":"EUR"}`; string(p.Run.Input) != want {
		t.Errorf("input = %s, want %s", p.Run.Input, want)
	}
	if diff := cmp.Diff([]string{"billTo"}, p.Run.Missing); diff != "" {
		t.Errorf("missing (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]string{"schema@/input"}, codesAt(p.Run.Problems)); diff != "" {
		t.Errorf("run problems (-want +got):\n%s", diff)
	}

	fixed := `{"rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice",
		"map": {"billTo": "$lowercase($.customer.email)", "amount": "$.total", "currency": "$.currency"}}`
	p = h.preview(t, fixed, receipt.ID, "")
	if len(p.Check.Problems) != 0 || len(p.Run.Problems) != 0 {
		t.Errorf("the fixed rule: problems %v and %v, want none", p.Check.Problems, p.Run.Problems)
	}
	if want := `{"amount":129.9,"billTo":"ana@example.com","currency":"EUR"}`; string(p.Run.Input) != want {
		t.Errorf("input = %s, want %s", p.Run.Input, want)
	}
}

// TestPreviewEqualsIntakeOnARecordedEvent: the preview of the active rule
// on an event builds exactly the params intake stored for it.
func TestPreviewEqualsIntakeOnARecordedEvent(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	receipt := h.publishOrderPaid(t)
	event, deliveries := h.event(t, receipt.ID)

	p := h.preview(t, quickstartRule, receipt.ID, "")
	want := domain.PreviewPayload{
		Event: receipt.ID, ReceivedAt: event.ReceivedAt, Valid: true, Version: event.Version, Payload: event.Payload,
	}
	if diff := cmp.Diff(&want, p.Against, cmp.Comparer(func(a, b domain.Version) bool { return a.String() == b.String() })); diff != "" {
		t.Errorf("against (-want +got):\n%s", diff)
	}
	if len(deliveries) != 1 || string(deliveries[0].Params) != string(p.Run.Input) {
		t.Errorf("preview input %s, intake params %+v", p.Run.Input, deliveries)
	}
}

// TestPreviewEqualsIntake runs every mappings/valid fixture on each sample
// of its event: the preview's input equals the params intake's
// domain.Match makes from the same payload.
func TestPreviewEqualsIntake(t *testing.T) {
	t.Parallel()

	files, err := fs.Glob(spec.Fixtures, "mappings/valid/*.json")
	if err != nil || len(files) == 0 {
		t.Fatalf("no mapping fixtures: %v", err)
	}
	for _, file := range files {
		t.Run(path.Base(file), func(t *testing.T) {
			t.Parallel()
			raw, err := fs.ReadFile(spec.Fixtures, file)
			if err != nil {
				t.Fatal(err)
			}
			var fixture struct {
				Manifests []string        `json:"manifests"`
				Rule      json.RawMessage `json:"rule"`
			}
			if err := json.Unmarshal(raw, &fixture); err != nil {
				t.Fatal(err)
			}
			// The fixtures' manifests only, not newRuleHub's invoicer.
			h := &ruleHub{callsHub: newCallsHub(t), feed: core.NewFeed()}
			t.Cleanup(h.feed.Close)
			h.rules = core.NewRules(h.store, h.feed, h.clock.Now, streamRandom(2), core.Hooks{})
			for _, m := range fixture.Manifests {
				manifest, err := fs.ReadFile(spec.Fixtures, m)
				if err != nil {
					t.Fatal(err)
				}
				h.publish(t, manifest)
			}
			rule, err := domain.ParseRule("r.yaml", fixture.Rule)
			if err != nil {
				t.Fatal(err)
			}
			for _, sample := range []string{validate.SampleOne, validate.SampleTwo, validate.SampleLeast} {
				p := h.preview(t, string(fixture.Rule), "", sample)
				if p.Run == nil {
					t.Fatalf("%s: no run: %+v", sample, p.Check)
				}
				d, err := domain.Match(t.Context(), rule, domain.EventRecord{Payload: p.Against.Payload}, "call_0000000000000001")
				if err != nil {
					t.Fatal(err)
				}
				if len(p.Run.Problems) == 0 && string(d.Params) != string(p.Run.Input) {
					t.Errorf("%s: preview input %s, intake params %s", sample, p.Run.Input, d.Params)
				}
				if (d.Problems != nil) != slicesHasMappingError(p.Run.Problems) {
					t.Errorf("%s: intake problems %v, preview problems %v", sample, d.Problems, p.Run.Problems)
				}
			}
		})
	}
}

func slicesHasMappingError(problems []validate.Problem) bool {
	for _, p := range problems {
		if p.Code == validate.CodeMappingError {
			return true
		}
	}
	return false
}

func TestPreviewPinned(t *testing.T) {
	t.Parallel()
	h := pausedHub(t, quickstartRule)
	if _, err := h.rules.Pin(t.Context(), h.operator, "invoice-on-order", "invoicer", "1.2.0"); err != nil {
		t.Fatalf("Pin: %v", err)
	}

	// Unchanged: held to its pin, so it passes against 1.2.0, and the
	// input of a real order is checked against 1.2.0's create_invoice.
	held := h.preview(t, quickstartRule, h.publishOrderPaid(t).ID, "")
	if held.Check.Passed == nil || held.Check.Passed.To.String() != "invoicer@1.2.0" {
		t.Errorf("the pinned rule: check = %+v, want passing against invoicer@1.2.0", held.Check)
	}
	if len(held.Run.Problems) != 0 {
		t.Errorf("the pinned rule's input: %v, want it checked against 1.2.0", held.Run.Problems)
	}

	// Changed: an apply drops the pin, so it is checked against 2.0.0.
	changed := h.preview(t, eurRule, "", validate.SampleOne)
	if diff := cmp.Diff([]string{"field_not_found@/map/currency"}, codesAt(changed.Check.Problems)); diff != "" {
		t.Errorf("a changed rule (-want +got):\n%s", diff)
	}
}

func TestPreviewWithoutRun(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	for name, tc := range map[string]struct {
		rule   string
		change domain.RuleChange
		want   []string
	}{
		"a rule that doesn't parse": {`{"rule": "a", "on": "shop.order.paid"}`, "", []string{"schema@"}},
		"a missing app": {
			`{"rule": "a", "on": "shop.order.paid", "call": "ledger.add"}`, domain.RuleAdded,
			[]string{"app_not_found@/call"},
		},
		"a missing event": {
			`{"rule": "a", "on": "shop.order.lost", "call": "invoicer.create_invoice"}`, domain.RuleAdded,
			[]string{"event_not_found@/on"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			p := h.preview(t, tc.rule, "", validate.SampleOne)
			if p.Against != nil || p.Run != nil || p.Check.Change != tc.change {
				t.Errorf("preview = %+v, want only the check, change %q", p, tc.change)
			}
			if diff := cmp.Diff(tc.want, codesAt(p.Check.Problems)); diff != "" {
				t.Errorf("problems (-want +got):\n%s", diff)
			}
		})
	}
}

func TestPreviewRefuses(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	receipt := h.publishOrderPaid(t)

	shipped := `{"rule": "a", "on": "shop.order.shipped", "call": "invoicer.create_invoice"}`
	_, err := h.rules.Preview(t.Context(), h.operator, domain.RulePreviewRequest{Document: []byte(shipped), Event: receipt.ID})
	var mismatch *domain.EventMismatchError
	if !errors.As(err, &mismatch) || mismatch.Want.String() != "shop.order.shipped" {
		t.Errorf("another event: got %v, want *EventMismatchError", err)
	}

	_, err = h.rules.Preview(t.Context(), h.operator, domain.RulePreviewRequest{Document: []byte(quickstartRule), Event: "evt_01M95W1M3YKGZ538QGFD6HHSN9"})
	var notFound *domain.EventNotFoundError
	if !errors.As(err, &notFound) {
		t.Errorf("an unknown event: got %v, want *EventNotFoundError", err)
	}

	_, err = h.rules.Preview(t.Context(), h.shop, domain.RulePreviewRequest{Document: []byte(quickstartRule), Sample: validate.SampleOne})
	var forbidden *domain.ForbiddenError
	if !errors.As(err, &forbidden) {
		t.Errorf("an app previews: got %v, want *ForbiddenError", err)
	}
}

func TestRuleRevisions(t *testing.T) {
	t.Parallel()
	h := newRuleHub(t)
	h.apply(t, quickstartRule)
	h.apply(t, eurRule)
	got, err := h.rules.Revisions(t.Context(), h.operator, domain.RuleRevisionsQuery{Rule: "invoice-on-order", Limit: 20})
	if err != nil {
		t.Fatalf("Revisions: %v", err)
	}
	var changes []string
	for _, r := range got {
		changes = append(changes, string(r.Change))
	}
	if diff := cmp.Diff([]string{"changed", "added"}, changes); diff != "" {
		t.Errorf("changes (-want +got):\n%s", diff)
	}
	if got[0].Commit != "main@4f2a91c" || got[0].Source != "rules/a.yaml" {
		t.Errorf("newest = %+v, want main@4f2a91c from rules/a.yaml", got[0])
	}
	var forbidden *domain.ForbiddenError
	if _, err := h.rules.Revisions(t.Context(), h.shop, domain.RuleRevisionsQuery{Rule: "a", Limit: 1}); !errors.As(err, &forbidden) {
		t.Errorf("an app reads: got %v, want *ForbiddenError", err)
	}
}
