package validate

import (
	"errors"
	"fmt"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/santhosh-tekuri/jsonschema/v6/kind"
	"golang.org/x/text/language"
	"golang.org/x/text/message"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

var printer = message.NewPrinter(language.English)

// schemaProblems turns the validator's error tree into problems by the rules
// of ADR-0004 §1. err is the result of (*jsonschema.Schema).Validate. A failed
// pattern or length limit that plain has a message for gets it; plain may be
// nil. A name that breaks a length limit gets the plain message in any
// schema, since the validator's message for it doesn't say what is wrong. An
// empty value that breaks minLength gets no pattern problem, since it would
// only repeat that the value is empty.
func schemaProblems(err error, plain *plainMessages) []Problem {
	if err == nil {
		return nil
	}
	var verr *jsonschema.ValidationError
	if !errors.As(err, &verr) {
		return []Problem{{Code: CodeSchema, At: "", Message: err.Error()}}
	}
	c := collector{plain: plain, empty: make(map[string]bool)}
	findEmpty(verr, c.empty)
	c.collect(verr)
	return c.problems
}

// findEmpty adds the location of every empty value that breaks minLength. It
// skips names, whose locations the validator gets wrong (propertyNameAt).
func findEmpty(e *jsonschema.ValidationError, empty map[string]bool) {
	switch k := e.ErrorKind.(type) {
	case *kind.PropertyNames:
		return
	case *kind.MinLength:
		if k.Got == 0 {
			empty[jsonpointer.New(e.InstanceLocation...)] = true
		}
	}
	for _, c := range e.Causes {
		findEmpty(c, empty)
	}
}

type collector struct {
	plain *plainMessages
	// empty holds the location of every empty value that breaks minLength.
	empty    map[string]bool
	problems []Problem
}

func (c *collector) collect(e *jsonschema.ValidationError) {
	plain := c.plain
	at := jsonpointer.New(e.InstanceLocation...)
	add := func(at, msg string) {
		c.problems = append(c.problems, Problem{Code: CodeSchema, At: at, Message: msg})
	}

	switch k := e.ErrorKind.(type) {
	case *kind.Schema, *kind.Group, *kind.Reference, *kind.AllOf, *kind.AnyOf, *kind.OneOf, *kind.Not:
		// These only combine other keywords, so the keywords that failed
		// inside them are the problems. A not, or a oneOf that more than one
		// branch matched, has nothing failing inside: it is the problem.
		if len(e.Causes) == 0 {
			add(at, e.ErrorKind.LocalizedString(printer))
		}
		for _, cause := range e.Causes {
			c.collect(cause)
		}
	case *kind.AdditionalProperties:
		for _, name := range k.Properties {
			add(at+jsonpointer.New(name), fmt.Sprintf("%q is not allowed", name))
		}
	case *kind.PropertyNames:
		// A name that breaks propertyNames is one problem, at the member. When
		// the name breaks rules with plain messages, such as a length limit or
		// a pattern, those messages are the problem's.
		msg := plainName(e.Causes, plain)
		if msg == "" {
			msg = e.ErrorKind.LocalizedString(printer)
		}
		add(propertyNameAt(e.SchemaURL, k.Property), msg)
	case *kind.Pattern, *kind.MinLength, *kind.MaxLength:
		if _, ok := k.(*kind.Pattern); ok && c.empty[at] {
			return // the value is empty, which its minLength problem says
		}
		msg := plainMessage(k, plain)
		if msg == "" {
			msg = e.ErrorKind.LocalizedString(printer)
		}
		add(at, msg)
	default:
		// A keyword that failed. contains and minContains also hold the
		// failures of the keyword inside them on each item, which are
		// problems too.
		add(at, e.ErrorKind.LocalizedString(printer))
		for _, cause := range e.Causes {
			c.collect(cause)
		}
	}
}

// plainMessage is the plain message for a failed pattern or length limit, or
// "" when plain has none or is nil.
func plainMessage(k jsonschema.ErrorKind, plain *plainMessages) string {
	if plain == nil {
		return ""
	}
	switch k := k.(type) {
	case *kind.Pattern:
		return plain.patterns[k.Want]
	case *kind.MinLength:
		return plain.lengths.MinLength.say(k.Want)
	case *kind.MaxLength:
		return plain.lengths.MaxLength.say(k.Want)
	}
	return ""
}

// plainName joins the plain messages of the rules a name broke inside
// propertyNames, at any depth, such as through the $ref to $defs/actionName.
// They come in the order the TypeScript checker gives them, Ajv's: length
// limits, then the pattern. Length limits get their plain message even when
// plain is nil. It returns "" when no broken rule has one.
func plainName(causes []*jsonschema.ValidationError, plain *plainMessages) string {
	forNames := plain
	if forNames == nil {
		forNames = &plainMessages{lengths: manifestMessages().lengths}
	}
	var lengths, pattern []string
	var walk func([]*jsonschema.ValidationError)
	walk = func(causes []*jsonschema.ValidationError) {
		for _, c := range causes {
			msg := plainMessage(c.ErrorKind, forNames)
			switch c.ErrorKind.(type) {
			case *kind.MinLength, *kind.MaxLength:
				lengths = append(lengths, msg)
			case *kind.Pattern:
				if msg != "" {
					pattern = append(pattern, msg)
				}
			}
			walk(c.Causes)
		}
	}
	walk(causes)
	return strings.Join(append(lengths, pattern...), "; ")
}

// propertyNameAt works out where a propertyNames failure is.
//
// TODO(BORG-435): the validator reports the wrong instance location for
// propertyNames failures (santhosh-tekuri/jsonschema#276), so the location is
// taken from the keyword instead. Every name rule in the manifest schema sits
// on a top-level member, such as #/properties/actions/propertyNames for
// /actions/<name>. Anywhere else the problem goes to the document root.
// Use e.InstanceLocation once a release fixes the upstream bug.
func propertyNameAt(schemaURL, name string) string {
	base, fragment, _ := strings.Cut(schemaURL, "#")
	tokens, _ := jsonpointer.Tokens(fragment)
	if base != manifestSchemaID || len(tokens) != 3 || tokens[0] != "properties" || tokens[2] != "propertyNames" {
		return ""
	}
	return jsonpointer.New(tokens[1], name)
}
