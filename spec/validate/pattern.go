package validate

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// Portable patterns (README §5, ADR-0003 §3). Every pattern and
// patternProperties name is parsed with the portable syntax, which
// src/pattern.ts parses with the same steps, so both checkers refuse the same
// patterns with the same message. Go then compiles the pattern's RE2
// equivalent: the parser copies every token, except the three whose meaning
// differs from ECMA-262 with the u flag: ".", "\s" and "\S".

const (
	// maxPatternLength is the most characters (code points) a pattern has.
	maxPatternLength = 1000
	// maxCount is the largest count, and the most that nested counts multiply to.
	maxCount = 1000
)

// generalCategories are the General_Category short names \p{…} takes. Cs is
// left out: Go reads a lone surrogate in JSON as U+FFFD and JavaScript keeps it.
var generalCategories = []string{
	"L", "LC", "Lu", "Ll", "Lt", "Lm", "Lo", "M", "Mn", "Mc", "Me", "N", "Nd", "Nl", "No",
	"P", "Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po", "S", "Sm", "Sc", "Sk", "So",
	"Z", "Zs", "Zl", "Zp", "C", "Cc", "Cf", "Co", "Cn",
}

// RE2 equivalents of the tokens whose meaning differs in Go.
const (
	// re2Dot is ".": any character except line feed, carriage return, U+2028
	// and U+2029. Go's "." matches all but line feed.
	re2Dot = `[^\n\r\x{2028}\x{2029}]`
	// re2Space is the inside of a set for "\s": ECMA-262's WhiteSpace and
	// LineTerminator. Go's "\s" is ASCII whitespace only.
	re2Space = `\t-\r\x20\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`
	// re2NotSpace is the inside of a set for "\S": every character re2Space
	// leaves out.
	re2NotSpace = `\x00-\x08\x0e-\x1f\x21-\x{9f}\x{a1}-\x{167f}\x{1681}-\x{1fff}\x{200b}-\x{2027}` +
		`\x{202a}-\x{202e}\x{2030}-\x{205e}\x{2060}-\x{2fff}\x{3001}-\x{fefe}\x{ff00}-\x{10ffff}`
)

// controlEscapes are the escapes \t, \n, \v, \f and \r, and the
// characters they stand for.
var controlEscapes = map[rune]rune{'t': '\t', 'n': '\n', 'v': '\v', 'f': '\f', 'r': '\r'}

// escapeNames say what the escapes the syntax refuses by name are.
var escapeNames = map[rune]string{
	'x': "is a hex escape",
	'u': "is a Unicode escape",
	'c': "is a control escape",
	'0': "is a null character escape",
	'A': "is a text anchor",
	'z': "is a text anchor",
	'Z': "is a text anchor",
}

// spaceClass returns the RE2 for \s, or \S when negated, standing alone or
// inside a set.
func spaceClass(negated, inSet bool) string {
	switch {
	case inSet && negated:
		return re2NotSpace
	case inSet:
		return re2Space
	case negated:
		return "[^" + re2Space + "]"
	default:
		return "[" + re2Space + "]"
	}
}

// notPortableError says why a pattern is not portable, such as
// `"(?!" at character 2 is a lookahead`.
type notPortableError struct{ reason string }

func (e *notPortableError) Error() string { return "must be a portable pattern: " + e.reason }

// compilePattern is the regexp engine of every jsonschema.Compiler in this
// package, and of the patternProperties lookup in shape.go. It refuses a
// pattern outside the portable syntax, and otherwise compiles its RE2
// equivalent.
func compilePattern(pattern string) (jsonschema.Regexp, error) {
	re2, err := translatePattern(pattern)
	if err != nil {
		return nil, err
	}
	re, err := regexp.Compile(re2)
	if err != nil {
		// Every portable pattern is within RE2's limits (ADR-0003 §3).
		return nil, fmt.Errorf("validate: compile %q as %q: %w", pattern, re2, err)
	}
	return portableRegexp{re, pattern}, nil
}

// portableRegexp matches with RE2 and reads as the pattern it was compiled
// from, which messages quote.
type portableRegexp struct {
	*regexp.Regexp
	source string
}

func (r portableRegexp) String() string { return r.source }

// newCompiler returns a compiler that reads patterns with compilePattern and
// reports a name that breaks propertyNames where it is (namesVocabulary).
func newCompiler() *jsonschema.Compiler {
	c := jsonschema.NewCompiler()
	c.UseRegexpEngine(compilePattern)
	c.RegisterVocabulary(namesVocabulary)
	c.AssertVocabs()
	return c
}

// translatePattern parses pattern with the portable syntax and returns its
// RE2 equivalent, or a *notPortableError for the first thing that breaks the
// syntax.
func translatePattern(pattern string) (string, error) {
	if utf8.RuneCountInString(pattern) > maxPatternLength {
		return "", &notPortableError{fmt.Sprintf("at most %d characters", maxPatternLength)}
	}
	p := &patternParser{src: []rune(pattern)}
	if _, err := p.disjunction(); err != nil {
		return "", err
	}
	if p.more() { // disjunction stops only at the end or at ")"
		return "", p.fail(p.pos, ")", "closes no group")
	}
	return p.out.String(), nil
}

type patternParser struct {
	src []rune
	pos int
	out strings.Builder
}

func (p *patternParser) more() bool { return p.pos < len(p.src) }

// at returns the character i places ahead, or -1 past the end.
func (p *patternParser) at(i int) rune {
	if p.pos+i < len(p.src) {
		return p.src[p.pos+i]
	}
	return -1
}

func (p *patternParser) fail(start int, token, says string) error {
	return &notPortableError{fmt.Sprintf(`"%s" at character %d %s`, token, start+1, says)}
}

// disjunction parses alternatives up to the end or a ")", and returns the
// largest product of nested counts in it.
func (p *patternParser) disjunction() (int, error) {
	most := 1
	for {
		product, err := p.alternative()
		if err != nil {
			return 0, err
		}
		most = max(most, product)
		if p.at(0) != '|' {
			return most, nil
		}
		p.out.WriteRune('|')
		p.pos++
	}
}

func (p *patternParser) alternative() (int, error) {
	most := 1
	for p.more() && p.at(0) != '|' && p.at(0) != ')' {
		start := p.pos
		switch c := p.at(0); {
		case c == '^' || c == '$':
			p.out.WriteRune(c)
			p.pos++
			if n := p.quantifierLength(); n > 0 {
				return 0, p.fail(p.pos, string(p.src[p.pos:p.pos+n]), "repeats an anchor")
			}
			continue
		case p.quantifierLength() > 0:
			return 0, p.fail(start, string(p.src[start:start+p.quantifierLength()]), "repeats nothing")
		case c == '{' || c == '}':
			return 0, p.fail(start, string(c), "is a brace outside a count")
		case c == ']':
			return 0, p.fail(start, "]", "is a bracket outside a set")
		}
		inner, err := p.atom()
		if err != nil {
			return 0, err
		}
		product, err := p.quantifier(inner)
		if err != nil {
			return 0, err
		}
		most = max(most, product)
	}
	return most, nil
}

// atom parses a character, an escape, ".", a set or a group, and returns
// the largest product of nested counts in it.
func (p *patternParser) atom() (int, error) {
	switch p.at(0) {
	case '.':
		p.out.WriteString(re2Dot)
		p.pos++
		return 1, nil
	case '\\':
		_, err := p.escape(false)
		return 1, err
	case '[':
		return 1, p.set()
	case '(':
		return p.group()
	default:
		p.out.WriteRune(p.at(0))
		p.pos++
		return 1, nil
	}
}

func (p *patternParser) group() (int, error) {
	start := p.pos
	if p.at(1) == '?' {
		next, after := p.at(2), p.at(3)
		switch {
		case next == ':':
		case next == '=' || next == '!':
			return 0, p.fail(start, string(p.src[start:start+3]), "is a lookahead")
		case next == '<' && (after == '=' || after == '!'):
			return 0, p.fail(start, string(p.src[start:start+4]), "is a lookbehind")
		case next == '<':
			return 0, p.fail(start, "(?<", "is a named group")
		case next == 'P' && after == '<':
			return 0, p.fail(start, "(?P<", "is a named group")
		case next == '-' || ('a' <= next && next <= 'z') || ('A' <= next && next <= 'Z'):
			return 0, p.fail(start, string(p.src[start:start+3]), "is a flag")
		default:
			return 0, p.fail(start, "(?", "is not a portable group")
		}
		p.out.WriteString("(?:")
		p.pos += 3
	} else {
		p.out.WriteRune('(')
		p.pos++
	}
	product, err := p.disjunction()
	if err != nil {
		return 0, err
	}
	if !p.more() {
		return 0, p.fail(start, "(", "is never closed")
	}
	p.out.WriteRune(')')
	p.pos++
	return product, nil
}

// quantifierLength returns the length of the repetition at the current
// position: "*", "+", "?", or a count such as "{2}", "{2,}" or "{2,3}". It
// returns 0 for anything else, such as a lone "{".
func (p *patternParser) quantifierLength() int {
	switch p.at(0) {
	case '*', '+', '?':
		return 1
	case '{':
		i := 1
		digits := func() int {
			n := 0
			for '0' <= p.at(i) && p.at(i) <= '9' {
				i++
				n++
			}
			return n
		}
		if digits() == 0 {
			return 0
		}
		if p.at(i) == ',' {
			i++
			digits()
		}
		if p.at(i) != '}' {
			return 0
		}
		return i + 1
	default:
		return 0
	}
}

// quantifier parses the repetition after an atom, if there is one, and
// returns the largest product of nested counts of the atom and it.
func (p *patternParser) quantifier(inner int) (int, error) {
	n := p.quantifierLength()
	if n == 0 {
		return inner, nil
	}
	start := p.pos
	token := string(p.src[start : start+n])
	factor := 1
	if p.at(0) == '{' {
		low, high, hasComma := strings.Cut(token[1:len(token)-1], ",")
		count := low
		if hasComma && high != "" {
			count = high
		}
		for _, digits := range []string{low, high} {
			if len(digits) > 1 && digits[0] == '0' {
				return 0, p.fail(start, token, "is a count with a leading zero")
			}
			if len(digits) > len("1000") || (len(digits) == len("1000") && digits > "1000") {
				return 0, p.fail(start, token, fmt.Sprintf("is a count over %d", maxCount))
			}
		}
		if hasComma && high != "" && atoi(low) > atoi(high) {
			return 0, p.fail(start, token, "is a count whose minimum is over its maximum")
		}
		factor = atoi(count)
	}
	if factor*inner > maxCount {
		return 0, p.fail(start, token, fmt.Sprintf("nests counts that multiply to more than %d", maxCount))
	}
	p.out.WriteString(token)
	p.pos += n
	if p.at(0) == '?' {
		p.out.WriteRune('?')
		p.pos++
	}
	if m := p.quantifierLength(); m > 0 {
		return 0, p.fail(p.pos, string(p.src[p.pos:p.pos+m]), "repeats a repetition")
	}
	return factor * inner, nil
}

// atoi reads at most four ASCII digits.
func atoi(digits string) int {
	n := 0
	for _, d := range digits {
		n = n*10 + int(d-'0')
	}
	return n
}

// setItem is one item of a set: a character, a class such as \d, or an
// unescaped "-".
type setItem int

const (
	setChar setItem = iota
	setClass
	setDash
)

func (p *patternParser) set() error {
	open := p.pos
	p.out.WriteRune('[')
	p.pos++
	if p.at(0) == '^' {
		p.out.WriteRune('^')
		p.pos++
	}
	if p.at(0) == ']' {
		return p.fail(open, string(p.src[open:p.pos+1]), "is an empty set")
	}
	first := true
	for {
		switch {
		case !p.more():
			return p.fail(open, "[", "is never closed")
		case p.at(0) == ']':
			p.out.WriteRune(']')
			p.pos++
			return nil
		case p.at(0) == '[' && p.at(1) == ':':
			return p.fail(p.pos, "[:", "is a POSIX class")
		case p.at(0) == '[':
			return p.fail(p.pos, "[", "is an unescaped [ inside a set")
		}
		start := p.pos
		kind, low, err := p.setAtom()
		if err != nil {
			return err
		}
		if kind == setDash && !first && p.more() && p.at(0) != ']' {
			return p.fail(start, "-", "is an unescaped - in the middle of a set")
		}
		if kind != setDash && p.at(0) == '-' && p.at(1) != ']' && p.at(1) != -1 {
			p.out.WriteRune('-')
			p.pos++
			endKind, high, err := p.setAtom()
			if err != nil {
				return err
			}
			text := string(p.src[start:p.pos])
			switch {
			case kind == setClass || endKind == setClass:
				return p.fail(start, text, "is a range with a class at one end")
			case endKind == setDash:
				return p.fail(start, text, "is a range with an unescaped - at one end")
			case low > high:
				return p.fail(start, text, "is a range out of order")
			}
		}
		first = false
	}
}

// setAtom parses one item of a set and returns its kind and, for a
// character, the character.
func (p *patternParser) setAtom() (setItem, rune, error) {
	switch c := p.at(0); c {
	case '\\':
		char, err := p.escape(true)
		if err != nil {
			return 0, 0, err
		}
		if char < 0 {
			return setClass, 0, nil
		}
		return setChar, char, nil
	case '-':
		p.out.WriteString(`\-`)
		p.pos++
		return setDash, 0, nil
	default:
		p.out.WriteRune(c)
		p.pos++
		return setChar, c, nil
	}
}

// escape parses an escape and returns the character it stands for, or -1
// for a class such as \d or \p{L}.
func (p *patternParser) escape(inSet bool) (rune, error) {
	start := p.pos
	c := p.at(1)
	token := string(p.src[start:min(start+2, len(p.src))])
	switch {
	case c == -1:
		return 0, p.fail(start, `\`, "is a backslash at the end of the pattern")
	case strings.ContainsRune(`\^$.|?*+()[]{}/`, c) || (inSet && c == '-'):
		p.out.WriteString(token)
		p.pos += 2
		return c, nil
	case controlEscapes[c] != 0:
		p.out.WriteString(token)
		p.pos += 2
		return controlEscapes[c], nil
	case strings.ContainsRune("dDwW", c):
		p.out.WriteString(token)
		p.pos += 2
		return -1, nil
	case c == 's' || c == 'S':
		p.out.WriteString(spaceClass(c == 'S', inSet))
		p.pos += 2
		return -1, nil
	case c == 'p' || c == 'P':
		return -1, p.property()
	case !inSet && (c == 'b' || c == 'B'):
		return 0, p.fail(start, token, "is a word boundary")
	case ('1' <= c && c <= '9') || c == 'k':
		return 0, p.fail(start, token, "is a backreference")
	case escapeNames[c] != "":
		return 0, p.fail(start, token, escapeNames[c])
	default:
		return 0, p.fail(start, token, "is not a portable escape")
	}
}

// property parses \p{X} or \P{X}, where X is a General_Category short name.
func (p *patternParser) property() error {
	start := p.pos
	if p.at(2) != '{' {
		return p.fail(start, string(p.src[start:min(start+3, len(p.src))]), "is a property without braces")
	}
	end := slices.Index(p.src[start+3:], '}')
	if end < 0 {
		return p.fail(start, string(p.src[start:start+3]), "is never closed")
	}
	token := string(p.src[start : start+3+end+1])
	switch name := string(p.src[start+3 : start+3+end]); {
	case name == "Cs":
		return p.fail(start, token, "is the surrogate category")
	case !slices.Contains(generalCategories, name):
		return p.fail(start, token, "is not a General_Category short name")
	}
	p.out.WriteString(token)
	p.pos += len([]rune(token))
	return nil
}
