package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The local hub's side of a link (ADR-0035 §5, §7, §8): the team hub it is
// linked to, the apps it shares, the outbox of their events and the state
// it reports.

// UpstreamLink is the link this hub holds to a team hub, as stored: the
// team hub's origin, the link's name and token id there, and the token's
// secret sealed under the hub's sealing key.
type UpstreamLink struct {
	// Hub is the team hub's origin, such as https://hub.team.dev.
	Hub  string
	Link LinkName
	// Token is the link token's id on the team hub.
	Token TokenID
	// KeyID is the SealingKey.ID the secret was sealed with.
	KeyID string
	// Sealed is the nonce, then the ciphertext and its tag.
	Sealed    []byte
	CreatedAt time.Time
}

// additionalData is what AES-GCM authenticates with the link's secret: the
// team hub's origin and the link, so a sealed secret moved to another row
// doesn't open.
func linkAdditionalData(hub string, link LinkName, token TokenID) []byte {
	return []byte(strings.Join([]string{"koopla link v1", hub, string(link), string(token)}, "\x00"))
}

// SealLink seals a link's secret under key. nonce must be fresh random
// bytes; core draws them before its Update.
func SealLink(key SealingKey, nonce [NonceBytes]byte, hub string, link LinkName, token TokenID, secret Secret, at time.Time) UpstreamLink {
	sealed := append([]byte(nil), nonce[:]...)
	sealed = newGCM(key).Seal(sealed, nonce[:], []byte(secret.Reveal()), linkAdditionalData(hub, link, token))
	return UpstreamLink{Hub: hub, Link: link, Token: token, KeyID: key.ID(), Sealed: sealed, CreatedAt: at.UTC().Truncate(time.Millisecond)}
}

// Open returns the link's secret, or ErrCredentialUnreadable for a link
// sealed with another key.
func (u UpstreamLink) Open(key SealingKey) (Secret, error) {
	if u.KeyID != key.ID() || len(u.Sealed) < NonceBytes {
		return "", ErrCredentialUnreadable
	}
	plain, err := newGCM(key).Open(nil, u.Sealed[:NonceBytes], u.Sealed[NonceBytes:], linkAdditionalData(u.Hub, u.Link, u.Token))
	if err != nil {
		return "", ErrCredentialUnreadable
	}
	return Secret(plain), nil
}

// RevokedLink is a link the team hub refused, kept so the local hub can say
// which until the next link or unlink (design/specs/cli-link.md §2).
type RevokedLink struct {
	Hub       string
	Link      LinkName
	RevokedAt time.Time
}

// OutboxState is where a shared app's event is on its way to the team hub.
type OutboxState string

// The states of an outbox row.
const (
	OutboxWaiting OutboxState = "waiting"
	OutboxFailed  OutboxState = "failed"
)

// OutboxExpired is the reason of a row still waiting 72 hours after its
// event, as a delivery expires (ADR-0013 §5).
const OutboxExpired = "expired"

// OutboxItem is one event of a shared app on its way to the team hub.
type OutboxItem struct {
	Event EventRecord
	State OutboxState
	// Reason is set for a failed row: OutboxExpired, or the team hub's
	// problem code.
	Reason string
}

// UpstreamRequest is what the local hub's operator asks of its link: the
// body of PUT /api/v1/upstream (ADR-0035 §8).
type UpstreamRequest struct {
	// Hub is the team hub's origin.
	Hub string
	// Code is a link code, or empty to change only the shared apps.
	Code string
	// Apps are the local apps to share, sorted.
	Apps []AppID
}

// InvalidUpstreamRequestError reports a request the local hub can't act
// on. Nothing was sent to the team hub, so a code isn't spent.
type InvalidUpstreamRequestError struct {
	Problems []validate.Problem
}

func (e *InvalidUpstreamRequestError) Error() string {
	return "upstream request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrUpstreamRequestNotJSON is returned for a PUT /api/v1/upstream body
// that is not JSON. Errors that match it also match validate.ErrNotJSON.
var ErrUpstreamRequestNotJSON = errors.New("the upstream request is not JSON")

// ParseUpstreamRequest checks the body of PUT /api/v1/upstream against
// UpstreamRequest, and returns it with its apps sorted. It fails with an
// *InvalidUpstreamRequestError, or an error matching
// ErrUpstreamRequestNotJSON.
func ParseUpstreamRequest(doc []byte) (UpstreamRequest, error) {
	if err := validate.HubAPI("UpstreamRequest", doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return UpstreamRequest{}, &InvalidUpstreamRequestError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return UpstreamRequest{}, fmt.Errorf("%w: %w", ErrUpstreamRequestNotJSON, err)
		default:
			return UpstreamRequest{}, fmt.Errorf("check the upstream request: %w", err)
		}
	}
	var d struct {
		Hub  string   `json:"hub"`
		Code string   `json:"code"`
		Apps []string `json:"apps"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return UpstreamRequest{}, fmt.Errorf("decode the upstream request: %w", err)
	}
	req := UpstreamRequest{Hub: d.Hub, Code: d.Code, Apps: make([]AppID, len(d.Apps))}
	for i, app := range d.Apps {
		req.Apps[i] = AppID(app)
	}
	slices.Sort(req.Apps)
	return req, nil
}

// InvalidUpstreamHub is the *InvalidUpstreamRequestError of a team hub's
// address that isn't one, with message at /hub.
func InvalidUpstreamHub(message string) *InvalidUpstreamRequestError {
	return &InvalidUpstreamRequestError{Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/hub", Message: message}}}
}

// UpstreamHost is how people read a team hub's origin in a sentence: its
// host, with its port when it isn't the scheme's default
// (design/specs/cli-link.md §1). origin is canonical, as the local hub
// stores it.
func UpstreamHost(origin string) string {
	scheme, host, ok := strings.Cut(origin, "://")
	switch {
	case !ok:
		return origin
	case scheme == "https":
		return strings.TrimSuffix(host, ":443")
	case scheme == "http":
		return strings.TrimSuffix(host, ":80")
	default:
		return host
	}
}

// CheckShared checks the apps a request shares against the apps this hub
// has: each exists and is short enough to share. It fails with an
// *InvalidUpstreamRequestError pointing into /apps.
func CheckShared(apps []AppID, have []App) error {
	var problems []validate.Problem
	for i, app := range apps {
		at := fmt.Sprintf("/apps/%d", i)
		switch {
		case !slices.ContainsFunc(have, func(a App) bool { return a.ID == app }):
			problems = append(problems, validate.Problem{Code: validate.CodeSchema, At: at, Message: fmt.Sprintf("this hub has no app %q", app)})
		case CheckShareable(app) != nil:
			problems = append(problems, validate.Problem{
				Code: validate.CodeSchema, At: at,
				Message: fmt.Sprintf("%q is longer than %d characters, so its id on the team hub would pass 63", app, MaxSharedAppIDLength),
			})
		}
	}
	if problems != nil {
		return &InvalidUpstreamRequestError{Problems: problems}
	}
	return nil
}

// UpstreamExistsError reports a link request while this hub is linked to
// another team hub: it links to one at a time.
type UpstreamExistsError struct {
	Hub string
}

func (e *UpstreamExistsError) Error() string {
	return "this hub is already linked to " + e.Hub
}

// ErrNotLinked is returned when the shared apps change while this hub has
// no link: linking takes a code.
var ErrNotLinked = errors.New("this hub isn't linked to a team hub")

// UpstreamErrorCode says, for machines, why a link is reconnecting.
type UpstreamErrorCode string

// The causes of UpstreamError (design/specs/cli-link.md §2.1).
const (
	UpstreamUnreachable       UpstreamErrorCode = "unreachable"
	UpstreamCertificate       UpstreamErrorCode = "certificate"
	UpstreamTimeout           UpstreamErrorCode = "timeout"
	UpstreamServerError       UpstreamErrorCode = "server_error"
	UpstreamRestarting        UpstreamErrorCode = "restarting"
	UpstreamSessionUnanswered UpstreamErrorCode = "session_unanswered"
	UpstreamRefused           UpstreamErrorCode = "refused"
)

// UpstreamError is why a link is reconnecting: a code for machines, and
// Detail in design/specs/cli-link.md §2.1's words, naming the team hub by
// its host, so every client says the same thing.
type UpstreamError struct {
	Code   UpstreamErrorCode
	Detail string
}

// UpstreamUnreachableError is the UpstreamClient port's report that the
// team hub couldn't be reached: no connection, TLS, no answer in time or a
// 5xx. It is the error the link shows while it reconnects.
type UpstreamUnreachableError struct {
	Cause UpstreamError
	Err   error
}

func (e *UpstreamUnreachableError) Error() string { return e.Cause.Detail }

func (e *UpstreamUnreachableError) Unwrap() error { return e.Err }

// UpstreamProblemError is the UpstreamClient port's report of a problem the
// team hub answered: its status, code and detail, and Reason and
// RetryAfter when it sent them.
type UpstreamProblemError struct {
	// Hub is the team hub's origin, which the local hub's own answer names.
	Hub        string
	Status     int
	Code       string
	Detail     string
	Reason     string
	RetryAfter time.Duration
}

func (e *UpstreamProblemError) Error() string {
	return fmt.Sprintf("%s answered %d %s: %s", UpstreamHost(e.Hub), e.Status, e.Code, e.Detail)
}

// ErrUpstreamUnsupported is the UpstreamClient port's report that the team
// hub has no /api/v1/links: its koopla-hub is older than links.
var ErrUpstreamUnsupported = errors.New("the team hub is older than links")

// UpstreamState is the link's state as GET /api/v1/upstream reports it
// (ADR-0035 §8).
type UpstreamState string

// The states.
const (
	UpstreamUnlinked     UpstreamState = "unlinked"
	UpstreamLinked       UpstreamState = "linked"
	UpstreamReconnecting UpstreamState = "reconnecting"
)

// SharedApp is a shared app as the state reports it: its local id, its id
// on the team hub, whether it is online here and whether its session to
// the team hub is open.
type SharedApp struct {
	App     AppID
	As      AppID
	Online  bool
	Session bool
}

// UpstreamStatus is the link's state with what it reports. Since is when
// the state began, zero when never linked. Hub and Link are empty when
// unlinked, except after a revoke. Error and RetryAt are set only while
// reconnecting.
type UpstreamStatus struct {
	State   UpstreamState
	Since   time.Time
	Hub     string
	Link    LinkName
	Apps    []SharedApp
	Waiting int
	Failed  int
	Revoked bool
	Error   *UpstreamError
	RetryAt time.Time
}

// Unlinked is what DELETE /api/v1/upstream did (ADR-0035 §7): the link
// undone, with its apps by their ids on the team hub, how many waiting
// events it sent first or dropped with force, and whether the team hub
// revoked the token. Hub and Link are empty when there was no link.
type Unlinked struct {
	Hub     string
	Link    LinkName
	Apps    []AppID
	Sent    int
	Dropped int
	Forced  bool
	Revoked bool
}

// RelayNotDelivered is the JSON-RPC error code a local hub answers a team
// hub's call with when it didn't deliver it to its app: the action didn't
// run (ADR-0035 §5). It is the local hub's, as an app's, not a spec code.
const RelayNotDelivered = -32001

// RefusedNotShared is the reason a local hub gives the team hub for a call
// to an app it no longer shares. It is only ever in a relay's answer, never
// in a call record: the local hub doesn't make the call.
const RefusedNotShared RefusalReason = "not_shared"

// Message is the event as its app published it, the body a local hub
// forwards to the team hub: {"event", "payload"}, the payload as recorded.
func (r EventRecord) Message() ([]byte, error) {
	return json.Marshal(map[string]any{"event": r.Event, "payload": json.RawMessage(r.Payload)})
}

// RelayAnswer is the frame a local hub sends back on the team hub's session
// for a call it relayed to its app, from the record of the local call
// (ADR-0035 §5). send is false when the action may have run without an
// answer: a timeout, an interruption, or a bad response that wasn't JSON.
// The team hub then records its own timeout or interruption, and retries
// only an idempotent action.
func RelayAnswer(id CallID, rec CallRecord) (frame []byte, send bool) {
	switch rec.Outcome {
	case CallOK, CallAppError, CallOutputInvalid, CallBadResponse:
		// The app's body, exactly as received: the team hub checks it
		// against the same contract. A bad response without a JSON body
		// has none to send.
		return rec.Response, rec.Response != nil
	case CallRefused, CallInputInvalid, CallUnreachable:
		data := map[string]string{"outcome": string(rec.Outcome)}
		if rec.Reason != "" {
			data["reason"] = string(rec.Reason)
		}
		frame, err := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      string(id),
			"error":   map[string]any{"code": RelayNotDelivered, "message": "Not delivered by the linked hub", "data": data},
		})
		return frame, err == nil
	case CallTimeout, CallInterrupted:
		return nil, false
	default:
		return nil, false
	}
}
