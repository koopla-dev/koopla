package domain

import (
	"context"
	"errors"
	"fmt"

	"github.com/koopla-dev/koopla/spec/validate"
)

// Delivery is one rule matched by one event: the call the rule makes for it
// (ADR-0010 §7). It is what BORG-397 retries.
type Delivery struct {
	// Event and Rule are the delivery's key.
	Event EventID
	Rule  RuleID
	// RuleSet is the revision the rule came from.
	RuleSet int
	// Call is the call's id, drawn when the event was taken in. Every
	// attempt uses it.
	Call CallID
	// Params is the call's input, made by the rule's map when the event
	// was taken in. It is nil when the map failed.
	Params []byte
	// Problems are the map's mapping_error problems, set exactly when
	// Params is nil. Then no call is made.
	Problems []validate.Problem
	State    DeliveryState
}

// Match makes the delivery of rule r for event e, which r matched, with the
// call id drawn for it. Its map makes the call's input from the payload, and
// the delivery is pending. A map that fails gives a done delivery with the
// map's mapping_error problems. Any other error means the hub failed.
func Match(ctx context.Context, r Rule, e EventRecord, call CallID) (Delivery, error) {
	d := Delivery{Event: e.ID, Rule: r.ID, RuleSet: e.RuleSet, Call: call, State: DeliveryPending}
	params, err := r.Map.Apply(ctx, e.Payload)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		d.Problems, d.State = invalid.Problems, DeliveryDone
	case err != nil:
		return Delivery{}, fmt.Errorf("apply the map of %s to %s: %w", r.ID, e.ID, err)
	default:
		d.Params = params
	}
	return d, nil
}

// DeliveryState is where a delivery is.
type DeliveryState string

// The states of a delivery. BORG-397 adds the states of retries.
const (
	// DeliveryPending means no attempt is recorded yet.
	DeliveryPending DeliveryState = "pending"
	// DeliveryDone means nothing more will be sent.
	DeliveryDone DeliveryState = "done"
)

// NextState decides a delivery's state after an attempt, from the attempt's
// record. In BORG-396 every delivery gets one attempt, so it is done
// whatever the outcome. BORG-397 replaces it with retries.
func NextState(Delivery, CallRecord) DeliveryState {
	return DeliveryDone
}
