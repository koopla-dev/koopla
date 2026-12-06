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
)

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
