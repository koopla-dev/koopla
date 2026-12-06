package conformance

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/spec/callsig"
)

// signatureCase is a case in signatures/valid or signatures/invalid: a signed
// request as an app receives it, and the app's clock.
type signatureCase struct {
	// SecretKey is the key the request was signed with. Only valid cases
	// have it.
	SecretKey  string            `json:"secretKey"`
	PublicKeys []string          `json:"publicKeys"`
	Endpoint   string            `json:"endpoint"`
	Now        int64             `json:"now"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body"`
}

// header returns a header of the case by name, in any case.
func (c signatureCase) header(name string) string {
	for k, v := range c.Headers {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

func (c signatureCase) httpHeader() http.Header {
	h := http.Header{}
	for k, v := range c.Headers {
		h.Add(k, v)
	}
	return h
}

func readSignatureCase(t *testing.T, raw []byte, members ...string) signatureCase {
	t.Helper()

	want := append([]string{"description", "publicKeys", "endpoint", "now", "headers", "body"}, members...)
	if _, err := fields(raw, want...); err != nil {
		t.Fatalf("fixture: %v", err)
	}
	var c signatureCase
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatalf("fixture: %v", err)
	}
	if len(c.PublicKeys) == 0 || c.Endpoint == "" || c.Now <= 0 {
		t.Fatal(`fixture: "publicKeys", "endpoint" and "now" must not be empty`)
	}
	return c
}

func (r runner) validSignature(t *testing.T, raw []byte) {
	t.Helper()

	c := readSignatureCase(t, raw, "secretKey")
	if r.s.Verify != nil {
		err := r.s.Verify(c.PublicKeys, c.Endpoint, c.httpHeader(), []byte(c.Body), time.Unix(c.Now, 0))
		if err != nil {
			t.Errorf("the subject refuses a valid fixture: %v", err)
		}
	}
	if r.s.Sign != nil {
		ts, err := strconv.ParseInt(c.header(callsig.HeaderTimestamp), 10, 64)
		if err != nil {
			t.Fatalf("fixture: %s: %v", callsig.HeaderTimestamp, err)
		}
		got, err := r.s.Sign(c.SecretKey, c.Endpoint, c.header(callsig.HeaderID), time.Unix(ts, 0), []byte(c.Body))
		if err != nil {
			t.Fatalf("Sign: %v", err)
		}
		if sent := strings.Fields(c.header(callsig.HeaderSignature)); !slices.Contains(sent, got) {
			t.Errorf("Sign = %q, which is not one of the fixture's signatures %q", got, sent)
		}
	}
}

func (r runner) invalidSignature(t *testing.T, raw []byte) {
	t.Helper()

	c := readSignatureCase(t, raw, "error")
	var e struct {
		Error map[string]callsig.Code `json:"error"`
	}
	if err := json.Unmarshal(raw, &e); err != nil || len(e.Error) != 1 {
		t.Fatalf(`fixture: "error" has exactly "code": %v`, err)
	}
	want, ok := e.Error["code"]
	if !ok || !slices.Contains(callsig.Codes(), want) {
		t.Fatalf(`fixture: "error.code" must be one of %v`, callsig.Codes())
	}

	err := r.s.Verify(c.PublicKeys, c.Endpoint, c.httpHeader(), []byte(c.Body), time.Unix(c.Now, 0))
	if err == nil {
		t.Fatalf("the subject accepts an invalid fixture; want %s", want)
	}
	var refused *callsig.VerifyError
	if !errors.As(err, &refused) {
		t.Fatalf("the subject refuses with %T, which is not a *callsig.VerifyError: %v", err, err)
	}
	if refused.Code != want {
		t.Errorf("the subject refuses with %s, want %s: %v", refused.Code, want, err)
	}
}

// CallSig is the subject backed by spec/callsig, for packages that sign or
// verify calls with it.
func CallSig() Subject {
	return Subject{
		Sign: func(secretKey, endpoint, id string, timestamp time.Time, body []byte) (string, error) {
			key, err := callsig.ParseSecretKey(secretKey)
			if err != nil {
				return "", err
			}
			h, err := callsig.Sign(key, endpoint, id, timestamp, body)
			if err != nil {
				return "", err
			}
			return h.Get(callsig.HeaderSignature), nil
		},
		Verify: func(publicKeys []string, endpoint string, headers http.Header, body []byte, now time.Time) error {
			keys := make([]callsig.PublicKey, 0, len(publicKeys))
			for _, text := range publicKeys {
				k, err := callsig.ParsePublicKey(text)
				if err != nil {
					return fmt.Errorf("fixture: %w", err)
				}
				keys = append(keys, k)
			}
			return callsig.Verify(keys, endpoint, headers, body, now)
		},
	}
}
