// The shared fixtures in spec/fixtures/signatures run through
// spec/conformance (TestCallSig). These tests cover what a fixture can't:
// keys, signing errors, and timestamps the spec refuses although some
// Standard Webhooks libraries read them.
package callsig_test

import (
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/spec/callsig"
)

var (
	seed = [callsig.SeedSize]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32}
	// The texts of the key in spec/fixtures/signatures/valid/request.json.
	//nolint:gosec // G101: a published test key, made up for the fixtures
	secretText = "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
	publicText = "whpk_ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ="
	now        = time.Unix(1796570415, 0)
	body       = []byte(`{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice","params":{},"meta":{"attempt":1}}`)
)

func TestKeyText(t *testing.T) {
	t.Parallel()

	key := callsig.NewSecretKey(seed)
	if got := key.String(); got != secretText {
		t.Errorf("String = %q, want %q", got, secretText)
	}
	if got := key.PublicKey().String(); got != publicText {
		t.Errorf("PublicKey().String = %q, want %q", got, publicText)
	}
	parsed, err := callsig.ParseSecretKey(secretText)
	if err != nil {
		t.Fatalf("ParseSecretKey: %v", err)
	}
	if parsed.String() != secretText {
		t.Errorf("ParseSecretKey(%q).String = %q", secretText, parsed.String())
	}
	pub, err := callsig.ParsePublicKey(publicText)
	if err != nil {
		t.Fatalf("ParsePublicKey: %v", err)
	}
	if pub.String() != publicText {
		t.Errorf("ParsePublicKey(%q).String = %q", publicText, pub.String())
	}
	if (callsig.SecretKey{}).String() != "" || (callsig.PublicKey{}).String() != "" {
		t.Error("a zero key's String is not empty")
	}
}

func TestParseKeyRefuses(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct{ name, text string }{
		{"empty", ""},
		{"the other prefix", "whpk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="},
		{"no prefix", "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="},
		{"not base64", "whsk_not base64!"},
		{"unpadded", "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA"},
		{"a line break", "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQV\nFhcYGRobHB0eHyA="},
		{"31 bytes", "whsk_AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if _, err := callsig.ParseSecretKey(tc.text); !errors.Is(err, callsig.ErrInvalidKey) {
				t.Errorf("ParseSecretKey(%q) = %v, want ErrInvalidKey", tc.text, err)
			}
		})
	}
	if _, err := callsig.ParsePublicKey(secretText); !errors.Is(err, callsig.ErrInvalidKey) {
		t.Errorf("ParsePublicKey(a secret key) = %v, want ErrInvalidKey", err)
	}
}

func TestSignRefuses(t *testing.T) {
	t.Parallel()

	key := callsig.NewSecretKey(seed)
	for _, tc := range []struct {
		name         string
		key          callsig.SecretKey
		endpoint, id string
		want         error
	}{
		{"the zero key", callsig.SecretKey{}, "invoicer", "call_1", callsig.ErrInvalidKey},
		{"no endpoint", key, "", "call_1", callsig.ErrInvalidMessage},
		{"a dot in the endpoint", key, "acme.invoicer", "call_1", callsig.ErrInvalidMessage},
		{"no id", key, "invoicer", "", callsig.ErrInvalidMessage},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if _, err := callsig.Sign(tc.key, tc.endpoint, tc.id, now, body); !errors.Is(err, tc.want) {
				t.Errorf("Sign = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestSignThenVerify(t *testing.T) {
	t.Parallel()

	key := callsig.NewSecretKey(seed)
	// Sign drops the milliseconds: the timestamp is whole seconds.
	h, err := callsig.Sign(key, "invoicer", "call_8f2k1", now.Add(999*time.Millisecond), body)
	if err != nil {
		t.Fatalf("Sign: %v", err)
	}
	if got, want := h.Get(callsig.HeaderTimestamp), strconv.FormatInt(now.Unix(), 10); got != want {
		t.Errorf("%s = %q, want %q", callsig.HeaderTimestamp, got, want)
	}
	if got := h.Get(callsig.HeaderID); got != "call_8f2k1" {
		t.Errorf("%s = %q, want call_8f2k1", callsig.HeaderID, got)
	}
	keys := []callsig.PublicKey{key.PublicKey()}
	if err := callsig.Verify(keys, "invoicer", h, body, now); err != nil {
		t.Errorf("Verify = %v, want nil", err)
	}

	other := callsig.NewSecretKey([callsig.SeedSize]byte{9})
	cases := map[string]error{
		"another endpoint": callsig.Verify(keys, "shop", h, body, now),
		"another body":     callsig.Verify(keys, "invoicer", h, append([]byte(" "), body...), now),
		"no keys":          callsig.Verify(nil, "invoicer", h, body, now),
		"another key":      callsig.Verify([]callsig.PublicKey{other.PublicKey()}, "invoicer", h, body, now),
		"the zero key":     callsig.Verify([]callsig.PublicKey{{}}, "invoicer", h, body, now),
	}
	for name, err := range cases {
		if code := codeOf(err); code != callsig.CodeNoMatchingSignature {
			t.Errorf("%s: Verify = %v, want %s", name, err, callsig.CodeNoMatchingSignature)
		}
	}
	if err := callsig.Verify(keys, "acme.invoicer", h, body, now); !errors.Is(err, callsig.ErrInvalidMessage) {
		t.Errorf("Verify with a dot in the endpoint = %v, want ErrInvalidMessage", err)
	}
}

// The spec reads a timestamp as decimal digits only. Some libraries parse
// these leniently, so they are tests here rather than shared fixtures.
func TestVerifyRefusesTimestamps(t *testing.T) {
	t.Parallel()

	key := callsig.NewSecretKey(seed)
	keys := []callsig.PublicKey{key.PublicKey()}
	for _, ts := range []string{"01796570415", "+1796570415", "-1", "1796570415.0", " 1796570415", "1796570415s", "99999999999999999999"} {
		t.Run(ts, func(t *testing.T) {
			t.Parallel()
			h, err := callsig.Sign(key, "invoicer", "call_8f2k1", now, body)
			if err != nil {
				t.Fatal(err)
			}
			h.Set(callsig.HeaderTimestamp, ts)
			if code := codeOf(callsig.Verify(keys, "invoicer", h, body, now)); code != callsig.CodeInvalidTimestamp {
				t.Errorf("Verify = %q, want %s", code, callsig.CodeInvalidTimestamp)
			}
		})
	}
}

func codeOf(err error) callsig.Code {
	var v *callsig.VerifyError
	if errors.As(err, &v) {
		return v.Code
	}
	return ""
}
