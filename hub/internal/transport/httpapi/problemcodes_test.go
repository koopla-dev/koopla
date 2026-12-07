package httpapi_test

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"unicode"

	"github.com/koopla-dev/koopla/spec"
)

// sentCode is one newProblem call: the code it sends, with its status.
type sentCode struct {
	code   string
	status int
	at     string
}

// TestProblemCodesAreInTheCatalogue reads every newProblem call in the
// package's code and checks it against spec/problem-codes.json: each code the
// hub can send is listed, with the status the hub sends it with, and every
// code the catalogue says the hub sends is still sent (ADR-0028 §6).
func TestProblemCodesAreInTheCatalogue(t *testing.T) {
	var catalogue struct {
		Codes map[string]struct {
			Status map[string]int `json:"status"`
		} `json:"codes"`
	}
	if err := json.Unmarshal(spec.ProblemCodes, &catalogue); err != nil {
		t.Fatalf("problem-codes.json: %v", err)
	}

	sent := sentCodes(t)
	if len(sent) == 0 {
		t.Fatal("found no newProblem call")
	}
	seen := map[string]bool{}
	for _, s := range sent {
		seen[s.code] = true
		entry, ok := catalogue.Codes[s.code]
		if !ok {
			t.Errorf("%s: the hub sends %q, which spec/problem-codes.json doesn't list", s.at, s.code)
			continue
		}
		if status, ok := entry.Status["hub"]; !ok {
			t.Errorf("%s: the hub sends %q, and spec/problem-codes.json lists it for apps only", s.at, s.code)
		} else if status != s.status {
			t.Errorf("%s: the hub sends %q with %d, and spec/problem-codes.json says %d", s.at, s.code, s.status, status)
		}
	}
	var stale []string
	for code, entry := range catalogue.Codes {
		if _, hub := entry.Status["hub"]; hub && !seen[code] {
			stale = append(stale, code)
		}
	}
	slices.Sort(stale)
	if len(stale) > 0 {
		t.Errorf("spec/problem-codes.json lists codes for the hub that it never sends: %s", strings.Join(stale, ", "))
	}
}

// sentCodes parses the package's non-test files and returns every
// newProblem call. A problem built any other way, or a call whose code isn't
// a string literal or whose status isn't a number or an http.Status constant,
// fails the test: the catalogue check could not see it.
func sentCodes(t *testing.T) []sentCode {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	statuses := httpStatuses()
	fset := token.NewFileSet()
	var sent []sentCode
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.FuncDecl:
				// newProblem itself builds the one problem literal.
				return n.Name.Name != "newProblem"
			case *ast.CompositeLit:
				if id, ok := n.Type.(*ast.Ident); ok && id.Name == "problem" && len(n.Elts) > 0 {
					t.Errorf("%s: a problem built without newProblem", fset.Position(n.Pos()))
				}
			case *ast.CallExpr:
				if id, ok := n.Fun.(*ast.Ident); ok && id.Name == "newProblem" {
					sent = append(sent, readCall(t, fset, n, statuses))
				}
			}
			return true
		})
	}
	return sent
}

func readCall(t *testing.T, fset *token.FileSet, call *ast.CallExpr, statuses map[string]int) sentCode {
	t.Helper()
	at := fset.Position(call.Pos()).String()
	if len(call.Args) < 2 {
		t.Fatalf("%s: newProblem takes a status and a code", at)
	}
	s := sentCode{at: at}
	switch arg := call.Args[0].(type) {
	case *ast.BasicLit:
		s.status, _ = strconv.Atoi(arg.Value)
	case *ast.SelectorExpr:
		if pkg, ok := arg.X.(*ast.Ident); ok && pkg.Name == "http" {
			s.status = statuses[arg.Sel.Name]
		}
	}
	if s.status == 0 {
		t.Errorf("%s: newProblem's status isn't a number or an http.Status constant", at)
	}
	lit, ok := call.Args[1].(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		t.Errorf("%s: newProblem's code isn't a string literal", at)
		return s
	}
	s.code, _ = strconv.Unquote(lit.Value)
	return s
}

// httpStatuses names net/http's status constants by their value: the
// constant is "Status" and its text without spaces or hyphens, as
// StatusUnprocessableEntity is "Unprocessable Entity". The few named another
// way, such as StatusTeapot, are missing, so a call that uses one fails.
func httpStatuses() map[string]int {
	out := map[string]int{}
	for code := 100; code < 600; code++ {
		text := http.StatusText(code)
		if text == "" {
			continue
		}
		name := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				return r
			}
			return -1
		}, text)
		out["Status"+name] = code
	}
	return out
}
