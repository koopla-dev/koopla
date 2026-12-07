// Package mapping compiles, applies and checks a rule's map: for each input
// field of an action, a JSONata expression over an event's payload (README
// §9, ADR-0010 §4).
//
// It is the only package that imports a JSONata engine, gnata. Expressions
// are bounded: each one stops after 100 ms, at a sequence of 100,000 items
// or at a call depth of 100.
package mapping

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/recolabs/gnata"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The limits of one expression (ADR-0010 §4).
const (
	Timeout  = 100 * time.Millisecond
	Sequence = 100_000
)

// Mapping is a rule's compiled map. It is safe for concurrent use.
type Mapping struct {
	fields []field // sorted by name
}

type field struct {
	name string
	expr *gnata.Expression
	read Read
}

// Read is what one map entry's expression reads of the payload.
type Read struct {
	// Field is the map entry: the action's input field it sets.
	Field string
	// Paths are the payload paths the expression reads, as ReferencedPaths
	// lists them (ADR-0010 §5), sorted and unique: member names from the payload's root, where
	// a path ends at a value read as a whole. An empty path is the whole
	// payload.
	Paths [][]string
	// Complete reports whether Paths is all the expression may read. An
	// expression such as $keys($), $string($) or ** may read anything.
	Complete bool
}

// Compile compiles a rule's map. An expression that doesn't parse is a
// mapping_syntax problem at /map/<field>, in a *validate.InvalidError that
// lists every such expression.
func Compile(fields map[string]string) (*Mapping, error) {
	m := &Mapping{}
	var problems []validate.Problem
	for name, src := range fields {
		expr, err := gnata.Compile(src, gnata.WithTimeout(Timeout), gnata.WithSequence(Sequence))
		if err != nil {
			problems = append(problems, validate.Problem{
				Code: validate.CodeMappingSyntax, At: mapAt(name), Message: err.Error(),
			})
			continue
		}
		paths, complete := expr.ReferencedPaths()
		slices.SortFunc(paths, slices.Compare)
		paths = slices.CompactFunc(paths, slices.Equal)
		m.fields = append(m.fields, field{name: name, expr: expr, read: Read{Field: name, Paths: paths, Complete: complete}})
	}
	if len(problems) > 0 {
		return nil, invalid(problems)
	}
	slices.SortFunc(m.fields, func(a, b field) int { return strings.Compare(a.name, b.name) })
	return m, nil
}

// Fields returns the names of the mapped fields, sorted.
func (m *Mapping) Fields() []string {
	out := make([]string, len(m.fields))
	for i, f := range m.fields {
		out[i] = f.name
	}
	return out
}

// Reads returns what each map entry's expression reads of the payload,
// sorted by field. It is computed once, at Compile, and the caller owns the
// slices.
func (m *Mapping) Reads() []Read {
	out := make([]Read, len(m.fields))
	for i, f := range m.fields {
		paths := make([][]string, len(f.read.Paths))
		for j, p := range f.read.Paths {
			paths[j] = slices.Clone(p)
		}
		out[i] = Read{Field: f.read.Field, Paths: paths, Complete: f.read.Complete}
	}
	return out
}

// Apply evaluates each expression with payload, a JSON value, as its input.
// It returns the action's input: a JSON object with one member for each
// field whose expression gave a value, in the order of the field names. A
// field whose expression gives nothing is left out; JSON null is a value.
//
// An expression that fails is a mapping_error problem at /map/<field>, in a
// *validate.InvalidError that lists every failing field. A payload that
// isn't JSON is an error wrapping validate.ErrNotJSON.
//
// It is Evaluate, failing when any field failed.
func (m *Mapping) Apply(ctx context.Context, payload []byte) ([]byte, error) {
	r, err := m.Evaluate(ctx, payload)
	if err != nil {
		return nil, err
	}
	if len(r.Problems) > 0 {
		return nil, invalid(r.Problems)
	}
	return r.Input, nil
}

// Result is what Evaluate found: every field's value or error.
type Result struct {
	// Input holds each field that gave a value, in the order of the field
	// names, as a JSON object.
	Input []byte
	// Missing are the fields that gave nothing, sorted.
	Missing []string
	// Problems are a mapping_error at /map/<field> for each field that
	// failed, sorted by field.
	Problems []validate.Problem
}

// Evaluate runs every expression on payload, a JSON value, and keeps the
// fields that worked beside the ones that failed (ADR-0023 §4). A preview
// shows the partial result; Apply refuses it. A payload that isn't JSON is
// an error wrapping validate.ErrNotJSON.
func (m *Mapping) Evaluate(ctx context.Context, payload []byte) (Result, error) {
	if !json.Valid(payload) {
		return Result{}, fmt.Errorf("%w: the payload", validate.ErrNotJSON)
	}
	var (
		b strings.Builder
		r Result
	)
	b.WriteByte('{')
	for _, f := range m.fields {
		v, err := f.value(ctx, payload)
		switch {
		case err != nil:
			r.Problems = append(r.Problems, validate.Problem{
				Code: validate.CodeMappingError, At: mapAt(f.name), Message: err.Error(),
			})
		case v == nil:
			r.Missing = append(r.Missing, f.name)
		default:
			if b.Len() > 1 {
				b.WriteByte(',')
			}
			name, _ := json.Marshal(f.name) // a string always encodes
			b.Write(name)
			b.WriteByte(':')
			b.Write(v)
		}
	}
	b.WriteByte('}')
	r.Input = []byte(b.String())
	return r, nil
}

// value evaluates one expression. It returns nil when it gives nothing.
func (f field) value(ctx context.Context, payload []byte) ([]byte, error) {
	v, err := f.expr.EvalBytes(ctx, payload)
	if err != nil {
		return nil, err
	}
	if v == nil {
		return nil, nil
	}
	out, err := json.Marshal(v)
	if err != nil {
		// Such as a function, which JSON can't hold.
		return nil, fmt.Errorf("the value is not JSON: %w", err)
	}
	return out, nil
}

// Report is what a successful check found.
type Report struct {
	// Fields are the mapped fields, sorted.
	Fields []string
	// Unchecked are the fields whose type couldn't be checked, sorted: the
	// expression may read input it doesn't name, or reads a value whose
	// schema has no type, or the payload is too large to sample. The input
	// check at runtime still applies.
	Unchecked []string
}

// Check checks the map against the payload schema of an event in from and
// the input schema of an action in to (README §9). Problems point into the
// rule: /on, /call, /map or /map/<field>.
//
// It returns the report, or a *validate.InvalidError listing every problem.
// Whether the apps exist is the caller's to check: the hub knows which ones
// it has.
func (m *Mapping) Check(ctx context.Context, from *validate.CheckedManifest, event string,
	to *validate.CheckedManifest, action string,
) (Report, error) {
	payload, input := validate.EventPayload(event), validate.ActionInput(action)
	var problems []validate.Problem
	if _, ok := from.Lookup(payload, nil); !ok {
		problems = append(problems, validate.Problem{
			Code: validate.CodeEventNotFound, At: "/on", Message: fmt.Sprintf("the app declares no event %q", event),
		})
	}
	target, ok := to.Lookup(input, nil)
	if !ok {
		problems = append(problems, validate.Problem{
			Code: validate.CodeActionNotFound, At: "/call", Message: fmt.Sprintf("the app declares no action %q", action),
		})
	}
	if len(problems) > 0 {
		return Report{}, invalid(problems)
	}

	c := checker{m: m, from: from, to: to, payload: payload, input: input, action: action, skip: map[string]bool{}}
	c.targets(target)
	c.sources()
	if err := c.types(ctx); err != nil {
		return Report{}, err
	}
	if len(c.problems) > 0 {
		return Report{}, invalid(c.problems)
	}
	unchecked := []string{}
	for _, f := range m.fields {
		if c.unchecked[f.name] {
			unchecked = append(unchecked, f.name)
		}
	}
	return Report{Fields: m.Fields(), Unchecked: unchecked}, nil
}

// checker holds one Check.
type checker struct {
	m              *Mapping
	from, to       *validate.CheckedManifest
	payload, input string
	action         string

	problems []validate.Problem
	// skip holds the fields with a problem already, which step 5 skips.
	skip      map[string]bool
	unchecked map[string]bool
}

func (c *checker) problem(code validate.Code, field, msg string) {
	at := "/map"
	if field != "" {
		at = mapAt(field)
		c.skip[field] = true
	}
	c.problems = append(c.problems, validate.Problem{Code: code, At: at, Message: msg})
}

// targets is step 3: every mapped field is declared by the input, and every
// field the input requires is mapped.
func (c *checker) targets(input validate.Field) {
	for _, f := range c.m.fields {
		if _, ok := c.to.Lookup(c.input, []string{f.name}); !ok {
			c.problem(validate.CodeFieldNotFound, f.name,
				fmt.Sprintf("%s's input declares no field %q", c.action, f.name))
		}
	}
	for _, name := range input.Required {
		if !slices.ContainsFunc(c.m.fields, func(f field) bool { return f.name == name }) {
			c.problem(validate.CodeFieldRequired, "",
				fmt.Sprintf("%s requires the field %q, and the map has no entry for it", c.action, name))
		}
	}
}

// sources is step 4, and finds the fields step 6 leaves unchecked: every
// path an expression reads is declared by the payload.
func (c *checker) sources() {
	c.unchecked = map[string]bool{}
	for _, read := range c.m.Reads() {
		if !read.Complete {
			c.unchecked[read.Field] = true
		}
		for _, path := range read.Paths {
			got, ok := c.from.Lookup(c.payload, path)
			switch {
			case !ok:
				c.problem(validate.CodeSourceNotFound, read.Field,
					fmt.Sprintf("the event's payload declares no field %s", strings.Join(path, ".")))
			case !got.Typed:
				c.unchecked[read.Field] = true
			}
		}
	}
}

// sampleNames says, for people, what each sample is.
var sampleNames = map[string]string{
	validate.SampleOne:   "a payload with every field and one item in each array",
	validate.SampleTwo:   "a payload with every field and two items in each array",
	validate.SampleLeast: "a payload with only its required fields",
}

// types is step 5: on each sample of the payload, the input the map builds
// has the shape the action's input wants.
func (c *checker) types(ctx context.Context) error {
	samples, err := c.from.Samples(c.payload)
	switch {
	case errors.Is(err, validate.ErrSampleTooLarge):
		// No field's type can be known, and the runtime check still applies.
		for _, f := range c.m.fields {
			c.unchecked[f.name] = true
		}
		return nil
	case err != nil:
		return err
	}
	required, _ := c.to.Lookup(c.input, nil)
	checked := func(name string) bool { return !c.skip[name] && !c.unchecked[name] }

	for _, s := range samples {
		on := sampleNames[s.Name]
		r, err := c.m.Evaluate(ctx, s.Value)
		if err != nil {
			return err
		}
		if len(r.Problems) > 0 {
			for _, p := range r.Problems {
				if t, _ := jsonpointer.Tokens(p.At); len(t) == 2 && checked(t[1]) {
					c.problem(validate.CodeMappingError, t[1], fmt.Sprintf("on %s: %s", on, p.Message))
				}
			}
			continue
		}
		for _, name := range r.Missing {
			if slices.Contains(required.Required, name) && checked(name) {
				c.problem(validate.CodeValueMissing, name,
					fmt.Sprintf("%s requires %s, and the expression gives nothing on %s", c.action, name, on))
			}
		}
		err = c.to.CheckShape(c.input, r.Input)
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
		case err != nil:
			// The shape didn't compile: nothing about the input can be
			// known, and the runtime check still applies.
			for _, f := range c.m.fields {
				c.unchecked[f.name] = true
			}
			return nil
		default:
			continue
		}
		for _, p := range invalid.Problems {
			tokens, _ := jsonpointer.Tokens(p.At)
			if len(tokens) == 0 || !checked(tokens[0]) {
				continue // a missing or unknown field, reported above
			}
			c.problem(validate.CodeTypeMismatch, tokens[0],
				fmt.Sprintf("on %s, %s doesn't fit %s's input: %s at %q", on, tokens[0], c.action, p.Message, p.At))
		}
	}
	return nil
}

// mapAt is the JSON Pointer of a field's expression in a rule.
func mapAt(field string) string { return jsonpointer.New("map", field) }

// invalid wraps problems, sorted, in a *validate.InvalidError.
func invalid(problems []validate.Problem) error {
	slices.SortFunc(problems, func(a, b validate.Problem) int {
		if c := strings.Compare(a.At, b.At); c != 0 {
			return c
		}
		if c := strings.Compare(string(a.Code), string(b.Code)); c != 0 {
			return c
		}
		return strings.Compare(a.Message, b.Message)
	})
	return &validate.InvalidError{Problems: slices.CompactFunc(problems, func(a, b validate.Problem) bool {
		return a.Code == b.Code && a.At == b.At
	})}
}
