package domain

import (
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// CallRetention is how long the hub keeps a call's records: the Events
// page's longest range (ADR-0009 §6).
const CallRetention = 7 * 24 * time.Hour

// CallID names one call: "call_" and 32 hex characters. It is the JSON-RPC
// id and the webhook-id, and stays the same on every attempt, so it is the
// call's idempotency key (spec README §7, ADR-0013 §6). Ids stored before
// BORG-397 have 16 hex characters and stay valid.
type CallID string

// CallIDBytes is how many random bytes a call id holds: 128 bits, so an app
// that keeps keys for a long time never takes a new call for an old one.
const CallIDBytes = 16

// NewCallID makes a call id from random bytes.
func NewCallID(random [CallIDBytes]byte) CallID {
	return CallID("call_" + hex.EncodeToString(random[:]))
}

// CallRequest is one attempt of a call to an app's action.
type CallRequest struct {
	// ID is empty on a first attempt, and core draws one. A retry sends the
	// call's ID again with the next Meta.Attempt.
	ID     CallID
	App    AppID
	Action string
	// Params is the action's input, a JSON object.
	Params []byte
	Meta   CallMeta
	// Pinned is the version of the app the rule is pinned to: the input is
	// checked against it, and everything else against the current version
	// (ADR-0022 §5). It is zero for an unpinned call.
	Pinned Version
}

// CallMeta says why the hub makes a call: the request's "meta".
type CallMeta struct {
	// Rule and Event are empty when no rule made the call.
	Rule  string
	Event string
	// Attempt is 1 on the first attempt.
	Attempt int
}

// ErrInvalidCallRequest is returned for a CallRequest that no caller in the
// hub should build, such as an attempt below 1 or params that are not JSON.
// It is a bug in the caller, never a call outcome.
var ErrInvalidCallRequest = errors.New("invalid call request")

// ErrNotSent wraps an error a call returns before its request went out, so
// the app saw nothing and no attempt was spent (ADR-0013 §7).
var ErrNotSent = errors.New("the call was not sent")

// Answer is an app's JSON-RPC response to a call. Exactly one of Result and
// Error is set.
type Answer struct {
	// HTTPStatus is the response's HTTP status, or 0 when the transport has
	// none.
	HTTPStatus int
	// Body is the whole response, as received.
	Body []byte
	// Result is the "result" member. "null" is a result.
	Result []byte
	Error  *AppError
}

// AppError is the "error" member of an app's response.
type AppError struct {
	Code    int
	Message string
	// Data is nil when the error has none.
	Data []byte
}

// CallOutcome is how one attempt of a call ended (ADR-0009 §2). The list is
// closed.
type CallOutcome string

// The outcomes of an attempt.
const (
	// CallOK means the app answered with a result that matches the output
	// schema.
	CallOK CallOutcome = "ok"
	// CallAppError means the app answered with a JSON-RPC error.
	CallAppError CallOutcome = "app_error"
	// CallOutputInvalid means the app's result breaks the output schema: a
	// contract failure.
	CallOutputInvalid CallOutcome = "output_invalid"
	// CallBadResponse means the app answered 200, but not with a JSON-RPC
	// response to this call.
	CallBadResponse CallOutcome = "bad_response"
	// CallTimeout means no answer came before the action's timeout.
	CallTimeout CallOutcome = "timeout"
	// CallInterrupted means the hub stopped waiting first, as on shutdown.
	CallInterrupted CallOutcome = "interrupted"
	// CallUnreachable means the hub could not connect, or the app answered
	// with an HTTP status other than 200.
	CallUnreachable CallOutcome = "unreachable"
	// CallInputInvalid means the input breaks the input schema: a contract
	// failure. Nothing was sent.
	CallInputInvalid CallOutcome = "input_invalid"
	// CallRefused means the hub would not send the call. The record's
	// Reason says why.
	CallRefused CallOutcome = "refused"
)

// CallOutcomes returns every outcome, in the order of ADR-0009 §2. Each call
// returns a new slice.
func CallOutcomes() []CallOutcome {
	return []CallOutcome{
		CallOK, CallAppError, CallOutputInvalid, CallBadResponse,
		CallTimeout, CallInterrupted, CallUnreachable, CallInputInvalid, CallRefused,
	}
}

// Attempted reports whether the hub tried to send the call. It is false only
// when the hub refused the call or its input before sending.
func (o CallOutcome) Attempted() bool {
	return o != CallInputInvalid && o != CallRefused
}

// Failed reports whether the attempt counts towards a rule that keeps
// failing: it didn't end ok, and it wasn't cut short by the hub stopping
// (ADR-0038 §6).
func (o CallOutcome) Failed() bool {
	return o != CallOK && o != CallInterrupted
}

// Unreached reports whether the attempt didn't reach the app: it was
// unreachable or timed out. Such an attempt marks the app unreached
// (ADR-0013 §5).
func (o CallOutcome) Unreached() bool {
	return o == CallUnreachable || o == CallTimeout
}

// Answered reports whether the app answered with a JSON-RPC response to the
// call, which counts as seeing the app (ADR-0005 §2).
func (o CallOutcome) Answered() bool {
	return slices.Contains([]CallOutcome{CallOK, CallAppError, CallOutputInvalid}, o)
}

// RefusalReason says why the hub refused to send a call.
type RefusalReason string

// The reasons for a refusal, in the order core checks them, then the
// adapter's.
const (
	// RefusedAppNotFound means the app does not exist.
	RefusedAppNotFound RefusalReason = "app_not_found"
	// RefusedNotServing means the app has no active token with
	// actions:serve.
	RefusedNotServing RefusalReason = "not_serving"
	// RefusedTransportUnsupported means no caller handles the app's
	// transport kind.
	RefusedTransportUnsupported RefusalReason = "transport_unsupported"
	// RefusedActionNotFound means the app's current manifest does not
	// declare the action.
	RefusedActionNotFound RefusalReason = "action_not_found"
	// RefusedURLNotAllowed means the adapter will not connect to the app's
	// URL.
	RefusedURLNotAllowed RefusalReason = "url_not_allowed"
)

// CallRecord is the log entry of one attempt of a call (ADR-0009 §6).
type CallRecord struct {
	// ID and Attempt are the record's key.
	ID      CallID
	Attempt int
	App     AppID
	Action  string
	// Version is the manifest version checked against. It is the zero
	// Version only when the app does not exist.
	Version Version
	// Pinned is the version the input was checked against when the rule
	// was pinned to one (ADR-0022 §5); zero otherwise. Version is then the
	// current one, which the output was checked against.
	Pinned Version
	// Rule and Event are empty when no rule made the call.
	Rule      string
	Event     string
	StartedAt time.Time
	// Duration runs from sending to the answer or the failure, in whole
	// milliseconds. It is meaningful only when Outcome.Attempted.
	Duration time.Duration
	Outcome  CallOutcome
	// Reason is set for CallRefused only.
	Reason RefusalReason
	// HTTPStatus is the app's HTTP status, or 0 when there was none.
	HTTPStatus int
	// ErrorCode is the JSON-RPC error code. It is meaningful only for
	// CallAppError.
	ErrorCode int
	// Params is the input as it was sent, or refused.
	Params []byte
	// Response is the response body when it was JSON, otherwise nil.
	Response []byte
	// Problems are set for CallInputInvalid, CallOutputInvalid and
	// CallBadResponse when a schema was broken.
	Problems []validate.Problem
	// Detail is for people: a transport error, or why a response was bad.
	Detail string
}

// ContractFailure reports whether the attempt broke the app's contract: its
// input or its output did not match the manifest.
func (r CallRecord) ContractFailure() bool {
	return r.Outcome == CallInputInvalid || r.Outcome == CallOutputInvalid
}

// httpUnauthorized is HTTP's 401. domain doesn't import net/http.
const httpUnauthorized = 401

// Unauthorized reports whether the app refused the attempt's credential:
// it was unreachable with HTTP status 401. For an MCP server with an OAuth
// grant, that starts a refresh (ADR-0034 §9).
func (r CallRecord) Unauthorized() bool {
	return r.Outcome == CallUnreachable && r.HTTPStatus == httpUnauthorized
}

// CanReceiveCalls reports whether an app reached by to, with these tokens,
// may be sent calls at now: it has a ServingToken, an active app token with
// actions:serve (ADR-0007 §7, ADR-0030 §4), or it is a linked app whose
// link has an active token among them (ADR-0035 §4). A stdio MCP server
// needs none: its grant is the hub's MCP config, which only the adapter
// knows, so the adapter refuses an app it doesn't run with ErrNotServing
// (ADR-0025 §6).
func CanReceiveCalls(to Transport, tokens []Token, now time.Time) bool {
	if to.Stdio() {
		return true
	}
	if slices.ContainsFunc(tokens, func(t Token) bool { return t.Kind == TokenLink && t.Active(now) }) {
		return true
	}
	_, ok := ServingToken(tokens, now)
	return ok
}

// UnreachableError is a Caller's report that the app did not take the call:
// the connection failed, or the app answered with an HTTP status other than
// 200.
type UnreachableError struct {
	// HTTPStatus is 0 when the connection failed.
	HTTPStatus int
	// Err is the transport's error, when there was one.
	Err error
}

func (e *UnreachableError) Error() string {
	switch {
	case e.HTTPStatus != 0:
		return fmt.Sprintf("the app answered with HTTP status %d", e.HTTPStatus)
	case e.Err != nil:
		return "the app is unreachable: " + e.Err.Error()
	default:
		return "the app is unreachable"
	}
}

func (e *UnreachableError) Unwrap() error { return e.Err }

// BadResponseError is a Caller's report that the app answered 200, but not
// with a JSON-RPC response to the call.
type BadResponseError struct {
	HTTPStatus int
	// Problems are set when the body breaks call.schema.json.
	Problems []validate.Problem
	// Reason says, for people, what is wrong when no schema was broken.
	Reason string
	// Body is the response body when it was JSON, otherwise nil.
	Body []byte
}

func (e *BadResponseError) Error() string {
	if len(e.Problems) > 0 {
		return "bad response: " + e.Unwrap().Error()
	}
	return "bad response: " + e.Reason
}

// Unwrap returns the checker's error when the body broke the schema, so
// callers can match it with errors.As.
func (e *BadResponseError) Unwrap() error {
	if len(e.Problems) == 0 {
		return nil
	}
	return &validate.InvalidError{Problems: e.Problems}
}

// ErrURLNotAllowed is returned by a Caller that will not connect to an app's
// URL, such as http:// to another host or a link-local address. Nothing was
// sent.
var ErrURLNotAllowed = errors.New("the hub does not call this URL")

// ErrNotServing is returned by a Caller for an app it may not call, such as
// a stdio MCP server the hub's MCP config doesn't declare. Nothing was sent,
// and core records the attempt as refused with not_serving.
var ErrNotServing = errors.New("the app may not receive calls")

// ErrSessionClosed is returned, wrapped, by the WebSocket Caller when the
// session a call was written on closed before its answer. The app may have
// run it, so core records the attempt as interrupted, and doesn't mark the
// app unreached: the session's close already holds its calls
// (ADR-0031 §4).
var ErrSessionClosed = errors.New("the app's session closed after the call was sent")
