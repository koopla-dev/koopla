// Package callsig signs the hub's calls to apps and verifies them, as spec
// README §7 describes (ADR-0009 §8).
//
// Calls are signed with Standard Webhooks 1.0.0 asymmetric "v2a"
// signatures: Ed25519 over the SHA-256 of
// "<endpoint id>.<webhook-id>.<webhook-timestamp>.<body>". The endpoint id
// is the app id, and webhook-id is the call id. Any Standard Webhooks
// library verifies them.
package callsig

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The headers of a signed call.
const (
	// HeaderID is the call's id, the same on every attempt.
	HeaderID = "webhook-id"
	// HeaderTimestamp is when the attempt was signed, in whole seconds since
	// the Unix epoch.
	HeaderTimestamp = "webhook-timestamp"
	// HeaderSignature is one or more signatures, separated by spaces.
	HeaderSignature = "webhook-signature"
)

// Tolerance is how far a call's timestamp may be from the app's clock, in
// either direction.
const Tolerance = 5 * time.Minute

// SeedSize is the size of the random seed a SecretKey is made from.
const SeedSize = ed25519.SeedSize

const (
	secretPrefix    = "whsk_"
	publicPrefix    = "whpk_"
	signaturePrefix = "v2a,"
)

// ErrInvalidKey is returned for a key whose text is not a Standard Webhooks
// Ed25519 key.
var ErrInvalidKey = errors.New("callsig: invalid key")

// ErrInvalidMessage is returned for an endpoint id or call id that can't be
// signed: an empty one, or an endpoint id with a ".".
var ErrInvalidMessage = errors.New("callsig: invalid message")

// SecretKey signs calls. The zero value is not a key.
type SecretKey struct {
	private ed25519.PrivateKey
}

// NewSecretKey makes a key from a random seed.
func NewSecretKey(seed [SeedSize]byte) SecretKey {
	return SecretKey{private: ed25519.NewKeyFromSeed(seed[:])}
}

// ParseSecretKey reads a key written by SecretKey.String: "whsk_" and the
// base64 of its seed. It fails with ErrInvalidKey.
func ParseSecretKey(text string) (SecretKey, error) {
	seed, err := decodeKey(text, secretPrefix, SeedSize)
	if err != nil {
		return SecretKey{}, err
	}
	return SecretKey{private: ed25519.NewKeyFromSeed(seed)}, nil
}

// String returns the key as "whsk_" and the base64 of its seed. It is the
// secret itself.
func (k SecretKey) String() string {
	if k.private == nil {
		return ""
	}
	return secretPrefix + base64.StdEncoding.EncodeToString(k.private.Seed())
}

// PublicKey returns the key apps verify the calls with.
func (k SecretKey) PublicKey() PublicKey {
	if k.private == nil {
		return PublicKey{}
	}
	pub, _ := k.private.Public().(ed25519.PublicKey)
	return PublicKey{public: pub}
}

// PublicKey verifies calls. The zero value is not a key.
type PublicKey struct {
	public ed25519.PublicKey
}

// ParsePublicKey reads a key written by PublicKey.String. It fails with
// ErrInvalidKey.
func ParsePublicKey(text string) (PublicKey, error) {
	raw, err := decodeKey(text, publicPrefix, ed25519.PublicKeySize)
	if err != nil {
		return PublicKey{}, err
	}
	return PublicKey{public: raw}, nil
}

// String returns the key as "whpk_" and the base64 of its 32 bytes.
func (k PublicKey) String() string {
	if k.public == nil {
		return ""
	}
	return publicPrefix + base64.StdEncoding.EncodeToString(k.public)
}

func decodeKey(text, prefix string, size int) ([]byte, error) {
	encoded, ok := strings.CutPrefix(text, prefix)
	if !ok {
		return nil, fmt.Errorf("%w: it doesn't start with %q", ErrInvalidKey, prefix)
	}
	raw, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || base64.StdEncoding.EncodeToString(raw) != encoded {
		return nil, fmt.Errorf("%w: it isn't %q and base64", ErrInvalidKey, prefix)
	}
	if len(raw) != size {
		return nil, fmt.Errorf("%w: it is %d bytes, want %d", ErrInvalidKey, len(raw), size)
	}
	return raw, nil
}

// Sign signs one attempt of a call to an app and returns its three headers.
// endpoint is the app id and id the call id. The timestamp is truncated to
// whole seconds. It fails with ErrInvalidMessage.
func Sign(key SecretKey, endpoint, id string, timestamp time.Time, body []byte) (http.Header, error) {
	if key.private == nil {
		return nil, fmt.Errorf("%w: the zero SecretKey", ErrInvalidKey)
	}
	if err := checkMessage(endpoint, id); err != nil {
		return nil, err
	}
	ts := timestamp.Unix()
	sig := ed25519.Sign(key.private, digest(endpoint, id, ts, body))

	h := http.Header{}
	h.Set(HeaderID, id)
	h.Set(HeaderTimestamp, strconv.FormatInt(ts, 10))
	h.Set(HeaderSignature, signaturePrefix+base64.StdEncoding.EncodeToString(sig))
	return h, nil
}

func checkMessage(endpoint, id string) error {
	switch {
	case endpoint == "":
		return fmt.Errorf("%w: the endpoint id is empty", ErrInvalidMessage)
	case strings.Contains(endpoint, "."):
		return fmt.Errorf("%w: the endpoint id %q has a %q", ErrInvalidMessage, endpoint, ".")
	case id == "":
		return fmt.Errorf("%w: the call id is empty", ErrInvalidMessage)
	}
	return nil
}

// digest is what v2a signs: the SHA-256 of
// "<endpoint>.<id>.<timestamp>.<body>".
func digest(endpoint, id string, timestamp int64, body []byte) []byte {
	signed := make([]byte, 0, len(endpoint)+len(id)+len(body)+24)
	signed = fmt.Appendf(signed, "%s.%s.%d.", endpoint, id, timestamp)
	sum := sha256.Sum256(append(signed, body...))
	return sum[:]
}

// Code says why a call failed verification. The list is closed: a new code
// goes into README §7, the fixtures README and both implementations in one
// PR.
type Code string

const (
	// CodeMissingHeader means webhook-id, webhook-timestamp or
	// webhook-signature is missing or empty.
	CodeMissingHeader Code = "missing_header"
	// CodeInvalidTimestamp means webhook-timestamp is not whole seconds
	// since the Unix epoch, in decimal.
	CodeInvalidTimestamp Code = "invalid_timestamp"
	// CodeTimestampTooOld means the timestamp is more than Tolerance behind
	// the app's clock.
	CodeTimestampTooOld Code = "timestamp_too_old"
	// CodeTimestampTooNew means the timestamp is more than Tolerance ahead
	// of the app's clock.
	CodeTimestampTooNew Code = "timestamp_too_new"
	// CodeNoMatchingSignature means no v2a signature in the header verifies
	// with any of the keys.
	CodeNoMatchingSignature Code = "no_matching_signature"
)

// Codes returns every Code.
func Codes() []Code {
	return []Code{
		CodeMissingHeader, CodeInvalidTimestamp, CodeTimestampTooOld,
		CodeTimestampTooNew, CodeNoMatchingSignature,
	}
}

// VerifyError reports a call that failed verification. An app answers it
// with 401 and doesn't run the action.
type VerifyError struct {
	Code Code
	// Reason is for people. It is never compared.
	Reason string
}

func (e *VerifyError) Error() string {
	return fmt.Sprintf("callsig: %s: %s", e.Code, e.Reason)
}

// timestampText is a timestamp as Standard Webhooks writes it: decimal
// digits, with no sign and no leading zero.
var timestampText = regexp.MustCompile(`^(0|[1-9][0-9]{0,17})$`)

// Verify checks a call that endpoint received: its headers, its body
// exactly as received, and its timestamp against now. It passes when any v2a
// signature in the header verifies with any of keys. It returns nil, a
// *VerifyError, or an error wrapping ErrInvalidMessage for an endpoint id
// that can't be signed.
func Verify(keys []PublicKey, endpoint string, header http.Header, body []byte, now time.Time) error {
	if err := checkMessage(endpoint, "-"); err != nil {
		return err
	}
	id := header.Get(HeaderID)
	tsText := header.Get(HeaderTimestamp)
	signatures := header.Get(HeaderSignature)
	for _, h := range []struct{ name, value string }{{HeaderID, id}, {HeaderTimestamp, tsText}, {HeaderSignature, signatures}} {
		if h.value == "" {
			return &VerifyError{Code: CodeMissingHeader, Reason: "the request has no " + h.name}
		}
	}

	if !timestampText.MatchString(tsText) {
		return &VerifyError{Code: CodeInvalidTimestamp, Reason: fmt.Sprintf("%s %q is not whole seconds since the Unix epoch", HeaderTimestamp, tsText)}
	}
	ts, err := strconv.ParseInt(tsText, 10, 64)
	if err != nil {
		return &VerifyError{Code: CodeInvalidTimestamp, Reason: err.Error()}
	}
	tolerance := int64(Tolerance / time.Second)
	switch nowSec := now.Unix(); {
	case nowSec-ts > tolerance:
		return &VerifyError{Code: CodeTimestampTooOld, Reason: fmt.Sprintf("signed %d seconds ago", nowSec-ts)}
	case ts-nowSec > tolerance:
		return &VerifyError{Code: CodeTimestampTooNew, Reason: fmt.Sprintf("signed %d seconds from now", ts-nowSec)}
	}

	d := digest(endpoint, id, ts, body)
	for _, versioned := range strings.Split(signatures, " ") {
		encoded, ok := strings.CutPrefix(versioned, signaturePrefix)
		if !ok {
			continue
		}
		sig, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil || len(sig) != ed25519.SignatureSize {
			continue
		}
		for _, k := range keys {
			if k.public != nil && ed25519.Verify(k.public, d, sig) {
				return nil
			}
		}
	}
	return &VerifyError{Code: CodeNoMatchingSignature, Reason: fmt.Sprintf("no v2a signature verifies with the %d keys", len(keys))}
}
