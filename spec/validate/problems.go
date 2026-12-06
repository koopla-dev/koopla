package validate

import (
	"errors"
	"fmt"
	"strconv"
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
// pattern that patterns holds gets its plain message; patterns may be nil.
func schemaProblems(err error, patterns patternMessages) []Problem {
	if err == nil {
		return nil
	}
	var verr *jsonschema.ValidationError
	if !errors.As(err, &verr) {
		return []Problem{{Code: CodeSchema, At: "", Message: err.Error()}}
	}
	var problems []Problem
	collect(verr, patterns, &problems)
	return problems
}

func collect(e *jsonschema.ValidationError, patterns patternMessages, problems *[]Problem) {
	at := jsonpointer.New(e.InstanceLocation...)
	add := func(at, msg string) {
		*problems = append(*problems, Problem{Code: CodeSchema, At: at, Message: msg})
	}

	switch k := e.ErrorKind.(type) {
	case *kind.Schema, *kind.Group, *kind.Reference, *kind.AllOf, *kind.AnyOf, *kind.OneOf, *kind.Not:
		// These only combine other keywords, so the keywords that failed
		// inside them are the problems. A not, or a oneOf that more than one
		// branch matched, has nothing failing inside: it is the problem.
		if len(e.Causes) == 0 {
			add(at, e.ErrorKind.LocalizedString(printer))
		}
		for _, c := range e.Causes {
			collect(c, patterns, problems)
		}
	case *kind.AdditionalProperties:
		for _, name := range k.Properties {
			add(at+jsonpointer.New(name), fmt.Sprintf("%q is not allowed", name))
		}
	case *kind.PropertyNames:
		// A name that breaks propertyNames is one problem, at the member. When
		// the name breaks rules with plain messages, such as a length limit or
		// a pattern, those messages are the problem's.
		msg := plainName(e.Causes, patterns)
		if msg == "" {
			msg = e.ErrorKind.LocalizedString(printer)
		}
		add(propertyNameAt(e.SchemaURL, k.Property), msg)
	case *kind.Pattern:
		msg, ok := patterns[k.Want]
		if !ok {
			msg = e.ErrorKind.LocalizedString(printer)
		}
		add(at, msg)
	default:
		// A keyword that failed. contains and minContains also hold the
		// failures of the keyword inside them on each item, which are
		// problems too.
		add(at, e.ErrorKind.LocalizedString(printer))
		for _, c := range e.Causes {
			collect(c, patterns, problems)
		}
	}
}

// plainName joins the plain messages of the rules a name broke inside
// propertyNames, at any depth, such as through the $ref to $defs/actionName.
// They come in the order the TypeScript checker gives them, Ajv's: length
// limits, then the pattern. It returns "" when no broken rule has one.
func plainName(causes []*jsonschema.ValidationError, patterns patternMessages) string {
	var lengths, pattern []string
	var walk func([]*jsonschema.ValidationError)
	walk = func(causes []*jsonschema.ValidationError) {
		for _, c := range causes {
			switch k := c.ErrorKind.(type) {
			case *kind.MaxLength:
				lengths = append(lengths, "must be at most "+characters(k.Want))
			case *kind.MinLength:
				lengths = append(lengths, "must be at least "+characters(k.Want))
			case *kind.Pattern:
				if msg, ok := patterns[k.Want]; ok {
					pattern = append(pattern, msg)
				}
			}
			walk(c.Causes)
		}
	}
	walk(causes)
	return strings.Join(append(lengths, pattern...), "; ")
}

// characters says a name's length limit, which the validator read from the
// schema, so no number is copied here. nameLengthMessages in src/problems.ts
// words it the same; the golden test in patterns_test.go compares them.
func characters(n int) string {
	if n == 1 {
		return "1 character"
	}
	return strconv.Itoa(n) + " characters"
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
