package validate

import (
	"net/url"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

// resolveRef returns the schema a manifest $ref such as "#/schemas/Invoice"
// names, or false if it names nothing or something that is not a schema.
func resolveRef(manifest any, ref string) (any, bool) {
	fragment, ok := strings.CutPrefix(ref, "#")
	if !ok {
		return nil, false
	}
	ptr, err := url.PathUnescape(fragment)
	if err != nil {
		return nil, false
	}
	target, ok := jsonpointer.Resolve(manifest, ptr)
	if !ok {
		return nil, false
	}
	switch target.(type) {
	case map[string]any, bool:
		return target, true
	default:
		return nil, false
	}
}
