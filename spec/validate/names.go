package validate

import (
	"errors"
	"maps"
	"slices"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/santhosh-tekuri/jsonschema/v6/kind"
	"golang.org/x/text/message"
)

// TODO(BORG-435): the validator reports a propertyNames failure at a location
// it overwrites later (santhosh-tekuri/jsonschema#276), so its own
// *kind.PropertyNames errors can point at another member, or at another
// object of the same depth. The names vocabulary checks every name again
// wherever a schema has propertyNames, and reports each name that breaks it as
// a *badName at the object, at a location the validator copies when it
// reports it. The checker reads *badName and skips *kind.PropertyNames. Drop
// this file once a release fixes #276.

// namesVocabularyURL names the vocabulary. Nothing fetches it.
const namesVocabularyURL = "https://koopla.dev/spec/validate/names"

// namesVocabulary is the vocabulary every compiler in this package has.
// Compilers assert it (jsonschema.Compiler.AssertVocabs): a 2020-12 schema
// would otherwise run it only if its meta-schema listed it.
var namesVocabulary = &jsonschema.Vocabulary{
	URL: namesVocabularyURL,
	Compile: func(ctx *jsonschema.CompilerContext, obj map[string]any) (jsonschema.SchemaExt, error) {
		if _, ok := obj["propertyNames"]; !ok {
			return nil, nil //nolint:nilnil // the vocabulary's contract: no keyword, no extension
		}
		return &names{schema: ctx.Enqueue([]string{"propertyNames"})}, nil
	},
}

// names checks the names of an object against its schema's propertyNames.
type names struct {
	schema *jsonschema.Schema
}

func (n *names) Validate(ctx *jsonschema.ValidatorContext, v any) {
	obj, ok := v.(map[string]any)
	if !ok {
		return
	}
	for _, name := range slices.Sorted(maps.Keys(obj)) {
		var verr *jsonschema.ValidationError
		if errors.As(n.schema.Validate(name), &verr) {
			ctx.AddErrors([]*jsonschema.ValidationError{verr}, &badName{property: name})
		}
	}
}

// badName is a name that breaks propertyNames. Its causes are the rules the
// name broke.
type badName struct {
	property string
}

func (*badName) KeywordPath() []string {
	return []string{"propertyNames"}
}

func (k *badName) LocalizedString(p *message.Printer) string {
	return (&kind.PropertyNames{Property: k.property}).LocalizedString(p)
}
