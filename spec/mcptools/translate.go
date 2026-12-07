package mcptools

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
	"github.com/koopla-dev/koopla/spec/validate"
)

// Code says why a tool is not an action. A Skip has one of mcptools' own
// codes or one of the checker's (ADR-0004 §1), from the problem the tool's
// schemas gave.
type Code string

const (
	// CodeNameInvalid means the tool's action name is empty, starts with a
	// digit or is longer than 64 characters.
	CodeNameInvalid Code = "name_invalid"
	// CodeNameCollision means another tool gives the same action name.
	CodeNameCollision Code = "name_collision"
	// CodeKeywordUnsupported means a schema uses items as an array,
	// additionalItems or dependencies, whose meaning differs between drafts.
	CodeKeywordUnsupported Code = "keyword_unsupported"
	// CodeSchemaNameInvalid means a schema the tool's definitions or
	// references move into schemas would have a name longer than 64
	// characters, or one another of its schemas or another tool has.
	CodeSchemaNameInvalid Code = "schema_name_invalid"

	// CodeSchema is the checker's: a schema breaks the manifest's JSON
	// Schema, such as with a remote $ref or $id (README §5).
	CodeSchema = Code(validate.CodeSchema)
	// CodeUnresolvedRef is the checker's: a $ref names nothing.
	CodeUnresolvedRef = Code(validate.CodeUnresolvedRef)
	// CodeInputNotObject is the checker's: the input's $ref names a schema
	// that isn't an object.
	CodeInputNotObject = Code(validate.CodeInputNotObject)
	// CodePatternNotPortable is the checker's: a patternProperties name is
	// not a portable pattern. A pattern that isn't is dropped instead.
	CodePatternNotPortable = Code(validate.CodePatternNotPortable)
)

// Codes returns every code a Skip may have, mcptools' own first. Each call
// returns a new slice.
func Codes() []Code {
	return []Code{
		CodeNameInvalid, CodeNameCollision, CodeKeywordUnsupported, CodeSchemaNameInvalid,
		CodeSchema, CodeUnresolvedRef, CodeInputNotObject, CodePatternNotPortable,
	}
}

// Skip is a tool that is not an action, and why.
type Skip struct {
	Tool string `json:"tool"`
	Code Code   `json:"code"`
	// Message is for people, on one line. It is never compared.
	Message string `json:"message"`
}

// Relaxed is a pattern dropped from a kept tool's schemas, because the
// checker refuses it (README §5). The manifest accepts more than the server
// there; the server still checks its own pattern.
type Relaxed struct {
	Tool string `json:"tool"`
	// At is the JSON Pointer of the dropped pattern in the manifest, such as
	// /actions/sign_up/input/properties/email/pattern.
	At string `json:"at"`
	// Message is the checker's, for people. It is never compared.
	Message string `json:"message"`
}

// Translation is what a tool list becomes.
type Translation struct {
	// Actions are the manifest's actions, by name.
	Actions map[string]json.RawMessage
	// Schemas go into the manifest's schemas, by name.
	Schemas map[string]json.RawMessage
	// Tools names the tool of each action, by action name.
	Tools map[string]string
	// Skipped lists the tools that are not actions, sorted by tool, then
	// code.
	Skipped []Skip
	// Relaxed lists the patterns dropped from kept tools, sorted by tool,
	// then at.
	Relaxed []Relaxed
}

// toolContent is the output of a tool without an outputSchema: the content
// of its result (README §7).
const toolContent = "ToolContent"

func toolContentSchema() map[string]any {
	return map[string]any{
		"type":     "object",
		"required": []any{"content"},
		"properties": map[string]any{
			"content": map[string]any{"type": "array", "items": map[string]any{"type": "object"}},
		},
	}
}

// translated is a tool on its way to an action.
type translated struct {
	tool   Tool
	action string
	// body is the manifest's action object.
	body map[string]any
	// schemas are what the tool adds to the manifest's schemas, by name.
	schemas map[string]any
	// toolContent is true when the action's output is ToolContent.
	toolContent bool
	relaxed     []Relaxed
}

// Translate turns a tool list into actions and schemas (README §7, ADR-0025
// §3). It is pure and deterministic: the same list, in any order, gives the
// same Translation. Every tool becomes an action or a Skip, and the actions
// and schemas, in a manifest, pass validate.Manifest.
func Translate(tools []Tool) Translation {
	var skipped []Skip
	skip := func(tr *translated, s *Skip) {
		skipped = append(skipped, Skip{Tool: tr.tool.Name, Code: s.Code, Message: s.Message})
	}

	byAction := map[string][]*translated{}
	for _, t := range tools {
		action, why := actionName(t.Name)
		if why != "" {
			skipped = append(skipped, Skip{Tool: t.Name, Code: CodeNameInvalid, Message: why})
			continue
		}
		byAction[action] = append(byAction[action], &translated{tool: t, action: action})
	}

	var kept []*translated
	for _, action := range slices.Sorted(maps.Keys(byAction)) {
		trs := byAction[action]
		if len(trs) > 1 {
			names := make([]string, len(trs))
			for i, tr := range trs {
				names[i] = fmt.Sprintf("%q", tr.tool.Name)
			}
			slices.Sort(names)
			msg := fmt.Sprintf("%s all become the action %s", strings.Join(names, ", "), action)
			for _, tr := range trs {
				skip(tr, &Skip{Code: CodeNameCollision, Message: msg})
			}
			continue
		}
		tr := trs[0]
		if s := tr.translate(); s != nil {
			skip(tr, s)
			continue
		}
		if s := tr.check(); s != nil {
			skip(tr, s)
			continue
		}
		kept = append(kept, tr)
	}

	kept, more := sharedSchemaNames(kept)
	skipped = append(skipped, more...)
	kept, more = checkAll(kept)
	skipped = append(skipped, more...)

	return assemble(kept, skipped)
}

// translate builds the tool's action and the schemas it adds (README §7):
// its description, its schemas normalised, and idempotent from its hints.
func (tr *translated) translate() *Skip {
	n := newNormaliser(tr.action)
	input := n.schema("input", tr.tool.InputSchema)
	var output any = map[string]any{"$ref": schemaRef(toolContent)}
	if tr.tool.OutputSchema == nil {
		tr.toolContent = true
	} else {
		output = n.schema("output", tr.tool.OutputSchema)
	}
	schemas, s := n.done()
	if s != nil {
		return s
	}

	tr.body = map[string]any{"input": input, "output": output}
	if d := cmp.Or(tr.tool.Description, tr.tool.Title); d != "" {
		tr.body["description"] = d
	}
	if tr.tool.ReadOnly || tr.tool.Idempotent {
		tr.body["idempotent"] = true
	}
	tr.schemas = schemas
	return nil
}

// check runs the checker on the tool's action, in a manifest of its own. It
// drops each pattern the checker finds not portable and lists it in
// relaxed, and refuses the tool for any other problem (ADR-0025 §3.2–3.3).
func (tr *translated) check() *Skip {
	for {
		doc := manifestDoc([]*translated{tr})
		problems := checkerProblems(doc)
		if len(problems) == 0 {
			return nil
		}
		var others []validate.Problem
		for _, p := range problems {
			if !isPattern(doc, p) {
				others = append(others, p)
			}
		}
		if len(others) > 0 {
			tr.relaxed = nil
			return skipFor(others)
		}
		for _, p := range problems {
			dropPattern(doc, p.At)
			tr.relaxed = append(tr.relaxed, Relaxed{Tool: tr.tool.Name, At: p.At, Message: p.Message})
		}
	}
}

// isPattern reports whether p is a pattern keyword the checker refuses: its
// location holds a string. A patternProperties name holds a schema.
func isPattern(doc map[string]any, p validate.Problem) bool {
	if p.Code != validate.CodePatternNotPortable {
		return false
	}
	v, _ := jsonpointer.Resolve(doc, p.At)
	_, ok := v.(string)
	return ok
}

// skipFor refuses a tool for the checker's problems, with the code and
// location of the deepest, the first of those as deep: a keyword the spec
// refuses is deeper than the anyOf branch that holds it.
func skipFor(problems []validate.Problem) *Skip {
	p := problems[0]
	for _, q := range problems[1:] {
		if strings.Count(q.At, "/") > strings.Count(p.At, "/") {
			p = q
		}
	}
	msg := fmt.Sprintf("%s: %s", p.At, p.Message)
	if n := len(problems) - 1; n > 0 {
		msg += fmt.Sprintf(" (and %d more)", n)
	}
	return &Skip{Code: Code(p.Code), Message: msg}
}

// sharedSchemaNames refuses every tool that adds a schema another tool adds
// too, whatever their order.
func sharedSchemaNames(trs []*translated) (kept []*translated, skipped []Skip) {
	owners := map[string][]string{}
	for _, tr := range trs {
		for name := range tr.schemas {
			owners[name] = append(owners[name], tr.tool.Name)
		}
	}
	for _, tr := range trs {
		var clash []string
		for _, name := range slices.Sorted(maps.Keys(tr.schemas)) {
			if len(owners[name]) > 1 {
				clash = append(clash, name)
			}
		}
		if len(clash) == 0 {
			kept = append(kept, tr)
			continue
		}
		others := slices.DeleteFunc(slices.Clone(owners[clash[0]]), func(t string) bool { return t == tr.tool.Name })
		slices.Sort(others)
		skipped = append(skipped, Skip{
			Tool: tr.tool.Name, Code: CodeSchemaNameInvalid,
			Message: fmt.Sprintf("the schema %s would also be the tool %q's", clash[0], others[0]),
		})
	}
	return kept, skipped
}

// checkAll runs the checker on every kept action in one manifest, and
// refuses each tool a problem is in until none is left (ADR-0025 §3.2).
func checkAll(trs []*translated) (kept []*translated, skipped []Skip) {
	for {
		problems := checkerProblems(manifestDoc(trs))
		if len(problems) == 0 {
			return trs, skipped
		}
		owner := map[string]*translated{}
		for _, tr := range trs {
			owner["actions/"+tr.action] = tr
			for name := range tr.schemas {
				owner["schemas/"+name] = tr
			}
		}
		failing := map[*translated][]validate.Problem{}
		for _, p := range problems {
			tokens, _ := jsonpointer.Tokens(p.At)
			var tr *translated
			if len(tokens) >= 2 {
				tr = owner[tokens[0]+"/"+tokens[1]]
			}
			if tr == nil {
				panic(fmt.Sprintf("mcptools: the checker refuses a part no tool made: %s", p))
			}
			failing[tr] = append(failing[tr], p)
		}
		trs = slices.DeleteFunc(trs, func(tr *translated) bool {
			problems, ok := failing[tr]
			if ok {
				s := skipFor(problems)
				skipped = append(skipped, Skip{Tool: tr.tool.Name, Code: s.Code, Message: s.Message})
			}
			return ok
		})
	}
}

// assemble writes the kept tools and the skips as a Translation.
func assemble(kept []*translated, skipped []Skip) Translation {
	out := Translation{
		Actions: map[string]json.RawMessage{},
		Schemas: map[string]json.RawMessage{},
		Tools:   map[string]string{},
		Skipped: skipped,
	}
	for _, tr := range kept {
		out.Actions[tr.action] = mustMarshal(tr.body)
		out.Tools[tr.action] = tr.tool.Name
		for name, s := range tr.schemas {
			out.Schemas[name] = mustMarshal(s)
		}
		if tr.toolContent {
			out.Schemas[toolContent] = mustMarshal(toolContentSchema())
		}
		out.Relaxed = append(out.Relaxed, tr.relaxed...)
	}
	slices.SortFunc(out.Skipped, func(a, b Skip) int {
		return cmp.Or(cmp.Compare(a.Tool, b.Tool), cmp.Compare(a.Code, b.Code), cmp.Compare(a.Message, b.Message))
	})
	slices.SortFunc(out.Relaxed, func(a, b Relaxed) int {
		return cmp.Or(cmp.Compare(a.Tool, b.Tool), cmp.Compare(a.At, b.At))
	})
	return out
}

// manifestDoc is a manifest of the tools' actions and schemas, with
// ToolContent when one uses it. It holds the tools' own maps, so a change to
// it changes them.
func manifestDoc(trs []*translated) map[string]any {
	actions := map[string]any{}
	schemas := map[string]any{}
	for _, tr := range trs {
		actions[tr.action] = tr.body
		maps.Copy(schemas, tr.schemas)
		if tr.toolContent {
			schemas[toolContent] = toolContentSchema()
		}
	}
	return manifestHead("mcp", "1.0.0", "", actions, schemas)
}

// checkerProblems runs validate.Manifest on doc.
func checkerProblems(doc map[string]any) []validate.Problem {
	_, err := validate.Manifest(mustMarshal(doc))
	if err == nil {
		return nil
	}
	var invalid *validate.InvalidError
	if !errors.As(err, &invalid) {
		panic(fmt.Sprintf("mcptools: the checker can't read a manifest this package wrote: %v", err))
	}
	return invalid.Problems
}

// mustMarshal writes v, a value decoded from JSON or built of maps, slices
// and strings, which always encodes.
func mustMarshal(v any) json.RawMessage {
	out, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Sprintf("mcptools: encode %#v: %v", v, err))
	}
	return out
}
