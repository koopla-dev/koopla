package conformance

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// layout is every folder of the fixture tree (ADR-0004 §3), with the
// folders inside it. A folder without any holds its cases itself.
var layout = map[string][]string{
	"manifests": {"valid", "invalid"},
	"calls":     {"valid", "invalid"},
	"payloads":  {"valid", "invalid"},
	"compat":    {"breaking", "safe"},
	// Event messages, rules, and rules checked against manifests (README §4,
	// §9, ADR-0010 §10).
	"events":   {"valid", "invalid"},
	"rules":    {"valid", "invalid"},
	"mappings": {"valid", "invalid"},
	// Signed calls (README §7, ADR-0009 §8).
	"signatures": {"valid", "invalid"},
	// Tool lists and what they become (README §7, ADR-0025 §3.6).
	"mcp": nil,
}

// dirs are the folders of a kind that hold cases.
func dirs(kind string) []string {
	if len(layout[kind]) == 0 {
		return []string{kind}
	}
	out := make([]string, len(layout[kind]))
	for i, sub := range layout[kind] {
		out[i] = path.Join(kind, sub)
	}
	return out
}

// listFixtures returns the *.json files of every folder in the layout, by
// folder, as paths under the fixture root. It reports every way the tree
// breaks the layout: a folder that is missing, unknown or empty, or a file
// that is not *.json.
func listFixtures(fsys fs.FS) (map[string][]string, error) {
	var errs []error
	files := map[string][]string{}

	root, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("read the fixture root: %w", err)
	}
	for _, e := range root {
		_, known := layout[e.Name()]
		isKind := e.IsDir() && known
		isReadme := !e.IsDir() && e.Name() == "README.md"
		if !isKind && !isReadme {
			errs = append(errs, fmt.Errorf("%s: not part of the fixture layout", e.Name()))
		}
	}

	for _, kind := range slices.Sorted(maps.Keys(layout)) {
		if subs := layout[kind]; len(subs) > 0 {
			entries, err := fs.ReadDir(fsys, kind)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", kind, err))
				continue
			}
			for _, e := range entries {
				if !e.IsDir() || !slices.Contains(subs, e.Name()) {
					errs = append(errs, fmt.Errorf("%s: not part of the fixture layout", path.Join(kind, e.Name())))
				}
			}
		}
		for _, dir := range dirs(kind) {
			entries, err := fs.ReadDir(fsys, dir)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", dir, err))
				continue
			}
			for _, e := range entries {
				name := path.Join(dir, e.Name())
				if e.IsDir() || path.Ext(name) != ".json" {
					errs = append(errs, fmt.Errorf("%s: only *.json files belong here", name))
					continue
				}
				files[dir] = append(files[dir], name)
			}
			if len(files[dir]) == 0 {
				errs = append(errs, fmt.Errorf("%s: has no fixtures", dir))
			}
		}
	}

	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	return files, nil
}

// fields decodes a case file into its members and checks that it has exactly
// the given ones.
func fields(raw []byte, want ...string) (map[string]json.RawMessage, error) {
	var members map[string]json.RawMessage
	if err := json.Unmarshal(raw, &members); err != nil {
		return nil, fmt.Errorf("a case file is a JSON object: %w", err)
	}
	for name := range members {
		if !slices.Contains(want, name) {
			return nil, fmt.Errorf("unknown field %q: a case has %s", name, strings.Join(want, ", "))
		}
	}
	for _, name := range want {
		if _, ok := members[name]; !ok {
			return nil, fmt.Errorf("missing field %q", name)
		}
	}
	var description string
	if err := json.Unmarshal(members["description"], &description); err != nil || description == "" {
		return nil, errors.New(`"description" must be a non-empty string`)
	}
	return members, nil
}

// expected is the error an invalid case expects.
type expected struct {
	Code validate.Code `json:"code"`
	At   string        `json:"at"`
}

// expectedError decodes a case's error member and checks that its code is
// one of codes and its pointer names something in the document.
func expectedError(raw, document json.RawMessage, codes ...validate.Code) (expected, error) {
	var members map[string]json.RawMessage
	if err := json.Unmarshal(raw, &members); err != nil {
		return expected{}, fmt.Errorf(`"error" must be an object: %w`, err)
	}
	if len(members) != 2 || members["code"] == nil || members["at"] == nil {
		return expected{}, errors.New(`"error" has exactly "code" and "at"`)
	}
	var want expected
	if err := json.Unmarshal(raw, &want); err != nil {
		return expected{}, fmt.Errorf(`"error": %w`, err)
	}
	if !slices.Contains(codes, want.Code) {
		return expected{}, fmt.Errorf("error code %q is not one of %v here", want.Code, codes)
	}
	doc, err := decode(document)
	if err != nil {
		return expected{}, err
	}
	if _, ok := jsonpointer.Resolve(doc, want.At); !ok {
		return expected{}, fmt.Errorf("error.at %q names nothing in the document", want.At)
	}
	return want, nil
}

// payloadSchema is the JSON Pointer of an action's input or output, or of an
// event's payload.
var payloadSchema = regexp.MustCompile(`^/(actions/[^/]+/(input|output)|events/[^/]+/payload)$`)

// semver returns the major and minor parts of a manifest's version.
func semver(manifest json.RawMessage) (major, minor int, err error) {
	var m struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(manifest, &m); err != nil {
		return 0, 0, fmt.Errorf("read version: %w", err)
	}
	parts := strings.SplitN(m.Version, ".", 3)
	if len(parts) != 3 {
		return 0, 0, fmt.Errorf("version %q is not MAJOR.MINOR.PATCH", m.Version)
	}
	if major, err = strconv.Atoi(parts[0]); err != nil {
		return 0, 0, fmt.Errorf("version %q: %w", m.Version, err)
	}
	if minor, err = strconv.Atoi(parts[1]); err != nil {
		return 0, 0, fmt.Errorf("version %q: %w", m.Version, err)
	}
	return major, minor, nil
}

func decode(raw json.RawMessage) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var doc any
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	return doc, nil
}
