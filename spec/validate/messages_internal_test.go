package validate

import (
	"errors"
	"strings"
	"testing"

	"github.com/koopla-dev/koopla/spec"
)

// newPlainMessages refuses a table that disagrees with the schema, so the
// checker panics at its first use instead of showing a wrong message.
func TestNewPlainMessagesRefusesABadTable(t *testing.T) {
	t.Parallel()

	lengths := `"lengths": {"minLength": {"one": "at least {limit}", "other": "at least {limit}"}, "maxLength": {"one": "at most {limit}", "other": "at most {limit}"}}`
	for name, c := range map[string]struct {
		table string
		want  string
	}{
		"a key with no pattern":    {`{"patterns": {"/properties/koopla": "x"}, ` + lengths + `}`, `no pattern at "/properties/koopla"`},
		"a key naming nothing":     {`{"patterns": {"/properties/nope": "x"}, ` + lengths + `}`, `no pattern at "/properties/nope"`},
		"a length without limit":   {`{"patterns": {}, "lengths": {"minLength": {"one": "too short", "other": "at least {limit}"}, "maxLength": {"one": "at most {limit}", "other": "at most {limit}"}}}`, "lengths/minLength"},
		"a missing length":         {`{"patterns": {}, "lengths": {"maxLength": {"one": "at most {limit}", "other": "at most {limit}"}}}`, "lengths/minLength"},
		"a member it doesn't know": {`{"patterns": {}, ` + lengths + `, "formats": {}}`, "unknown field"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := newPlainMessages(spec.ManifestSchema, []byte(c.table))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("err = %v, want one containing %q", err, c.want)
			}
			if strings.HasPrefix(c.want, "lengths/") && !errors.Is(err, errNoLimit) {
				t.Errorf("err = %v, want errNoLimit", err)
			}
		})
	}
}

func TestPluralSaysTheLimit(t *testing.T) {
	t.Parallel()

	p := plural{One: "at most {limit} character", Other: "at most {limit} characters"}
	for limit, want := range map[int]string{0: "at most 0 characters", 1: "at most 1 character", 64: "at most 64 characters"} {
		if got := p.say(limit); got != want {
			t.Errorf("say(%d) = %q, want %q", limit, got, want)
		}
	}
}
