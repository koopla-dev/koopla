package domain_test

import (
	"errors"
	"testing"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func TestVersionCompare(t *testing.T) {
	t.Parallel()

	// semver.org 2.0.0 §11: each version has lower precedence than the next.
	ascending := []string{
		"1.0.0-alpha",
		"1.0.0-alpha.1",
		"1.0.0-alpha.beta",
		"1.0.0-beta",
		"1.0.0-beta.2",
		"1.0.0-beta.11",
		"1.0.0-rc.1",
		"1.0.0",
		"1.9.0",
		"1.10.0",
		"1.11.0",
		"2.0.0",
		"2.1.0",
		"2.1.1",
		"18446744073709551616.0.0", // larger than uint64: compared as digits
	}
	for i, a := range ascending {
		for j, b := range ascending {
			va, vb := mustVersion(t, a), mustVersion(t, b)
			want := 0
			switch {
			case i < j:
				want = -1
			case i > j:
				want = 1
			}
			if got := va.Compare(vb); got != want {
				t.Errorf("%s.Compare(%s) = %d, want %d", a, b, got, want)
			}
		}
	}
}

func TestVersionBuildMetadata(t *testing.T) {
	t.Parallel()

	a, b := mustVersion(t, "1.2.0+a"), mustVersion(t, "1.2.0+b")
	if got := a.Compare(b); got != 0 {
		t.Errorf("1.2.0+a.Compare(1.2.0+b) = %d, want 0: build metadata has no precedence", got)
	}
	if a.String() == b.String() {
		t.Errorf("String() is %q for both; a version is identified by its exact text", a.String())
	}
}

func TestParseVersion(t *testing.T) {
	t.Parallel()

	for _, s := range []string{"0.1.0", "1.0.0-0.3.7", "1.0.0-x.7.z.92", "1.0.0+20130313144700", "1.0.0-beta+exp.sha.5114f85"} {
		v, err := domain.ParseVersion(s)
		if err != nil {
			t.Errorf("ParseVersion(%q) error: %v", s, err)
			continue
		}
		if v.String() != s {
			t.Errorf("ParseVersion(%q).String() = %q", s, v.String())
		}
	}
	for _, s := range []string{"", "1", "1.0", "01.0.0", "1.0.0-", "1.0.0-01", "1.0.0+", "1.0.0-a..b", "v1.0.0", "1.0.0 "} {
		if _, err := domain.ParseVersion(s); !errors.Is(err, domain.ErrInvalidVersion) {
			t.Errorf("ParseVersion(%q) error = %v, want ErrInvalidVersion", s, err)
		}
	}
}

func mustVersion(t *testing.T, s string) domain.Version {
	t.Helper()
	v, err := domain.ParseVersion(s)
	if err != nil {
		t.Fatalf("ParseVersion(%q): %v", s, err)
	}
	return v
}
