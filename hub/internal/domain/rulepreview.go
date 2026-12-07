package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/spec/mapping"
	"github.com/koopla-dev/koopla/spec/validate"
)

// RulePreviewRequest asks to run a rule document, saved or not, against a
// recorded event or a sample of its event's schema (ADR-0026 §4). Exactly
// one of Event and Sample is set.
type RulePreviewRequest struct {
	// Document is the rule as sent. ParseRule checks it, and its problems
	// are the preview's, not the request's.
	Document []byte
	Event    EventID
	// Sample is validate.SampleOne, SampleTwo or SampleLeast.
	Sample string
}

// ParseRulePreviewRequest checks the body of POST /api/v1/rules/preview
// against RulePreviewRequest in hub-api.schema.json. It returns an
// *InvalidRulesError whose problems point into the body, or an error
// matching ErrRulesNotJSON. The rule itself is not checked.
func ParseRulePreviewRequest(doc []byte) (RulePreviewRequest, error) {
	if err := validate.HubAPI("RulePreviewRequest", doc); err != nil {
		return RulePreviewRequest{}, requestError("the preview", err)
	}
	var d struct {
		Rule   json.RawMessage `json:"rule"`
		Event  string          `json:"event"`
		Sample string          `json:"sample"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return RulePreviewRequest{}, fmt.Errorf("decode the preview: %w", err)
	}
	return RulePreviewRequest{Document: d.Rule, Event: EventID(d.Event), Sample: d.Sample}, nil
}

// RulePreview is what a preview found: the check a plan would make, the
// payload the map ran on, and what the map built. Nothing is sent to any
// app. Against and Run are nil when the rule doesn't parse, or its app or
// event is missing.
type RulePreview struct {
	Against *PreviewPayload
	Check   PreviewCheck
	Run     *PreviewRun
}

// PreviewPayload is the payload a preview ran on: a recorded event, or a
// sample built from the event's schema.
type PreviewPayload struct {
	// Event, ReceivedAt and Valid are set for a recorded event; Valid is
	// false when it broke its app's contract.
	Event      EventID
	ReceivedAt time.Time
	Valid      bool
	// Sample is set for a sample.
	Sample string
	// Version is the on app's version: the one the event was checked
	// against, or the one the sample was built from.
	Version Version
	Payload []byte
}

// PreviewCheck is what POST /api/v1/rules/plan would say about the rule
// now. Passed is set when it passes, and Problems, pointing into the rule,
// when it doesn't.
type PreviewCheck struct {
	// Change is against the active set, and empty when the rule doesn't
	// parse.
	Change   RuleChange
	Passed   *RuleCheck
	Problems []validate.Problem
}

// PreviewRun is the map on the payload, as intake runs it, then the action's
// input check: mapping_error problems at /map/<field>, then the input's at
// /input/<pointer>.
type PreviewRun mapping.Result

// RunPreview runs the rule's map on payload with Mapping.Evaluate, the same
// function intake applies, and checks the fields that gave a value against
// the action's input in to, when to has the action. A nil to is an app the
// hub doesn't have.
func RunPreview(ctx context.Context, r Rule, payload []byte, to *Contract) (PreviewRun, error) {
	res, err := r.Map.Evaluate(ctx, payload)
	if err != nil {
		return PreviewRun{}, fmt.Errorf("preview rule %s: %w", r.ID, err)
	}
	run := PreviewRun(res)
	if to == nil {
		return run, nil
	}
	err = to.CheckInput(r.Call.Action, run.Input)
	var invalid *InvalidPayloadError
	switch {
	case err == nil, errors.Is(err, ErrActionNotFound):
	case errors.As(err, &invalid):
		for _, p := range invalid.Problems {
			p.At = "/input" + p.At
			run.Problems = append(run.Problems, p)
		}
	default:
		return PreviewRun{}, fmt.Errorf("preview rule %s: %w", r.ID, err)
	}
	return run, nil
}

// Sample returns the named sample of an event's payload, built from the
// event's schema (ADR-0010 §5). It fails with an error matching
// ErrEventNotFound for an event the manifest doesn't declare, and one
// matching ErrSampleTooLarge when the schema is too large to sample.
func (c *Contract) Sample(event, name string) ([]byte, error) {
	if _, ok := slices.BinarySearch(c.manifest.Events, event); !ok {
		return nil, fmt.Errorf("%w: %s has no event %q", ErrEventNotFound, c.manifest.App, event)
	}
	samples, err := c.checked.Samples(validate.EventPayload(event))
	switch {
	case errors.Is(err, validate.ErrSampleTooLarge):
		return nil, fmt.Errorf("%w: %s's %s", ErrSampleTooLarge, c.manifest.App, event)
	case err != nil:
		return nil, fmt.Errorf("sample %s of %s %s: %w", event, c.manifest.App, c.manifest.Version, err)
	}
	for _, s := range samples {
		if s.Name == name {
			return s.Value, nil
		}
	}
	return nil, fmt.Errorf("sample %s of %s: no sample %q", event, c.manifest.App, name)
}

// ErrSampleTooLarge is returned when an event's schema is too large to
// sample. Errors that match it also match validate.ErrSampleTooLarge.
var ErrSampleTooLarge = fmt.Errorf("the schema is too large to sample: %w", validate.ErrSampleTooLarge)

// EventMismatchError reports a preview's event that isn't the rule's on.
type EventMismatchError struct {
	Rule  RuleID
	Event EventID
	// Got is the event's app and name, and Want the rule's on.
	Got, Want EventAddress
}

func (e *EventMismatchError) Error() string {
	return fmt.Sprintf("event %s is %s, and rule %s is on %s", e.Event, e.Got, e.Rule, e.Want)
}
