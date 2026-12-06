package validate_test

import (
	"errors"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec/validate"
)

const okHub = `{"name": "hub.local", "version": "0.1.0", "health": {"status": "ok", "checks": [{"name": "store", "status": "ok"}]}}`

func TestHubAPIAcceptsEachBody(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct{ def, doc string }{
		{def: "Hub", doc: okHub},
		{def: "Hub", doc: `{"name": "h", "version": "dev", "health": {"status": "degraded", "checks": [
			{"name": "store", "status": "failing", "detail": "The database can't be read.", "since": "2026-12-06T14:27:46.120Z"}]}}`},
		{def: "StreamMessage", doc: `{"type": "hub", "hub": ` + okHub + `}`},
		{def: "StreamMessage", doc: `{"type": "invalidate", "topics": ["apps"]}`},
		{def: "AppList", doc: `{"apps": []}`},
		{def: "Problem", doc: `{"type": "https://koopla.dev/docs/errors/not-found", "title": "Not found", "status": 404, "detail": "No.", "code": "not_found"}`},
	} {
		if err := validate.HubAPI(tt.def, []byte(tt.doc)); err != nil {
			t.Errorf("HubAPI(%s, %s): %v", tt.def, tt.doc, err)
		}
	}
}

func TestHubAPIRejectsBodiesThatBreakTheSchema(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name, def, doc string
		want           []validate.Problem
	}{
		{
			name: "unknown member",
			def:  "Hub",
			doc:  `{"name": "h", "version": "dev", "uptime": 3, "health": {"status": "ok", "checks": []}}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/uptime", Message: `"uptime" is not allowed`}},
		},
		{
			name: "failing check without its detail",
			def:  "Hub",
			doc:  `{"name": "h", "version": "dev", "health": {"status": "degraded", "checks": [{"name": "store", "status": "failing"}]}}`,
			want: []validate.Problem{{Code: validate.CodeSchema, At: "/health/checks/0", Message: "missing properties 'detail', 'since'"}},
		},
		{
			name: "unknown topic",
			def:  "StreamMessage",
			doc:  `{"type": "invalidate", "topics": ["rulez"]}`,
		},
		{
			name: "unknown message type",
			def:  "StreamMessage",
			doc:  `{"type": "activity"}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got := problems(t, validate.HubAPI(tt.def, []byte(tt.doc)))
			if tt.want == nil {
				return // only that it fails: oneOf messages depend on the validator
			}
			if diff := cmp.Diff(tt.want, got); diff != "" {
				t.Errorf("problems (-want +got):\n%s", diff)
			}
		})
	}
}

func TestHubAPIErrors(t *testing.T) {
	t.Parallel()

	if err := validate.HubAPI("Hub", []byte(`{"name":`)); !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("not JSON: got %v, want ErrNotJSON", err)
	}
	for _, def := range []string{"Nope", "", "Hub/properties/name"} {
		if err := validate.HubAPI(def, []byte(okHub)); !errors.Is(err, validate.ErrUnknownDefinition) {
			t.Errorf("HubAPI(%q): got %v, want ErrUnknownDefinition", def, err)
		}
	}
}
