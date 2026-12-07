package validate

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Code says which kind of rule a document breaks (ADR-0004 §1). The list is
// closed: a new code goes into the ADR, the fixtures README and both checkers
// in one PR.
type Code string

const (
	// CodeSchema means the document breaks its kind's JSON Schema.
	CodeSchema Code = "schema"
	// CodeUnresolvedRef means a $ref names nothing in the manifest (README §5
	// check 1).
	CodeUnresolvedRef Code = "unresolved_ref"
	// CodeInputNotObject means an action's input does not declare
	// "type": "object" (README §5 check 2).
	CodeInputNotObject Code = "input_not_object"
	// CodePatternNotPortable means a pattern or a patternProperties name is
	// outside the portable syntax (README §5 check 3).
	CodePatternNotPortable Code = "pattern_not_portable"

	// The codes of a rule checked against its apps' manifests (README §9).
	// Their problems point into the rule.

	// CodeAppNotFound means the hub has no app that "on" or "call" names.
	CodeAppNotFound Code = "app_not_found"
	// CodeEventNotFound means the app's current manifest doesn't declare the
	// event: "on" in a rule, "event" in an event message.
	CodeEventNotFound Code = "event_not_found"
	// CodeActionNotFound means the app's current manifest doesn't declare
	// the action "call" names.
	CodeActionNotFound Code = "action_not_found"
	// CodeMappingSyntax means an expression in "map" isn't JSONata.
	CodeMappingSyntax Code = "mapping_syntax"
	// CodeFieldNotFound means the action's input doesn't declare a field
	// that "map" sets.
	CodeFieldNotFound Code = "field_not_found"
	// CodeFieldRequired means a field the action's input requires has no
	// entry in "map".
	CodeFieldRequired Code = "field_required"
	// CodeSourceNotFound means an expression reads a field the event's
	// payload doesn't declare.
	CodeSourceNotFound Code = "source_not_found"
	// CodeTypeMismatch means an expression gives a value of a shape the
	// field doesn't accept, on some sample of the payload.
	CodeTypeMismatch Code = "type_mismatch"
	// CodeValueMissing means a required field's expression gives nothing
	// when the event leaves out what it may leave out.
	CodeValueMissing Code = "value_missing"
	// CodeMappingError means an expression fails, on a sample of the payload
	// or on an event at runtime.
	CodeMappingError Code = "mapping_error"
)

// MappingCodes returns the codes of a rule checked against its apps'
// manifests, in the order of README §9. Each call returns a new slice.
func MappingCodes() []Code {
	return []Code{
		CodeAppNotFound, CodeEventNotFound, CodeActionNotFound, CodeMappingSyntax, CodeFieldNotFound,
		CodeFieldRequired, CodeSourceNotFound, CodeTypeMismatch, CodeValueMissing, CodeMappingError,
	}
}

// Problem is one thing wrong with a document.
type Problem struct {
	Code Code
	// At is an RFC 6901 JSON Pointer into the checked document: the value
	// that breaks a rule, the member that is not allowed, or the object
	// missing a required member.
	At string
	// Message is for people. It is never compared.
	Message string
}

func (p Problem) String() string {
	return fmt.Sprintf("%s at %q: %s", p.Code, p.At, p.Message)
}

// InvalidError reports every problem found in a document. It always holds at
// least one problem.
type InvalidError struct {
	Problems []Problem
}

func (e *InvalidError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "invalid: %s", e.Problems[0])
	if n := len(e.Problems) - 1; n > 0 {
		fmt.Fprintf(&b, " (and %d more)", n)
	}
	return b.String()
}

// ErrNotJSON is returned when the input is not one JSON value.
var ErrNotJSON = errors.New("not valid JSON")

// ErrUnknownSchema is returned when a JSON Pointer names no action input,
// action output or event payload of the manifest.
var ErrUnknownSchema = errors.New("no such schema in the manifest")

// ErrSampleTooLarge is returned when a sample of a schema would read more
// schema objects than Samples allows (ADR-0010 §5).
var ErrSampleTooLarge = errors.New("the schema is too large to sample")

// ErrUnknownDefinition is returned when HubAPI is asked for a body that
// hub-api.schema.json does not define.
var ErrUnknownDefinition = errors.New("no such definition in hub-api.schema.json")

// invalid returns nil for no problems, and otherwise an *InvalidError with the
// problems sorted and without duplicates, so the output is stable.
func invalid(problems []Problem) error {
	if len(problems) == 0 {
		return nil
	}
	slices.SortFunc(problems, func(a, b Problem) int {
		return cmp.Or(
			strings.Compare(a.At, b.At),
			strings.Compare(string(a.Code), string(b.Code)),
			strings.Compare(a.Message, b.Message),
		)
	})
	return &InvalidError{Problems: slices.Compact(problems)}
}
