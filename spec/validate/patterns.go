package validate

import (
	"encoding/json"
	"fmt"
	"sync"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// patternMessages holds plain messages for a schema's patterns, keyed by the
// pattern they replace. A pattern it doesn't hold keeps the validator's
// message.
type patternMessages map[string]string

// manifestPatterns is every pattern in manifest.schema.json with its message
// from manifest.patterns.json, the table the TypeScript checker reads too.
// Both files are fixed at build time, so a failure is a bug in spec/.
var manifestPatterns = sync.OnceValue(func() patternMessages {
	messages, err := newPatternMessages(spec.ManifestSchema, spec.ManifestPatterns)
	if err != nil {
		panic(fmt.Sprintf("validate: embedded manifest.patterns.json: %v", err))
	}
	return messages
})

// newPatternMessages builds the messages for one schema's patterns from a
// table keyed by the JSON Pointer of each subschema that holds a pattern. The
// pattern itself is read from the schema, so the table never copies a regular
// expression. It fails if a key names no subschema with a pattern.
func newPatternMessages(schema, table []byte) (patternMessages, error) {
	var doc any
	if err := json.Unmarshal(schema, &doc); err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}
	var entries map[string]string
	if err := json.Unmarshal(table, &entries); err != nil {
		return nil, fmt.Errorf("table: %w", err)
	}
	messages := make(patternMessages, len(entries))
	for at, message := range entries {
		sub, _ := jsonpointer.Resolve(doc, at)
		obj, _ := sub.(map[string]any)
		pattern, ok := obj["pattern"].(string)
		if !ok {
			return nil, fmt.Errorf("no pattern at %q", at)
		}
		messages[pattern] = message
	}
	return messages, nil
}
