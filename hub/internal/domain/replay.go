package domain

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// Replays (ADR-0024): a person runs failed calls again once they have fixed
// the cause. A replay moves a failed delivery back to pending as a new run
// of the same call, with the same id.

// ReplayRandomBytes is how many random bytes a replay's id holds.
const ReplayRandomBytes = EventRandomBytes

// ReplayID names one replay: "rpl_" and a ULID, so replays sort by time.
type ReplayID string

// NewReplayID makes a replay's id from when it started and random bytes.
func NewReplayID(at time.Time, random [ReplayRandomBytes]byte) ReplayID {
	return ReplayID("rpl_" + ulid(at, random))
}

// The bounds of a replay (ADR-0024 §4).
const (
	// MaxReplayCalls is the most failed calls one replay takes. A selection
	// that takes more is refused, so a person can check what runs first.
	MaxReplayCalls = 1000
	// MaxReplayIDs is the most ids one selection names.
	MaxReplayIDs = 100
)

// Against says which rules a replay runs a delivery with (ADR-0024 §3).
type Against string

// The rules a replay runs with.
const (
	// AgainstOriginal runs the delivery as it was made: the revision it
	// names and its stored input.
	AgainstOriginal Against = "original"
	// AgainstCurrent runs the active rule with the delivery's rule id: its
	// map runs again on the event's payload.
	AgainstCurrent Against = "current"
)

// DeliveryReplay is a delivery's latest replay, as its row shows it.
type DeliveryReplay struct {
	ID      ReplayID
	At      time.Time
	Actor   AuditActor
	Against Against
}

// ReplaySelection says which failed deliveries a replay takes. Its parts
// combine with AND, and a zero part takes everything (ADR-0024 §4).
type ReplaySelection struct {
	// IDs are event or call ids: a delivery is taken when its event's id or
	// its own call id is one of them.
	IDs []string
	// App takes deliveries whose event came from the app, or that call it.
	App AppID
	// Rule takes deliveries for the rule.
	Rule RuleID
	// Q is EventFilter's Q, per delivery.
	Q string
	// Since and Until, when set, take deliveries whose event was received in
	// [Since, Until).
	Since, Until time.Time
}

// Takes reports whether the selection takes delivery d of row e. It is the
// one rule for what a replay selects: stores only narrow the candidates.
// Only failed deliveries are ever taken.
func (s ReplaySelection) Takes(e EventSummary, d DeliverySummary) bool {
	if d.State != DeliveryFailed {
		return false
	}
	if len(s.IDs) > 0 && !slices.Contains(s.IDs, string(e.ID)) && !slices.Contains(s.IDs, string(d.Call)) {
		return false
	}
	if s.App != "" && e.App != s.App && d.App != s.App {
		return false
	}
	if s.Rule != "" && d.Rule != s.Rule {
		return false
	}
	if !s.Since.IsZero() && e.ReceivedAt.Before(s.Since) {
		return false
	}
	if !s.Until.IsZero() && !e.ReceivedAt.Before(s.Until) {
		return false
	}
	switch q := (EventFilter{Q: s.Q}); {
	case s.Q == "":
		return true
	case q.IDQuery():
		return string(e.ID) == s.Q || string(d.Call) == s.Q
	default:
		return strings.Contains(string(e.App)+"."+e.Event, strings.ToLower(s.Q))
	}
}

// Filter is the part of the selection the Events feed's filter can narrow
// candidates by: every failed event that might hold a delivery it takes.
func (s ReplaySelection) Filter() EventFilter {
	return EventFilter{App: s.App, Rule: s.Rule, Q: s.Q, Statuses: []EventStatus{EventFailed}}
}

// replaySelectionJSON is a selection as the API and the store write it.
type replaySelectionJSON struct {
	IDs   []string `json:"ids,omitempty"`
	App   string   `json:"app,omitempty"`
	Rule  string   `json:"rule,omitempty"`
	Q     string   `json:"q,omitempty"`
	Since string   `json:"since,omitempty"`
	Until string   `json:"until,omitempty"`
}

// EncodeReplaySelection writes the selection as a ReplaySelection object of
// hub-api.schema.json, leaving out the parts that are zero.
func EncodeReplaySelection(s ReplaySelection) ([]byte, error) {
	d := replaySelectionJSON{IDs: s.IDs, App: string(s.App), Rule: string(s.Rule), Q: s.Q}
	if !s.Since.IsZero() {
		d.Since = FormatAuditTime(s.Since)
	}
	if !s.Until.IsZero() {
		d.Until = FormatAuditTime(s.Until)
	}
	doc, err := json.Marshal(d)
	if err != nil {
		return nil, fmt.Errorf("encode the replay selection: %w", err)
	}
	return doc, nil
}

// DecodeReplaySelection reads what EncodeReplaySelection wrote.
func DecodeReplaySelection(doc []byte) (ReplaySelection, error) {
	var d replaySelectionJSON
	if err := json.Unmarshal(doc, &d); err != nil {
		return ReplaySelection{}, fmt.Errorf("decode the replay selection: %w", err)
	}
	s := ReplaySelection{IDs: d.IDs, App: AppID(d.App), Rule: RuleID(d.Rule), Q: d.Q}
	for _, t := range []struct {
		text string
		to   *time.Time
	}{{d.Since, &s.Since}, {d.Until, &s.Until}} {
		if t.text == "" {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, t.text)
		if err != nil {
			return ReplaySelection{}, fmt.Errorf("decode the replay selection: %w", err)
		}
		*t.to = at
	}
	return s, nil
}

// ReplayRequest is the body of a replay's plan or start.
type ReplayRequest struct {
	Select  ReplaySelection
	Against Against
}

// ErrReplayNotJSON is returned when a replay request is not one JSON value.
// Errors that match it also match validate.ErrNotJSON.
var ErrReplayNotJSON = errors.New("the replay request is not JSON")

// InvalidReplayError reports a replay request that breaks ReplayRequest in
// hub-api.schema.json. Problems point into the request.
type InvalidReplayError struct {
	Problems []validate.Problem
}

func (e *InvalidReplayError) Error() string {
	return "replay request " + e.Unwrap().Error()
}

// Unwrap returns the checker's error.
func (e *InvalidReplayError) Unwrap() error {
	return &validate.InvalidError{Problems: e.Problems}
}

// ParseReplayRequest checks the body of a replay's plan or start against
// ReplayRequest in hub-api.schema.json and decodes it. It returns an
// *InvalidReplayError, or an error matching ErrReplayNotJSON.
func ParseReplayRequest(doc []byte) (ReplayRequest, error) {
	if err := validate.HubAPI("ReplayRequest", doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return ReplayRequest{}, &InvalidReplayError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return ReplayRequest{}, fmt.Errorf("%w: %w", ErrReplayNotJSON, err)
		default:
			return ReplayRequest{}, fmt.Errorf("check the replay request: %w", err)
		}
	}
	var d struct {
		Select  json.RawMessage `json:"select"`
		Against string          `json:"against"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return ReplayRequest{}, fmt.Errorf("decode the replay request: %w", err)
	}
	sel, err := DecodeReplaySelection(d.Select)
	if err != nil {
		return ReplayRequest{}, err
	}
	return ReplayRequest{Select: sel, Against: Against(d.Against)}, nil
}

// ReplaySkipCode says why a failed delivery can't be replayed. The list is
// closed (ADR-0024 §3).
type ReplaySkipCode string

// The reasons a delivery is skipped.
const (
	// SkipNoInput means its map failed when it ran, so original has nothing
	// to send.
	SkipNoInput ReplaySkipCode = "no_input"
	// SkipRuleNotActive means the active set has no rule with its id.
	SkipRuleNotActive ReplaySkipCode = "rule_not_active"
	// SkipRuleNotMatching means the active rule listens for another event.
	SkipRuleNotMatching ReplaySkipCode = "rule_not_matching"
	// SkipMapFailed means the active rule's map fails on the payload.
	SkipMapFailed ReplaySkipCode = "map_failed"
	// SkipChanged means the delivery moved after it was read.
	SkipChanged ReplaySkipCode = "changed"
)

// ReplaySkip is a delivery a replay leaves as it is, and why.
type ReplaySkip struct {
	Code ReplaySkipCode
	// Problems are the map's problems, for SkipMapFailed.
	Problems []validate.Problem
}

// ReplayRule is the active rule a replay against current runs: the rule
// with the delivery's id in the active revision, or nil when it has none.
type ReplayRule struct {
	Revision int
	Rule     *Rule
}

// Rerun returns delivery d of event e as a replay starts it, or why it is
// skipped (ADR-0024 §2, §3). The delivery keeps its call id, its attempts
// become its Base, and it is pending, due at the replay's time. Against
// current, active is the rule it runs, mapped again on e's payload; against
// original it is ignored. Any error means the hub failed.
func Rerun(ctx context.Context, d Delivery, e EventRecord, against Against, active ReplayRule, replay DeliveryReplay) (Delivery, *ReplaySkip, error) {
	next := d
	switch against {
	case AgainstOriginal:
		if d.Params == nil {
			return Delivery{}, &ReplaySkip{Code: SkipNoInput}, nil
		}
	case AgainstCurrent:
		switch {
		case active.Rule == nil:
			return Delivery{}, &ReplaySkip{Code: SkipRuleNotActive}, nil
		case active.Rule.On.App != e.App || active.Rule.On.Event != e.Event:
			return Delivery{}, &ReplaySkip{Code: SkipRuleNotMatching}, nil
		}
		e.RuleSet = active.Revision
		mapped, err := Match(ctx, *active.Rule, e, d.Call)
		if err != nil {
			return Delivery{}, nil, err
		}
		if mapped.State == DeliveryFailed {
			return Delivery{}, &ReplaySkip{Code: SkipMapFailed, Problems: mapped.Problems}, nil
		}
		next.RuleSet, next.App, next.Params, next.Problems = mapped.RuleSet, mapped.App, mapped.Params, nil
	default:
		return Delivery{}, nil, fmt.Errorf("replay against %q", against)
	}
	next.State, next.DueAt, next.Reason = DeliveryPending, replay.At, ""
	next.Base, next.Replay = d.Attempts, &replay
	return next, nil, nil
}

// ReplayItem is one failed call a replay takes: what it runs, or why it is
// skipped.
type ReplayItem struct {
	Call       CallID
	Event      EventID
	ReceivedAt time.Time
	Rule       RuleID
	// App and Action are what the replay calls: against current, the
	// active rule's.
	App    AppID
	Action string
	// From is the revision the call was made by, and To the one the replay
	// runs with. They differ only against current.
	From, To int
	Reason   FailReason
	Attempts int
	// Last is the call's newest recorded attempt, nil when it has none.
	Last *AttemptSummary
	// Skip is nil for a call the replay runs.
	Skip *ReplaySkip
}

// ReplayPlan is what a replay would take: every failed delivery its
// selection takes, oldest event first.
type ReplayPlan struct {
	At      time.Time
	Against Against
	Calls   []ReplayItem
	// Missing are the selection's ids that took no failed delivery.
	Missing []string
}

// SortReplayItems sorts items oldest event first, then by rule.
func SortReplayItems(items []ReplayItem) {
	slices.SortFunc(items, func(a, b ReplayItem) int {
		return cmp.Or(cmp.Compare(a.Event, b.Event), cmp.Compare(a.Rule, b.Rule))
	})
}

// ReplayRecord is a stored replay: who started it, when, with what, and how
// many deliveries it moved.
type ReplayRecord struct {
	ID    ReplayID
	At    time.Time
	Actor AuditActor
	// Token is the credential the actor used; empty for the hub.
	Token   TokenID
	Against Against
	// Select is the selection as it was sent.
	Select ReplaySelection
	Count  int
}

// DeliveryReplay is the record as the deliveries it moved name it.
func (r ReplayRecord) DeliveryReplay() DeliveryReplay {
	return DeliveryReplay{ID: r.ID, At: r.At, Actor: r.Actor, Against: r.Against}
}

// ReplayProgress counts a replay's deliveries by where they are now.
// Untracked are those replayed again since, or deleted with their event.
type ReplayProgress struct {
	Pending, Sending, Delivered, Failed, Untracked int
}

// ReplayFailure is a replayed delivery that failed again.
type ReplayFailure struct {
	Call   CallID
	Event  EventID
	App    AppID
	Action string
	Reason FailReason
	// Last is its newest recorded attempt, or nil once the call log deleted
	// it.
	Last *CallRecord
}

// MaxReplayFailures is the most failures a replay's read lists.
const MaxReplayFailures = 10

// Replay is a replay with how its deliveries stand now.
type Replay struct {
	Record   ReplayRecord
	Progress ReplayProgress
	// Failures are up to MaxReplayFailures of its deliveries that failed
	// again, newest attempt first.
	Failures []ReplayFailure
}

// ReplayStarted is a replay that just started, with every delivery its
// start took, skips included.
type ReplayStarted struct {
	Replay Replay
	Calls  []ReplayItem
}

// ErrReplayTooLarge is returned when a selection takes more than
// MaxReplayCalls failed deliveries.
var ErrReplayTooLarge = errors.New("the replay takes more than 1000 failed calls")

// ErrNothingToReplay is returned by a start that found no failed delivery
// it could replay: none matched, or every one was skipped.
var ErrNothingToReplay = errors.New("nothing to replay")

// ReplayNotFoundError reports a replay the hub doesn't have.
type ReplayNotFoundError struct {
	ID ReplayID
}

func (e *ReplayNotFoundError) Error() string {
	return fmt.Sprintf("replay %q not found", e.ID)
}
