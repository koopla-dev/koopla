package domain

import (
	"bytes"
	"fmt"
)

// MaxIdempotencyKeyLength is the longest Idempotency-Key an event may
// carry (ADR-0035 §10).
const MaxIdempotencyKeyLength = 128

// ParseIdempotencyKey checks a publisher's Idempotency-Key: 1 to 128
// visible ASCII characters. It fails with an *InvalidIdempotencyKeyError.
func ParseIdempotencyKey(s string) (string, error) {
	if s == "" || len(s) > MaxIdempotencyKeyLength {
		return "", &InvalidIdempotencyKeyError{}
	}
	for i := range len(s) {
		if s[i] < '!' || s[i] > '~' {
			return "", &InvalidIdempotencyKeyError{}
		}
	}
	return s, nil
}

// Repeats reports whether msg is the message the event was recorded from:
// the same event name and the same payload, compacted. A publish with the
// event's Idempotency-Key that repeats it records nothing (ADR-0035 §6).
func (r EventRecord) Repeats(msg EventMessage) bool {
	return r.Event == msg.Event && bytes.Equal(r.Payload, msg.Payload)
}

// InvalidIdempotencyKeyError reports an Idempotency-Key that isn't 1 to 128
// visible ASCII characters. It never repeats the key.
type InvalidIdempotencyKeyError struct{}

func (e *InvalidIdempotencyKeyError) Error() string {
	return fmt.Sprintf("an Idempotency-Key is 1 to %d visible ASCII characters", MaxIdempotencyKeyLength)
}

// IdempotencyKeyReusedError reports a publish whose Idempotency-Key names
// an event of the app with another message. Event is that event.
type IdempotencyKeyReusedError struct {
	App   AppID
	Event EventID
}

func (e *IdempotencyKeyReusedError) Error() string {
	return fmt.Sprintf("the Idempotency-Key already names %s's event %s, which has another body", e.App, e.Event)
}
