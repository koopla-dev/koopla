package domain

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// EventRetention is how long the hub keeps an event that has no pending
// delivery: as long as the call log (ADR-0010 §8).
const EventRetention = CallRetention

// EventRandomBytes is how many random bytes an event id holds.
const EventRandomBytes = 10

// EventID names one event: "evt_" and a ULID, 26 Crockford base32
// characters made from the receive time in milliseconds and 80 random bits.
// Ids sort by time (ADR-0010 §2).
type EventID string

// crockford is the alphabet of ULIDs: base32 without I, L, O and U.
const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// NewEventID makes an event id from the time the hub received the event and
// random bytes. Two ids of different milliseconds sort as their times do.
func NewEventID(received time.Time, random [EventRandomBytes]byte) EventID {
	return EventID("evt_" + ulid(received, random))
}

// ulid encodes a time in milliseconds and 80 random bits as a ULID: 26
// Crockford base32 characters that sort as their times do.
func ulid(at time.Time, random [EventRandomBytes]byte) string {
	// 48 bits of time, then 80 random bits: 128 bits in 26 characters of 5
	// bits, the first holding the top 3 bits.
	// The time is clamped to zero, and 48 bits hold every time until 10889.
	var ms [8]byte
	binary.BigEndian.PutUint64(ms[:], uint64(max(at.UnixMilli(), 0)))
	var b [16]byte
	copy(b[:6], ms[2:])
	copy(b[6:], random[:])

	var out [26]byte
	for i := range out {
		// Character i holds bits [128-5*(26-i), 128-5*(25-i)) of b.
		shift := 5 * (25 - i)
		var v byte
		for bit := range 5 {
			pos := shift + bit // from the least significant bit of b
			if pos >= 128 {
				continue
			}
			if b[15-pos/8]>>(pos%8)&1 == 1 {
				v |= 1 << bit
			}
		}
		out[i] = crockford[v]
	}
	return string(out[:])
}

// EventMessage is what an app sends to publish an event (spec README §4).
type EventMessage struct {
	// Event is the name the manifest declares, without the app id.
	Event string
	// Payload is the event's data, compacted, with its members in the
	// app's order.
	Payload []byte
}

// ParseEventMessage checks a message from an app with spec/validate. It
// returns an *InvalidEventError without an ID, or an error matching
// ErrEventNotJSON.
func ParseEventMessage(doc []byte) (EventMessage, error) {
	if err := validate.Event(doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return EventMessage{}, &InvalidEventError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return EventMessage{}, fmt.Errorf("%w: %w", ErrEventNotJSON, err)
		default:
			return EventMessage{}, fmt.Errorf("check the event: %w", err)
		}
	}
	var d struct {
		Event   string          `json:"event"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return EventMessage{}, fmt.Errorf("decode the event: %w", err)
	}
	var payload bytes.Buffer
	if err := json.Compact(&payload, d.Payload); err != nil {
		return EventMessage{}, fmt.Errorf("compact the payload: %w", err)
	}
	return EventMessage{Event: d.Event, Payload: payload.Bytes()}, nil
}

// EventRecord is an event as the hub recorded it. It never changes once
// stored.
type EventRecord struct {
	ID         EventID
	App        AppID
	Event      string
	Version    Version // the manifest version the event was checked against
	ReceivedAt time.Time
	Payload    []byte
	// Problems are set when the event broke the app's contract. Then it
	// matched no rule.
	Problems []validate.Problem
	// RuleSet is the revision the event was matched against, or 0 when no
	// set was active or the event broke the contract.
	RuleSet int
	// IdempotencyKey is the publisher's Idempotency-Key, or empty. It names
	// one event of the app for the event's retention (ADR-0035 §6).
	IdempotencyKey string
}

// ErrEventNotJSON is returned when an event message is not one JSON value.
// Errors that match it also match validate.ErrNotJSON.
var ErrEventNotJSON = errors.New("the event is not JSON")

// ErrEventNotFound is returned when a manifest declares no event of the
// name asked for.
var ErrEventNotFound = errors.New("no such event")

// InvalidEventError reports an event message that breaks event.schema.json,
// or an event that breaks its app's contract. ID is set when the hub
// recorded the event, which it does only in the second case. Problems point
// into the message: /event, or /payload/... .
type InvalidEventError struct {
	ID       EventID
	Problems []validate.Problem
}

func (e *InvalidEventError) Error() string {
	return "event " + e.Unwrap().Error()
}

// Unwrap returns the checker's error, as InvalidManifestError does.
func (e *InvalidEventError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// EventNotFoundError reports an event the hub does not have, or no longer
// has.
type EventNotFoundError struct {
	ID EventID
}

func (e *EventNotFoundError) Error() string {
	return fmt.Sprintf("event %q not found", e.ID)
}
