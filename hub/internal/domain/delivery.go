package domain

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// Delivery is one rule matched by one event: the call the rule makes for it
// (ADR-0010 §7), with its attempts and retries (ADR-0013 §2).
type Delivery struct {
	// Event and Rule are the delivery's key.
	Event EventID
	Rule  RuleID
	// RuleSet is the revision the rule came from. Its retry sets the
	// delivery's attempts.
	RuleSet int
	// Call is the call's id, drawn when the event was taken in. Every
	// attempt uses it: it is the call's idempotency key (ADR-0013 §6).
	Call CallID
	// App is the called app, from the rule's call.
	App AppID
	// Params is the call's input, made by the rule's map. It is nil when
	// the map failed, and while a pending or paused delivery waits to be
	// mapped: one matched while its rule was paused, or released by a
	// resume (ADR-0022 §6). The dispatcher maps it before the claim.
	Params []byte
	// Problems are the map's mapping_error problems. Then no call is made.
	Problems []validate.Problem
	State    DeliveryState
	// Attempts is how many attempts have been claimed: 0 before the first.
	// While the delivery is sending, it is the number of the attempt in
	// flight.
	Attempts int
	// DueAt is when the next attempt may start. It is set exactly when the
	// delivery is pending.
	DueAt time.Time
	// Reason says why the delivery failed. It is set exactly when it is
	// failed.
	Reason FailReason
	// Changes counts the delivery's moves since it was stored: every claim,
	// unclaim, new state and expiry adds 1. Of two copies of a delivery,
	// the one with more changes is newer (ADR-0015 §8). Stores keep it;
	// NextState leaves it as it is.
	Changes int
	// Base is Attempts when the delivery was last replayed, and 0 before
	// any replay. The attempts since are its run (ADR-0021 §2).
	Base int
	// Replay is the delivery's latest replay, or nil when it was never
	// replayed.
	Replay *DeliveryReplay
}

// Run is how many attempts the delivery's current run has claimed: all of
// them before a replay, and those since its latest replay after one. Every
// decision ADR-0013 makes from attempts reads the run (ADR-0021 §2).
func (d Delivery) Run() int { return d.Attempts - d.Base }

// Match makes the delivery of rule r for event e, which r matched, with the
// call id drawn for it. Its map makes the call's input from the payload, and
// the delivery is pending, due at once. A map that fails gives a failed
// delivery with the map's mapping_error problems. Any other error means the
// hub failed.
func Match(ctx context.Context, r Rule, e EventRecord, call CallID) (Delivery, error) {
	d := Delivery{Event: e.ID, Rule: r.ID, RuleSet: e.RuleSet, Call: call, App: r.Call.App}
	params, err := r.Map.Apply(ctx, e.Payload)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		d.Problems, d.State, d.Reason = invalid.Problems, DeliveryFailed, FailMappingError
	case err != nil:
		return Delivery{}, fmt.Errorf("apply the map of %s to %s: %w", r.ID, e.ID, err)
	default:
		d.Params, d.State, d.DueAt = params, DeliveryPending, e.ReceivedAt
	}
	return d, nil
}

// MatchPaused makes the delivery of rule r for event e while r is paused:
// it waits, unmapped, until the rule resumes (ADR-0022 §6). Its map isn't
// run, so a map that fails on a changed payload doesn't dead-letter an
// event that should wait.
func MatchPaused(r Rule, e EventRecord, call CallID) Delivery {
	return Delivery{Event: e.ID, Rule: r.ID, RuleSet: e.RuleSet, Call: call, App: r.Call.App, State: DeliveryPaused}
}

// Mapped reports whether the delivery's input was made, or its map failed.
func (d Delivery) Mapped() bool { return d.Params != nil || d.Problems != nil }

// MapReleased maps a delivery that has no input with rule r, from the
// revision it names, and the event's payload (ADR-0022 §6). It returns d
// with Params set, or failed as mapping_error with the map's problems. Any
// other error means the hub failed.
func MapReleased(ctx context.Context, r Rule, d Delivery, payload []byte) (Delivery, error) {
	params, err := r.Map.Apply(ctx, payload)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		d.Problems, d.State, d.Reason, d.DueAt = invalid.Problems, DeliveryFailed, FailMappingError, time.Time{}
	case err != nil:
		return Delivery{}, fmt.Errorf("apply the map of %s to %s: %w", r.ID, d.Event, err)
	default:
		d.Params = params
	}
	return d, nil
}

// DeliveryState is where a delivery is (ADR-0013 §2). "Retrying" is pending
// with attempts, and "queued" is pending while the app is unreachable: both
// are derived, never stored.
type DeliveryState string

// The stored states of a delivery.
const (
	// DeliveryPending means the delivery waits for its next attempt.
	DeliveryPending DeliveryState = "pending"
	// DeliveryPaused means the delivery's rule is paused: the dispatcher
	// never reads it, and it spends no attempts (ADR-0022 §6).
	DeliveryPaused DeliveryState = "paused"
	// DeliverySending means an attempt is claimed and in flight.
	DeliverySending DeliveryState = "sending"
	// DeliveryDelivered means an attempt ended ok. It is final.
	DeliveryDelivered DeliveryState = "delivered"
	// DeliveryFailed is the dead letter: the hub sends nothing more. The
	// delivery's Reason says why.
	DeliveryFailed DeliveryState = "failed"
)

// FailReason says why a delivery failed. The list is closed.
type FailReason string

// The reasons a delivery fails.
const (
	// FailMappingError means the rule's map failed at intake, so no call
	// was made.
	FailMappingError FailReason = "mapping_error"
	// FailNotRetryable means the last attempt's outcome is never retried.
	// Its call record says which.
	FailNotRetryable FailReason = "not_retryable"
	// FailAttemptsExhausted means the last allowed attempt failed in a way
	// that is retried.
	FailAttemptsExhausted FailReason = "attempts_exhausted"
	// FailOutcomeUnknown means the hub has no record of the last attempt,
	// and the action isn't idempotent.
	FailOutcomeUnknown FailReason = "outcome_unknown"
	// FailExpired means the delivery was still pending or paused
	// DeliveryExpiry after its event arrived.
	FailExpired FailReason = "expired"
	// FailRuleRemoved means the delivery's rule was removed from the set
	// while it was paused (ADR-0022 §4).
	FailRuleRemoved FailReason = "rule_removed"
)

// DeliveryExpiry is how long after its event, or after its latest replay,
// a delivery may stay pending or paused before it fails as expired
// (ADR-0013 §5, ADR-0021 §7, ADR-0022 §7).
const DeliveryExpiry = 72 * time.Hour

// RetryPolicy is what decides whether a failed attempt is retried: the
// rule's retry.attempts, and whether the action is idempotent.
type RetryPolicy struct {
	// Attempts counts the first attempt, so 1 means no retries.
	Attempts   int
	Idempotent bool
}

// The bounds of Backoff (ADR-0013 §4). They are hub constants, not rule
// fields.
const (
	backoffBase = 30 * time.Second
	backoffCap  = time.Hour
	// backoffJitter is the most Backoff shortens a delay by.
	backoffJitter = 0.2
)

// Backoff is how long the hub waits before the next attempt after attempt n
// failed: min(30 s × 2^(n−1), 1 h), shortened by up to 20% with r, which is
// uniform in [0, 1). Jitter only shortens, so the undrawn delay is an upper
// bound.
func Backoff(n int, r float64) time.Duration {
	n = max(n, 1)
	delay := backoffCap
	// 30 s × 2^7 is past the cap, and a larger shift could overflow.
	if n <= 7 {
		delay = min(backoffBase<<(n-1), backoffCap)
	}
	r = min(max(r, 0), 1)
	return time.Duration(float64(delay) * (1 - backoffJitter*r))
}

// NextState returns the delivery after its claimed attempt, number
// d.Attempts, ended (ADR-0013 §3). Its budget and backoff count the run, so
// a replayed delivery gets p.Attempts new attempts (ADR-0021 §2). rec is the attempt's record, or nil when
// the hub has none: an attempt it claimed but never recorded, whose outcome
// is unknown. A retry is due Backoff after ended, with r drawing the
// jitter.
func NextState(d Delivery, rec *CallRecord, p RetryPolicy, ended time.Time, r float64) Delivery {
	d.DueAt, d.Reason = time.Time{}, ""
	switch {
	case rec != nil && rec.Outcome == CallOK:
		d.State = DeliveryDelivered
	case !retried(rec, p.Idempotent):
		d.State, d.Reason = DeliveryFailed, FailNotRetryable
		if rec == nil {
			d.Reason = FailOutcomeUnknown
		}
	case d.Run() >= p.Attempts:
		d.State, d.Reason = DeliveryFailed, FailAttemptsExhausted
	default:
		d.State, d.DueAt = DeliveryPending, ended.Add(Backoff(d.Run(), r))
	}
	return d
}

// retried reports whether a failed attempt is retried (ADR-0013 §3). An
// attempt that may have run the action, or has no record, is retried only
// when the action is idempotent.
func retried(rec *CallRecord, idempotent bool) bool {
	if rec == nil {
		return idempotent
	}
	switch rec.Outcome {
	case CallAppError:
		return !finalErrorCode(rec.ErrorCode)
	case CallUnreachable:
		return true
	case CallTimeout, CallBadResponse, CallInterrupted:
		return idempotent
	case CallOK, CallOutputInvalid, CallInputInvalid, CallRefused:
		return false
	default:
		return false
	}
}

// finalErrorCode reports whether an app's error code is one of the four
// spec §7 forbids retrying: the same call would fail again.
func finalErrorCode(code int) bool {
	switch code {
	case -32700, -32600, -32601, -32602:
		return true
	default:
		return false
	}
}
