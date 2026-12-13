package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Caller sends one attempt of a call to an app and returns its answer
// (ADR-0009 §4). transport/jsonrpc implements it for "http" apps,
// transport/mcp for "mcp" apps (ADR-0025 §6), and transport/websocket for
// "websocket" apps (ADR-0031 §6). to is the app's transport from its current
// manifest, with the bearer token the hub presents to a paired MCP server,
// which only transport/mcp sends (ADR-0030 §6).
//
// Send returns an Answer when the app answered with a JSON-RPC response to
// this call, whatever the response says. Otherwise it returns a
// *domain.UnreachableError, a *domain.BadResponseError, an error wrapping
// domain.ErrURLNotAllowed, or one wrapping domain.ErrNotServing for an app
// the caller may not call, such as a stdio MCP server the hub's MCP config
// doesn't declare; nothing was sent then. An error wrapping
// domain.ErrSessionClosed means the request was sent and its connection
// closed before the answer. Any error once ctx has ended
// counts as a timeout or an interruption, and any other error is a bug in
// the hub.
//
// The adapter checks the protocol; Calls checks the contract.
type Caller interface {
	Send(ctx context.Context, to domain.Endpoint, req domain.CallRequest) (domain.Answer, error)
}

// pruneLimit is how many records past retention each recorded attempt
// deletes (ADR-0009 §6).
const pruneLimit = 10

// errActionTimeout is the cause of a call context whose action's timeout
// passed, which tells a timeout from an interruption.
var errActionTimeout = errors.New("the action's timeout passed")

// Calls sends calls to apps' actions, checks them against the apps' current
// manifests, and records every attempt (ADR-0009 §2). It is safe for
// concurrent use.
type Calls struct {
	store     Store
	feed      *Feed
	callers   map[domain.TransportKind]Caller
	now       func() time.Time
	random    io.Reader
	randomMu  sync.Mutex
	log       *slog.Logger
	contracts *contracts
	// key opens the server credentials the hub presents (ADR-0030 §6).
	key domain.SealingKey
	// hooks reports an OAuth grant's access token a server refused
	// (ADR-0034 §9).
	hooks Hooks
	// retention is how long records are kept.
	retention func() time.Duration
}

// NewCalls returns Calls on store, sending through one caller per transport
// kind. feed gets TopicTokens when a call is a paired MCP app's token's use.
// now and random are as for NewAccess. log gets one line for each attempt
// that isn't ok, never with a body. key opens the bearer tokens and OAuth
// grants the hub presents to paired MCP servers. Of hooks, Calls uses
// Unauthorized: a paired MCP server that answers 401 to the access token of
// an OAuth grant gets it refreshed (ADR-0034 §9).
func NewCalls(store Store, feed *Feed, callers map[domain.TransportKind]Caller, now func() time.Time, random io.Reader,
	log *slog.Logger, key domain.SealingKey, hooks Hooks,
) *Calls {
	return &Calls{
		store:     store,
		feed:      feed,
		callers:   maps.Clone(callers),
		now:       now,
		random:    random,
		log:       log,
		contracts: newContracts(),
		key:       key,
		hooks:     hooks,
		retention: func() time.Duration { return domain.CallRetention },
	}
}

// SetRetention makes Calls keep call records for as long as keep says,
// asked on every write, in place of domain.CallRetention. cmd passes
// Settings.Retention before the hub serves (ADR-0038 §5).
func (c *Calls) SetRetention(keep func() time.Duration) { c.retention = keep }

// Call sends one attempt of a call and records it.
//
// who needs actions:call:<app>; otherwise Call fails with a
// *domain.ForbiddenError and records nothing. A request no caller should
// build, such as an attempt below 1 or params that aren't JSON, fails with
// an error matching domain.ErrInvalidCallRequest. Any other error means the
// hub failed, as in its store. Every error returned before the request went
// out also matches domain.ErrNotSent: then the app saw nothing
// (ADR-0013 §7).
//
// Every way the app or the call can fail is an outcome in the returned
// record, never an error: callers branch on record.Outcome. The input is
// checked before sending, so an invalid one never reaches the app.
//
// Recording the attempt marks the app seen when it answered, and unreached
// when the attempt was unreachable or timed out (ADR-0013 §5).
func (c *Calls) Call(ctx context.Context, who domain.Principal, req domain.CallRequest) (domain.CallRecord, error) {
	if err := who.Require(domain.ActionsCall(req.App)); err != nil {
		return domain.CallRecord{}, notSent(err)
	}
	if err := checkRequest(req); err != nil {
		return domain.CallRecord{}, notSent(err)
	}
	if req.ID == "" {
		id, err := c.newID()
		if err != nil {
			return domain.CallRecord{}, notSent(err)
		}
		req.ID = id
	}
	rec := domain.CallRecord{
		ID:        req.ID,
		Attempt:   req.Meta.Attempt,
		App:       req.App,
		Action:    req.Action,
		Rule:      req.Meta.Rule,
		Event:     req.Meta.Event,
		StartedAt: c.now(),
		Params:    req.Params,
	}

	t, err := c.target(ctx, req.App, req.Pinned, rec.StartedAt)
	if err != nil {
		return domain.CallRecord{}, notSent(err)
	}
	if err := c.attempt(ctx, t, req, &rec); err != nil {
		return domain.CallRecord{}, err
	}
	// The app may have run the action even if ctx ended, so record anyway.
	if err := c.record(context.WithoutCancel(ctx), rec, t.manifest.Transport); err != nil {
		if !rec.Outcome.Attempted() {
			err = notSent(err)
		}
		return domain.CallRecord{}, err
	}
	if rec.Outcome != domain.CallOK {
		c.log.Warn("a call to an app did not succeed", "id", rec.ID, "attempt", rec.Attempt,
			"app", rec.App, "action", rec.Action, "outcome", rec.Outcome, "reason", rec.Reason)
	}
	return rec, nil
}

// notSent marks an error returned before the request went out.
func notSent(err error) error {
	return fmt.Errorf("%w: %w", domain.ErrNotSent, err)
}

func checkRequest(req domain.CallRequest) error {
	switch {
	case req.Meta.Attempt < 1:
		return fmt.Errorf("%w: attempt %d is below 1", domain.ErrInvalidCallRequest, req.Meta.Attempt)
	case req.ID == "" && req.Meta.Attempt != 1:
		return fmt.Errorf("%w: attempt %d needs the call's id", domain.ErrInvalidCallRequest, req.Meta.Attempt)
	case req.App == "" || req.Action == "":
		return fmt.Errorf("%w: it names no app or no action", domain.ErrInvalidCallRequest)
	case !json.Valid(req.Params):
		return fmt.Errorf("%w: its params are not JSON", domain.ErrInvalidCallRequest)
	}
	return nil
}

func (c *Calls) newID() (domain.CallID, error) {
	c.randomMu.Lock()
	defer c.randomMu.Unlock()
	var b [domain.CallIDBytes]byte
	if _, err := io.ReadFull(c.random, b[:]); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return domain.NewCallID(b), nil
}

// target is what Call reads about the app before it sends.
type target struct {
	found    bool
	manifest domain.ManifestRecord // the current version
	// pinned is the version the input is checked against when the rule is
	// pinned to one (ADR-0022 §5), and nil otherwise.
	pinned  *domain.ManifestRecord
	serving bool
	// credential is what the hub presents to a paired MCP server, read in
	// the View that read the tokens, so a revoke and its deleted
	// credential are seen together (ADR-0030 §6).
	credential *domain.SealedCredential
}

func (c *Calls) target(ctx context.Context, app domain.AppID, pinned domain.Version, now time.Time) (target, error) {
	var t target
	err := c.store.View(ctx, func(tx ReadTx) error {
		a, err := tx.App(ctx, app)
		var notFound *domain.NotFoundError
		switch {
		case errors.As(err, &notFound):
			return nil
		case err != nil:
			return err
		}
		t.found = true
		if t.manifest, err = tx.Manifest(ctx, app, a.Current.String()); err != nil {
			return err
		}
		if pinned.String() != "" {
			m, err := tx.Manifest(ctx, app, pinned.String())
			if err != nil {
				return err
			}
			t.pinned = &m
		}
		tokens, err := tx.AppTokens(ctx, app)
		if err != nil {
			return err
		}
		t.serving = domain.CanReceiveCalls(t.manifest.Transport, tokens, now)
		t.credential, err = presentable(ctx, tx, t.manifest.Transport, tokens, now)
		return err
	})
	return t, err
}

// attempt refuses, checks and sends the call, and fills in rec's outcome.
// It returns an error only when the hub failed, matching domain.ErrNotSent
// when that was before sending.
func (c *Calls) attempt(ctx context.Context, t target, req domain.CallRequest, rec *domain.CallRecord) error {
	if !t.found {
		refuse(rec, domain.RefusedAppNotFound)
		return nil
	}
	rec.Version = t.manifest.Version
	caller, hasCaller := c.callers[t.manifest.Transport.Kind]
	action, hasAction := t.manifest.Action(req.Action)
	switch {
	case !t.serving:
		refuse(rec, domain.RefusedNotServing)
		return nil
	case !hasCaller:
		refuse(rec, domain.RefusedTransportUnsupported)
		return nil
	case !hasAction:
		refuse(rec, domain.RefusedActionNotFound)
		return nil
	}

	contract, err := c.contracts.get(t.manifest.Manifest)
	if err != nil {
		return notSent(err)
	}
	// A pinned rule's input is checked against the pinned version; the
	// output still against the current one (ADR-0022 §5).
	input := contract
	if t.pinned != nil {
		rec.Pinned = t.pinned.Version
		if input, err = c.contracts.get(t.pinned.Manifest); err != nil {
			return notSent(err)
		}
	}
	invalid, err := broken(input.CheckInput(req.Action, req.Params))
	if err != nil {
		return notSent(err)
	}
	if invalid != nil {
		rec.Outcome, rec.Problems = domain.CallInputInvalid, invalid.Problems
		return nil
	}

	callCtx, cancel := context.WithTimeoutCause(ctx, action.Timeout, errActionTimeout)
	defer cancel()
	sent := c.now()
	answer, err := caller.Send(callCtx, endpoint(c.key, t.manifest.Transport, t.credential), req)
	rec.Duration = max(0, c.now().Sub(sent)).Truncate(time.Millisecond)
	if err != nil {
		if err := failed(callCtx, err, rec); err != nil {
			return err
		}
		if token := oauthToken(t.credential); token != "" && rec.Unauthorized() {
			c.hooks.unauthorized(token)
		}
		return nil
	}

	rec.HTTPStatus, rec.Response = answer.HTTPStatus, answer.Body
	if answer.Error != nil {
		rec.Outcome, rec.ErrorCode = domain.CallAppError, answer.Error.Code
		return nil
	}
	invalid, err = broken(contract.CheckOutput(req.Action, answer.Result))
	if err != nil {
		return err
	}
	rec.Outcome = domain.CallOK
	if invalid != nil {
		rec.Outcome, rec.Problems = domain.CallOutputInvalid, invalid.Problems
	}
	return nil
}

// refuse marks the attempt refused. Nothing was sent, so it has no
// duration, as the store keeps it.
func refuse(rec *domain.CallRecord, reason domain.RefusalReason) {
	rec.Outcome, rec.Reason, rec.Duration = domain.CallRefused, reason, 0
}

// broken sorts the result of a contract check: the value broke the schema,
// or the check could not run, which is the hub's failure.
func broken(err error) (*domain.InvalidPayloadError, error) {
	var invalid *domain.InvalidPayloadError
	switch {
	case err == nil:
		return nil, nil
	case errors.As(err, &invalid):
		return invalid, nil
	default:
		return nil, err
	}
}

// failed maps a Caller's error to the attempt's outcome (ADR-0009 §4).
func failed(callCtx context.Context, err error, rec *domain.CallRecord) error {
	var (
		unreachable *domain.UnreachableError
		bad         *domain.BadResponseError
	)
	rec.Detail = err.Error()
	switch {
	case errors.Is(err, domain.ErrSessionClosed) && callCtx.Err() == nil:
		// The app may have run it. Interrupted isn't unreached: the
		// session's close already holds the app's calls (ADR-0031 §4).
		rec.Outcome, rec.Detail = domain.CallInterrupted, domain.ErrSessionClosed.Error()
	case callCtx.Err() != nil:
		rec.Outcome = domain.CallInterrupted
		if errors.Is(context.Cause(callCtx), errActionTimeout) {
			rec.Outcome = domain.CallTimeout
		}
	case errors.Is(err, domain.ErrURLNotAllowed):
		refuse(rec, domain.RefusedURLNotAllowed)
	case errors.Is(err, domain.ErrNotServing):
		refuse(rec, domain.RefusedNotServing)
	case errors.As(err, &unreachable):
		rec.Outcome, rec.HTTPStatus = domain.CallUnreachable, unreachable.HTTPStatus
	case errors.As(err, &bad):
		// Problems say what is wrong when there are any, so Detail
		// doesn't repeat them.
		rec.Outcome, rec.HTTPStatus, rec.Problems, rec.Response = domain.CallBadResponse, bad.HTTPStatus, bad.Problems, bad.Body
		rec.Detail = bad.Reason
	default:
		return fmt.Errorf("send call %s to %s: %w", rec.ID, rec.App, err)
	}
	return nil
}

// record adds the attempt's record, deletes up to pruneLimit records past
// retention, and marks the app as seen when it answered, or unreached at
// the attempt's start when it didn't reach the app (ADR-0013 §5). It reads
// the app again, and moves each time only forward, so it never undoes a
// publish or a heartbeat made during the call. An attempt sent to a paired
// MCP app, which to says, is also its serving token's use (ADR-0025 §7).
func (c *Calls) record(ctx context.Context, rec domain.CallRecord, to domain.Transport) error {
	now := c.now()
	used, notified := false, false
	var notification domain.NotificationID
	if rec.Rule != "" && rec.Outcome.Failed() {
		var b [domain.EventRandomBytes]byte
		c.randomMu.Lock()
		_, err := io.ReadFull(c.random, b[:])
		c.randomMu.Unlock()
		if err != nil {
			return fmt.Errorf("read random bytes: %w", err)
		}
		notification = domain.NewNotificationID(now, b)
	}
	err := c.store.Update(ctx, func(tx Tx) error {
		used, notified = false, false
		if err := tx.AddCallRecord(ctx, rec); err != nil {
			return err
		}
		if err := tx.DeleteCallRecords(ctx, now.Add(-c.retention()), pruneLimit); err != nil {
			return err
		}
		if notification != "" {
			var err error
			if notified, err = notifyFailing(ctx, tx, rec, notification, now); err != nil {
				return err
			}
		}
		if rec.Outcome.Attempted() {
			var err error
			if used, err = useServeTokens(ctx, tx, rec.App, to, now); err != nil {
				return err
			}
		}
		return markSeen(ctx, tx, rec, now)
	})
	if err == nil && used {
		c.feed.Publish(TopicTokens)
	}
	if err == nil && notified {
		c.feed.Publish(TopicNotifications)
	}
	return err
}

// markSeen moves the app's LastSeen when the attempt was answered, or its
// UnreachedAt when it didn't reach the app, each only forward.
func markSeen(ctx context.Context, tx Tx, rec domain.CallRecord, now time.Time) error {
	if !rec.Outcome.Answered() && !rec.Outcome.Unreached() {
		return nil
	}
	app, err := tx.App(ctx, rec.App)
	if err != nil {
		return err
	}
	switch {
	case rec.Outcome.Answered() && now.After(app.LastSeen):
		app.LastSeen = now
	case rec.Outcome.Unreached() && rec.StartedAt.After(app.UnreachedAt):
		app.UnreachedAt = rec.StartedAt
	default:
		return nil
	}
	return tx.PutApp(ctx, app)
}

// contracts keeps compiled contracts by digest. A digest names one document
// forever, so an entry is never stale. It holds each app's current version
// and the earlier ones pins and comparisons use (ADR-0022 §3, §5), and
// starts over once it holds maxContracts.
type contracts struct {
	mu       sync.Mutex
	byDigest map[string]*domain.Contract
	compile  func(domain.Manifest) (*domain.Contract, error)
}

// maxContracts bounds the cache: compiled schemas are kept for the apps'
// current versions and a few earlier ones.
const maxContracts = 256

func newContracts() *contracts {
	return &contracts{byDigest: map[string]*domain.Contract{}, compile: domain.NewContract}
}

// get returns the contract of m, compiling it outside the lock when the
// cache doesn't hold it.
func (c *contracts) get(m domain.Manifest) (*domain.Contract, error) {
	c.mu.Lock()
	cached, ok := c.byDigest[m.Digest]
	c.mu.Unlock()
	if ok {
		return cached, nil
	}
	compiled, err := c.compile(m)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if len(c.byDigest) >= maxContracts {
		clear(c.byDigest)
	}
	c.byDigest[m.Digest] = compiled
	c.mu.Unlock()
	return compiled, nil
}

// notifyFailing stores a rule_failing notification when the attempt just
// recorded takes its rule above the threshold, and the rule hasn't been
// reported in the last hour (ADR-0038 §6). It reports whether it did.
func notifyFailing(ctx context.Context, tx Tx, rec domain.CallRecord, id domain.NotificationID, now time.Time) (bool, error) {
	rule := domain.RuleID(rec.Rule)
	failures, err := tx.FailedCalls(ctx, rule, now.Add(-domain.FailingWindow))
	if err != nil || failures <= domain.FailingThreshold {
		return false, err
	}
	last, err := tx.LastRuleNotification(ctx, rule)
	if err != nil || !domain.IsFailing(failures, last, now) {
		return false, err
	}
	n := domain.NewRuleFailing(id, now, domain.RuleFailingData{
		Rule: rule, Failures: failures, App: rec.App, Action: rec.Action, Outcome: rec.Outcome,
	})
	return true, recordNotification(ctx, tx, n)
}
