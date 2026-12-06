package domain_test

import (
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"regexp"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestActionTimeout(t *testing.T) {
	t.Parallel()

	tests := []struct {
		manifest, action string
		want             time.Duration
	}{
		{"manifests/valid/invoicer.json", "create_invoice", 10 * time.Second}, // absent
		{"manifests/valid/invoicer.json", "void_invoice", 5 * time.Second},
		{"manifests/valid/boundaries.json", "fast", time.Millisecond},
		{"manifests/valid/boundaries.json", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", 300 * time.Second},
	}
	for _, tt := range tests {
		m, err := domain.ParseManifest(fixture(t, tt.manifest))
		if err != nil {
			t.Fatalf("ParseManifest(%s): %v", tt.manifest, err)
		}
		got, ok := m.Action(tt.action)
		if !ok {
			t.Errorf("%s has no action %s", tt.manifest, tt.action)
			continue
		}
		if got.Timeout != tt.want {
			t.Errorf("%s %s: Timeout = %s, want %s", tt.manifest, tt.action, got.Timeout, tt.want)
		}
	}
}

func TestNewContractOnEveryValidManifest(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "manifests/valid/*.json")
	if err != nil || len(names) == 0 {
		t.Fatalf("no manifest fixtures: %v", err)
	}
	for _, name := range names {
		m, err := domain.ParseManifest(fixture(t, name))
		if err != nil {
			t.Fatalf("ParseManifest(%s): %v", name, err)
		}
		c, err := domain.NewContract(m)
		if err != nil {
			t.Errorf("NewContract(%s): %v", name, err)
			continue
		}
		if c.Manifest().Digest != m.Digest {
			t.Errorf("NewContract(%s).Manifest() is another version", name)
		}
		for _, a := range m.Actions {
			if got, ok := c.Action(a.Name); !ok || got != a {
				t.Errorf("%s: Contract.Action(%s) = %+v, %t, want %+v", name, a.Name, got, ok, a)
			}
		}
	}
}

// actionSchema matches the payload cases that check an action's input or
// output. Event payloads wait for BORG-396.
var actionSchema = regexp.MustCompile(`^/actions/([a-z][a-z0-9_]*)/(input|output)$`)

// TestContractChecksPayloadFixtures runs CheckInput and CheckOutput on the
// action cases in spec/fixtures/payloads. The conformance suite runs them
// too; this test also pins that the problems point into the value.
func TestContractChecksPayloadFixtures(t *testing.T) {
	t.Parallel()

	for _, folder := range []string{"payloads/valid", "payloads/invalid"} {
		names, err := fs.Glob(spec.Fixtures, folder+"/*.json")
		if err != nil || len(names) == 0 {
			t.Fatalf("no fixtures in %s: %v", folder, err)
		}
		for _, name := range names {
			var c struct {
				Manifest string          `json:"manifest"`
				Schema   string          `json:"schema"`
				Value    json.RawMessage `json:"value"`
				Error    *struct {
					Code validate.Code `json:"code"`
					At   string        `json:"at"`
				} `json:"error"`
			}
			if err := json.Unmarshal(fixture(t, name), &c); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			match := actionSchema.FindStringSubmatch(c.Schema)
			if match == nil {
				continue
			}
			t.Run(path.Base(name), func(t *testing.T) {
				t.Parallel()
				contract := contract(t, c.Manifest)
				check := contract.CheckInput
				if match[2] == "output" {
					check = contract.CheckOutput
				}
				err := check(match[1], c.Value)
				if c.Error == nil {
					if err != nil {
						t.Errorf("a valid value is refused: %v", err)
					}
					return
				}
				var invalid *domain.InvalidPayloadError
				if !errors.As(err, &invalid) {
					t.Fatalf("error = %v, want *domain.InvalidPayloadError", err)
				}
				found := false
				for _, p := range invalid.Problems {
					found = found || (p.Code == c.Error.Code && p.At == c.Error.At)
				}
				if !found {
					t.Errorf("no problem is %s at %q: %v", c.Error.Code, c.Error.At, invalid.Problems)
				}
				var checker *validate.InvalidError
				if !errors.As(err, &checker) {
					t.Error("the error does not unwrap to *validate.InvalidError")
				}
			})
		}
	}
}

func TestContractCheckErrors(t *testing.T) {
	t.Parallel()
	c := contract(t, "manifests/valid/invoicer.json")

	err := c.CheckInput("create_invoice", []byte(`{"billTo":`))
	if !errors.Is(err, domain.ErrPayloadNotJSON) || !errors.Is(err, validate.ErrNotJSON) {
		t.Errorf("CheckInput of broken JSON: error = %v, want ErrPayloadNotJSON wrapping validate.ErrNotJSON", err)
	}
	if err := c.CheckOutput("refund", []byte(`{}`)); !errors.Is(err, domain.ErrActionNotFound) {
		t.Errorf("CheckOutput of an unknown action: error = %v, want ErrActionNotFound", err)
	}
	// An action's input must be an object; its params are checked as sent.
	err = c.CheckInput("void_invoice", []byte(`[]`))
	var invalid *domain.InvalidPayloadError
	if !errors.As(err, &invalid) || invalid.Problems[0].At != "" {
		t.Errorf("CheckInput of an array: error = %v, want a problem at the root", err)
	}
	// "null" is a result, checked like any other.
	if err := c.CheckOutput("void_invoice", []byte(`null`)); !errors.As(err, &invalid) {
		t.Errorf("CheckOutput of null against an object schema: error = %v, want *InvalidPayloadError", err)
	}
}

func TestNewContractRefusesADocumentThatNeverPassed(t *testing.T) {
	t.Parallel()

	m, err := domain.ParseManifest(fixture(t, "manifests/valid/minimal.json"))
	if err != nil {
		t.Fatal(err)
	}
	m.Document = []byte(`{"koopla":"0.1"}`)
	if _, err := domain.NewContract(m); err == nil {
		t.Error("NewContract of an invalid document succeeded")
	}
}

func contract(t *testing.T, name string) *domain.Contract {
	t.Helper()
	m, err := domain.ParseManifest(fixture(t, name))
	if err != nil {
		t.Fatalf("ParseManifest(%s): %v", name, err)
	}
	c, err := domain.NewContract(m)
	if err != nil {
		t.Fatalf("NewContract(%s): %v", name, err)
	}
	return c
}
