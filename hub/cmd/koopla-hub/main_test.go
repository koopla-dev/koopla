package main

import (
	"bytes"
	"testing"

	"github.com/google/go-cmp/cmp"
)

func TestRun(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		args       []string
		wantCode   int
		wantStdout string
		wantStderr bool
	}{
		{name: "version", args: []string{"--version"}, wantCode: 0, wantStdout: "koopla-hub dev\n"},
		{name: "help", args: []string{"--help"}, wantCode: 0, wantStderr: true},
		{name: "no flags", args: nil, wantCode: 2, wantStderr: true},
		{name: "unknown flag", args: []string{"--nope"}, wantCode: 2, wantStderr: true},
		{name: "extra argument", args: []string{"--version", "extra"}, wantCode: 2, wantStderr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var stdout, stderr bytes.Buffer
			code := run(tt.args, &stdout, &stderr)

			if code != tt.wantCode {
				t.Errorf("run(%q) = %d, want %d", tt.args, code, tt.wantCode)
			}
			if diff := cmp.Diff(tt.wantStdout, stdout.String()); diff != "" {
				t.Errorf("run(%q) stdout mismatch (-want +got):\n%s", tt.args, diff)
			}
			if gotStderr := stderr.Len() > 0; gotStderr != tt.wantStderr {
				t.Errorf("run(%q) wrote stderr = %t, want %t: %q", tt.args, gotStderr, tt.wantStderr, stderr.String())
			}
		})
	}
}
