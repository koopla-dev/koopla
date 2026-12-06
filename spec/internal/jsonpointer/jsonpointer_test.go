package jsonpointer_test

import (
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/spec/internal/jsonpointer"
)

func TestNewEscapesTokens(t *testing.T) {
	t.Parallel()

	got := jsonpointer.New("schemas", "a/b", "m~n", "")
	if want := "/schemas/a~1b/m~0n/"; got != want {
		t.Errorf("New = %q, want %q", got, want)
	}
	if got := jsonpointer.New(); got != "" {
		t.Errorf("New() = %q, want the root %q", got, "")
	}
}

func TestResolve(t *testing.T) {
	t.Parallel()

	doc := map[string]any{
		"a/b": []any{"zero", map[string]any{"m~n": true}},
		"":    "empty key",
	}
	tests := []struct {
		ptr  string
		want any
		ok   bool
	}{
		{ptr: "", want: doc, ok: true},
		{ptr: "/a~1b/0", want: "zero", ok: true},
		{ptr: "/a~1b/1/m~0n", want: true, ok: true},
		{ptr: "/", want: "empty key", ok: true},
		{ptr: "/a~1b/2"},
		{ptr: "/a~1b/01"},
		{ptr: "/a~1b/-1"},
		{ptr: "/missing"},
		{ptr: "/a~1b/0/deeper"},
		{ptr: "no-slash"},
	}
	for _, tt := range tests {
		got, ok := jsonpointer.Resolve(doc, tt.ptr)
		if ok != tt.ok {
			t.Errorf("Resolve(%q) ok = %v, want %v", tt.ptr, ok, tt.ok)
			continue
		}
		if diff := cmp.Diff(tt.want, got); ok && diff != "" {
			t.Errorf("Resolve(%q) (-want +got):\n%s", tt.ptr, diff)
		}
	}
}
