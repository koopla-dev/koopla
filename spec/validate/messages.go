package validate

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// plainMessages are the plain messages a schema's failures get instead of the
// validator's.
type plainMessages struct {
	// patterns holds the message for each pattern, keyed by the pattern it
	// replaces. A pattern it doesn't hold keeps the validator's message.
	patterns map[string]string
	lengths  lengthMessages
}

// lengthMessages say a length limit, which the validator read from the
// schema, so no number is copied.
type lengthMessages struct {
	MinLength plural `json:"minLength"`
	MaxLength plural `json:"maxLength"`
}

// plural is a message for a limit of 1 and one for any other limit. Each
// holds "{limit}" where the limit goes.
type plural struct {
	One   string `json:"one"`
	Other string `json:"other"`
}

func (p plural) say(limit int) string {
	message := p.Other
	if limit == 1 {
		message = p.One
	}
	return strings.ReplaceAll(message, "{limit}", strconv.Itoa(limit))
}

// manifestMessages is every pattern in manifest.schema.json with its message,
// and the message for every length limit, from manifest.messages.json: the
// table the TypeScript checker reads too. Both files are fixed at build time,
// so a failure is a bug in spec/.
var manifestMessages = sync.OnceValue(func() *plainMessages {
	messages, err := newPlainMessages(spec.ManifestSchema, spec.ManifestMessages)
	if err != nil {
		panic(fmt.Sprintf("validate: embedded manifest.messages.json: %v", err))
	}
	return messages
})

// newPlainMessages builds the plain messages for one schema from a table like
// manifest.messages.json. Its patterns are keyed by the JSON Pointer of each
// subschema that holds a pattern, which is read from the schema, so the table
// never copies a regular expression. It fails if a key names no subschema
// with a pattern, or a length message is missing.
func newPlainMessages(schema, table []byte) (*plainMessages, error) {
	var doc any
	if err := json.Unmarshal(schema, &doc); err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}
	var entries struct {
		Patterns map[string]string `json:"patterns"`
		Lengths  lengthMessages    `json:"lengths"`
	}
	dec := json.NewDecoder(bytes.NewReader(table))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&entries); err != nil {
		return nil, fmt.Errorf("table: %w", err)
	}
	messages := &plainMessages{patterns: make(map[string]string, len(entries.Patterns)), lengths: entries.Lengths}
	for at, message := range entries.Patterns {
		sub, _ := jsonpointer.Resolve(doc, at)
		obj, _ := sub.(map[string]any)
		pattern, ok := obj["pattern"].(string)
		if !ok {
			return nil, fmt.Errorf("no pattern at %q", at)
		}
		messages.patterns[pattern] = message
	}
	for keyword, p := range map[string]plural{"minLength": entries.Lengths.MinLength, "maxLength": entries.Lengths.MaxLength} {
		if !strings.Contains(p.One, "{limit}") || !strings.Contains(p.Other, "{limit}") {
			return nil, fmt.Errorf("lengths/%s: %w", keyword, errNoLimit)
		}
	}
	return messages, nil
}

var errNoLimit = errors.New(`want "one" and "other", each with "{limit}"`)
