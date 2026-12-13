package core

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math/rand/v2"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The local hub's side of a link (ADR-0035 §5, §7, §8): Upstream links this
// hub to one team hub, publishes its shared apps' contracts there, forwards
// their events through the outbox, keeps a session open on the team hub
// for each shared app that is online here, and relays the calls that come
// down those sessions to the local apps.

// UpstreamClient is the port to the team hub, which transport/upstream
// implements. Every method fails with a *domain.UpstreamUnreachableError
// when the team hub couldn't be reached or answered a 5xx, and with a
// *domain.UpstreamProblemError for any other problem it answered.
type UpstreamClient interface {
	// Link exchanges a link code at hub (POST /api/v1/links). It fails with
	// domain.ErrUpstreamUnsupported when hub has no such route.
	Link(ctx context.Context, hub, code string) (UpstreamCredential, error)
	// Publish publishes a linked manifest with the link's secret.
	Publish(ctx context.Context, hub string, secret domain.Secret, manifest []byte) error
	// Forward publishes a shared app's event under its linked id, with key
	// as its Idempotency-Key.
	Forward(ctx context.Context, hub string, secret domain.Secret, app domain.AppID, message []byte, key string) error
	// Revoke revokes the link with its own secret (DELETE
	// /api/v1/links/{name}).
	Revoke(ctx context.Context, hub string, secret domain.Secret, link domain.LinkName) error
	// Open opens a session for the linked app, as a websocket app does
	// (ADR-0031). Each call frame on it goes to relay, and relay's frame
	// goes back when it says to send it.
	Open(ctx context.Context, hub string, secret domain.Secret, app domain.AppID, relay Relay) (UpstreamSession, error)
}

// UpstreamCredential is what exchanging a link code gives: the link's
// secret, its name and the token's id on the team hub.
type UpstreamCredential struct {
	Secret domain.Secret
	Link   domain.LinkName
	Token  domain.TokenID
}

// Relay answers a call the team hub sent on a session: the frame to send
// back, and whether to send one (domain.RelayAnswer).
type Relay func(ctx context.Context, req domain.CallRequest) (frame []byte, send bool)

// UpstreamSession is a session open on the team hub.
type UpstreamSession interface {
	// Done is closed once the session has ended.
	Done() <-chan struct{}
	// Err says why it ended, once Done is closed: nil after Close, a
	// *domain.UpstreamUnreachableError when it dropped or the team hub
	// closed it to restart, and a *domain.UpstreamProblemError with status
	// 401 for 4001 or 403 for 4003.
	Err() error
	// Close waits for the calls relayed on the session to be answered, up
	// to ctx, then closes it with 1000.
	Close(ctx context.Context)
}

// The limits of ADR-0035 §5 and §7.
const (
	// UpstreamCheckEvery is how often Run checks the sessions against the
	// local apps' presence, besides on the apps topic.
	UpstreamCheckEvery = 5 * time.Second
	// UnlinkDrain is how long unlinking sends waiting events for.
	UnlinkDrain = 30 * time.Second
	// OutboxExpiry is how long an event may wait in the outbox.
	OutboxExpiry = 72 * time.Hour
	// outboxBatch is how many waiting rows the forwarder reads at a time.
	outboxBatch = 50
	// The reconnect backoff: 1 s doubling to 60 s, times a random 0.5 to 1.
	upstreamBackoffFirst   = time.Second
	upstreamBackoffLongest = 60 * time.Second
)

// UpstreamOptions configure an Upstream.
type UpstreamOptions struct {
	Store  Store
	Calls  *Calls
	Feed   *Feed
	Client UpstreamClient
	// Key seals the link's secret (ADR-0030 §3).
	Key    domain.SealingKey
	Now    func() time.Time
	Random io.Reader
	Log    *slog.Logger
	// Jitter returns the backoff's random factor in [0.5, 1). Nil draws it.
	Jitter func() float64
}

// Upstream is this hub's link to a team hub. Only a hub started with --home
// has one (ADR-0035 §8). Its use cases are the operator's; Run does the
// link's work until its context ends.
type Upstream struct {
	store  Store
	calls  *Calls
	client UpstreamClient
	key    domain.SealingKey
	now    func() time.Time
	random io.Reader
	log    *slog.Logger
	jitter func() float64

	wake chan struct{}
	apps <-chan struct{}

	// work is held by each pass of Run and by Unlink, so they never send to
	// the team hub at the same time.
	work sync.Mutex

	mu sync.Mutex
	// token is the link token the sessions and published contracts are
	// for; another one starts them over.
	token     domain.TokenID
	sessions  map[domain.AppID]UpstreamSession
	published map[domain.AppID]string
	// reached is true once a pass succeeded with the current token.
	reached bool
	lastErr *domain.UpstreamError
	retryAt time.Time
	backoff time.Duration
	state   domain.UpstreamState
	since   time.Time
}

// NewUpstream returns an Upstream.
func NewUpstream(opts UpstreamOptions) *Upstream {
	u := &Upstream{
		store: opts.Store, calls: opts.Calls, client: opts.Client, key: opts.Key, now: opts.Now,
		random: opts.Random, log: opts.Log, jitter: opts.Jitter,
		wake: make(chan struct{}, 1), apps: opts.Feed.Notify(TopicApps),
		sessions: map[domain.AppID]UpstreamSession{}, published: map[domain.AppID]string{},
	}
	if u.jitter == nil {
		u.jitter = func() float64 { return 0.5 + rand.Float64()/2 } //nolint:gosec // G404: a backoff's jitter needs no secret randomness
	}
	if u.log == nil {
		u.log = slog.Default()
	}
	return u
}

// Notify wakes Run: a shared app published an event or a new version.
func (u *Upstream) Notify() {
	select {
	case u.wake <- struct{}{}:
	default:
	}
}

// State returns the link's state (ADR-0035 §8).
func (u *Upstream) State(ctx context.Context, who domain.Principal) (domain.UpstreamStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return domain.UpstreamStatus{}, err
	}
	return u.status(ctx)
}

// status reads the stored link and adds what Run knows.
func (u *Upstream) status(ctx context.Context) (domain.UpstreamStatus, error) {
	var (
		out     domain.UpstreamStatus
		link    domain.UpstreamLink
		linked  bool
		revoked domain.RevokedLink
		shared  []domain.AppID
		apps    []domain.App
	)
	err := u.store.View(ctx, func(tx ReadTx) error {
		var err error
		if link, linked, err = tx.Upstream(ctx); err != nil || !linked {
			if err == nil {
				var ok bool
				revoked, ok, err = tx.RevokedUpstream(ctx)
				out.Revoked = ok
			}
			return err
		}
		if shared, err = tx.SharedApps(ctx); err != nil {
			return err
		}
		if apps, err = tx.Apps(ctx); err != nil {
			return err
		}
		out.Waiting, out.Failed, err = tx.OutboxCounts(ctx)
		return err
	})
	if err != nil {
		return domain.UpstreamStatus{}, err
	}
	if !linked {
		out.State, out.Apps = domain.UpstreamUnlinked, []domain.SharedApp{}
		if out.Revoked {
			// Kept until the next link or unlink, so clients can say which
			// link the team hub revoked (design/specs/cli-link.md §2).
			out.Hub, out.Link, out.Since = revoked.Hub, revoked.Link, revoked.RevokedAt
		}
		return out, nil
	}
	now := u.now()
	u.mu.Lock()
	defer u.mu.Unlock()
	out.Hub, out.Link = link.Hub, link.Link
	out.Apps = u.sharedApps(link, shared, apps, now)
	out.State = u.settle(link, out.Apps, now)
	out.Since = u.since
	if out.State == domain.UpstreamReconnecting {
		out.Error, out.RetryAt = u.lastErr, u.retryAt
	}
	return out, nil
}

// sharedApps is each shared app with its presence here and its session.
// u.mu is held.
func (u *Upstream) sharedApps(link domain.UpstreamLink, shared []domain.AppID, apps []domain.App, now time.Time) []domain.SharedApp {
	out := make([]domain.SharedApp, 0, len(shared))
	for _, id := range shared {
		a := domain.SharedApp{App: id, As: link.Link.App(id)}
		if i := slices.IndexFunc(apps, func(x domain.App) bool { return x.ID == id }); i >= 0 {
			a.Online = apps[i].Online(now)
		}
		if s, ok := u.sessions[id]; ok && link.Token == u.token {
			select {
			case <-s.Done():
			default:
				a.Session = true
			}
		}
		out = append(out, a)
	}
	return out
}

// settle works out the state of a stored link from what Run knows, and
// moves since when it changed. u.mu is held.
func (u *Upstream) settle(link domain.UpstreamLink, apps []domain.SharedApp, now time.Time) domain.UpstreamState {
	state := domain.UpstreamLinked
	if !u.reached || u.lastErr != nil || link.Token != u.token ||
		slices.ContainsFunc(apps, func(a domain.SharedApp) bool { return a.Online && !a.Session }) {
		state = domain.UpstreamReconnecting
	}
	if state != u.state || u.since.IsZero() {
		u.state, u.since = state, now
	}
	return state
}

// Set links this hub to a team hub, or changes which apps it shares
// (ADR-0035 §8). With a code, it exchanges the code at req.Hub and stores
// the link's secret sealed, which gives a link to the same team hub a new
// token. Without, it changes only the shared apps, and fails with
// domain.ErrNotLinked when there is no link. It answers the state.
//
// It fails with a *domain.InvalidUpstreamRequestError before sending
// anything, so a code isn't spent; a *domain.UpstreamExistsError while
// linked to another team hub; and with the client's errors from the
// exchange.
func (u *Upstream) Set(ctx context.Context, who domain.Principal, req domain.UpstreamRequest) (domain.UpstreamStatus, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return domain.UpstreamStatus{}, err
	}
	hub, err := parseUpstreamHub(req.Hub)
	if err != nil {
		return domain.UpstreamStatus{}, err
	}
	req.Hub = hub
	err = u.store.View(ctx, func(tx ReadTx) error {
		link, linked, err := tx.Upstream(ctx)
		switch {
		case err != nil:
			return err
		case linked && link.Hub != hub:
			return &domain.UpstreamExistsError{Hub: link.Hub}
		case !linked && req.Code == "":
			return domain.ErrNotLinked
		}
		apps, err := tx.Apps(ctx)
		if err != nil {
			return err
		}
		return domain.CheckShared(req.Apps, apps)
	})
	if err != nil {
		return domain.UpstreamStatus{}, err
	}

	var sealed domain.UpstreamLink
	if req.Code != "" {
		cred, err := u.client.Link(ctx, hub, req.Code)
		if err != nil {
			return domain.UpstreamStatus{}, err
		}
		var nonce [domain.NonceBytes]byte
		if _, err := io.ReadFull(u.random, nonce[:]); err != nil {
			return domain.UpstreamStatus{}, err
		}
		sealed = domain.SealLink(u.key, nonce, hub, cred.Link, cred.Token, cred.Secret, u.now())
	}
	err = u.store.Update(ctx, func(tx Tx) error {
		if req.Code != "" {
			link, linked, err := tx.Upstream(ctx)
			if err != nil {
				return err
			}
			// Another request linked elsewhere since the check.
			if linked && link.Hub != hub {
				return &domain.UpstreamExistsError{Hub: link.Hub}
			}
			if err := tx.PutUpstream(ctx, sealed); err != nil {
				return err
			}
			if err := tx.DeleteRevokedUpstream(ctx); err != nil {
				return err
			}
		} else if _, linked, err := tx.Upstream(ctx); err != nil || !linked {
			if err == nil {
				err = domain.ErrNotLinked
			}
			return err
		}
		return tx.SetSharedApps(ctx, req.Apps)
	})
	if err != nil {
		return domain.UpstreamStatus{}, err
	}
	if req.Code != "" {
		// A new token: the first pass with it is a reconnect.
		u.mu.Lock()
		u.lastErr, u.retryAt, u.backoff = nil, time.Time{}, 0
		u.mu.Unlock()
	}
	u.Notify()
	return u.status(ctx)
}

// Unlink undoes the link, leaving both hubs working on their own (ADR-0035
// §7): it stops sharing, sends the waiting events for up to UnlinkDrain,
// closes the sessions once their relayed calls are answered, revokes the
// link with its own token, and deletes it. With force, it drops the waiting
// events and doesn't reach the team hub, whose token stays active.
//
// Without force, it fails with a *domain.UpstreamUnreachableError when the
// team hub can't be reached, and the link stays as it was. A link the team
// hub had already revoked unlinks with Revoked false.
func (u *Upstream) Unlink(ctx context.Context, who domain.Principal, force bool) (domain.Unlinked, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return domain.Unlinked{}, err
	}
	u.work.Lock()
	defer u.work.Unlock()

	var (
		link   domain.UpstreamLink
		linked bool
		shared []domain.AppID
	)
	err := u.store.View(ctx, func(tx ReadTx) error {
		var err error
		if link, linked, err = tx.Upstream(ctx); err != nil || !linked {
			return err
		}
		shared, err = tx.SharedApps(ctx)
		return err
	})
	if err != nil {
		return domain.Unlinked{}, err
	}
	if !linked {
		// Nothing to undo; a revoked link is forgotten.
		err := u.store.Update(ctx, func(tx Tx) error { return tx.DeleteRevokedUpstream(ctx) })
		return domain.Unlinked{Apps: []domain.AppID{}}, err
	}
	out := domain.Unlinked{Hub: link.Hub, Link: link.Link, Apps: make([]domain.AppID, len(shared)), Forced: force}
	for i, app := range shared {
		out.Apps[i] = link.Link.App(app)
	}
	if force {
		u.closeSessions(ctx)
	} else if err := u.leave(ctx, link, shared, &out); err != nil {
		return domain.Unlinked{}, err
	}
	// 5. Forget the link: the secret, the shared apps and the outbox.
	err = u.store.Update(ctx, func(tx Tx) error {
		dropped, err := tx.DropWaitingOutbox(ctx)
		if err != nil {
			return err
		}
		out.Dropped = dropped
		if err := tx.DeleteRevokedUpstream(ctx); err != nil {
			return err
		}
		return tx.DeleteUpstream(ctx)
	})
	if err != nil {
		return domain.Unlinked{}, err
	}
	u.forget()
	return out, nil
}

// leave is Unlink's steps 1 to 4, which reach the team hub. When it can't
// be reached, it shares the apps again and fails: the link stays as it was.
// A token the team hub had already revoked leaves nothing to tell it.
func (u *Upstream) leave(ctx context.Context, link domain.UpstreamLink, shared []domain.AppID, out *domain.Unlinked) error {
	secret, err := link.Open(u.key)
	if err != nil {
		return err
	}
	// 1. Stop sharing, so no new rows are added.
	if err := u.store.Update(ctx, func(tx Tx) error { return tx.SetSharedApps(ctx, nil) }); err != nil {
		return err
	}
	restore := func(cause error) error {
		err := u.store.Update(context.WithoutCancel(ctx), func(tx Tx) error { return tx.SetSharedApps(ctx, shared) })
		u.Notify()
		return errors.Join(cause, err)
	}
	// 2. Send the waiting rows, for up to UnlinkDrain.
	drain, cancel := context.WithTimeout(ctx, UnlinkDrain)
	out.Sent, err = u.forward(drain, link, secret)
	cancel()
	switch {
	case revoked(err):
		u.closeSessions(ctx)
		return nil
	case err != nil && (ctx.Err() != nil || !errors.Is(err, context.DeadlineExceeded)):
		return restore(err)
	}
	// 3. Close the sessions once their relayed calls are answered.
	u.closeSessions(ctx)
	// 4. Revoke the link on the team hub.
	switch err := u.client.Revoke(ctx, link.Hub, secret, link.Link); {
	case err == nil:
		out.Revoked = true
	case !revoked(err):
		return restore(err)
	}
	return nil
}

// revoked reports whether err is the team hub refusing the link's token.
func revoked(err error) bool {
	var problem *domain.UpstreamProblemError
	return errors.As(err, &problem) && problem.Status == 401
}

// Run does the link's work until ctx ends (ADR-0035 §5, §7): after each
// wake, each change to the apps and every UpstreamCheckEvery, it publishes
// the shared apps' contracts, opens and closes their sessions, and sends
// the outbox, in that order. When the team hub can't be reached it tries
// again with backoff; when it refuses the link's token, it forgets the link
// and keeps who revoked it. On return every session is closed, once its
// relayed calls are answered.
func (u *Upstream) Run(ctx context.Context) {
	ticker := time.NewTicker(UpstreamCheckEvery)
	defer ticker.Stop()
	retry := time.NewTimer(time.Hour)
	retry.Stop()
	defer retry.Stop()
	defer u.closeSessions(context.WithoutCancel(ctx))
	for {
		if wait := u.Pass(ctx); wait > 0 {
			retry.Reset(wait)
		}
		select {
		case <-ctx.Done():
			return
		case <-u.wake:
		case <-u.apps:
		case <-ticker.C:
		case <-retry.C:
		}
	}
}

// Pass runs one round of Run's work, and returns how long to wait before
// trying again after a failure, or 0. While backing off it does nothing
// and returns what is left of the wait.
func (u *Upstream) Pass(ctx context.Context) time.Duration {
	u.work.Lock()
	defer u.work.Unlock()
	u.mu.Lock()
	wait := u.retryAt.Sub(u.now())
	backingOff := !u.retryAt.IsZero() && wait > 0
	u.mu.Unlock()
	if backingOff {
		return wait
	}
	err := u.pass(ctx)
	switch {
	case err == nil:
		return 0
	case ctx.Err() != nil:
		return 0
	case revoked(err):
		u.revoked(ctx)
		return 0
	}
	return u.failed(err)
}

// pass is one round. It returns the first failure that stops it.
func (u *Upstream) pass(ctx context.Context) error {
	var (
		link   domain.UpstreamLink
		linked bool
		shared []domain.AppID
		apps   []domain.App
	)
	err := u.store.View(ctx, func(tx ReadTx) error {
		var err error
		if link, linked, err = tx.Upstream(ctx); err != nil || !linked {
			return err
		}
		if shared, err = tx.SharedApps(ctx); err != nil {
			return err
		}
		apps, err = tx.Apps(ctx)
		return err
	})
	if err != nil || !linked {
		if err == nil {
			u.closeSessions(ctx)
			u.forget()
		}
		return err
	}
	secret, err := link.Open(u.key)
	if err != nil {
		return &domain.UpstreamUnreachableError{Cause: domain.UpstreamError{
			Code: domain.UpstreamRefused, Detail: "The link's token was sealed with another sealing key: link again with a new code",
		}, Err: err}
	}
	if u.newToken(link.Token) {
		// The sessions and contracts were for another token.
		u.closeSessions(ctx)
	}
	if err := u.ended(); err != nil {
		return err
	}
	if err := u.publishContracts(ctx, link, secret, shared, apps); err != nil {
		return err
	}
	if err := u.syncSessions(ctx, link, secret, shared, apps); err != nil {
		return err
	}
	if _, err := u.forward(ctx, link, secret); err != nil {
		return err
	}
	u.mu.Lock()
	u.reached, u.lastErr, u.retryAt, u.backoff = true, nil, time.Time{}, 0
	u.mu.Unlock()
	return nil
}

// newToken starts over when token isn't the one the sessions are for.
func (u *Upstream) newToken(token domain.TokenID) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.token == token {
		return false
	}
	u.token, u.reached, u.published = token, false, map[domain.AppID]string{}
	return true
}

// ended forgets the sessions that ended, and returns why the first of them
// did, unless it was closed here. A 4003 makes the next pass publish the
// app's contract again.
func (u *Upstream) ended() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	var first error
	for app, s := range u.sessions {
		select {
		case <-s.Done():
		default:
			continue
		}
		delete(u.sessions, app)
		err := s.Err()
		var problem *domain.UpstreamProblemError
		if errors.As(err, &problem) && problem.Status == 403 {
			delete(u.published, app)
			err = nil
		}
		if first == nil {
			first = err
		}
	}
	return first
}

// publishContracts publishes each shared app's linked manifest that the
// team hub hasn't got with this token yet.
func (u *Upstream) publishContracts(ctx context.Context, link domain.UpstreamLink, secret domain.Secret, shared []domain.AppID, apps []domain.App) error {
	for _, id := range shared {
		i := slices.IndexFunc(apps, func(a domain.App) bool { return a.ID == id })
		if i < 0 {
			continue
		}
		current := apps[i].Current
		u.mu.Lock()
		done := u.published[id] == current.String()
		u.mu.Unlock()
		if done {
			continue
		}
		if err := u.publish(ctx, link, secret, id, current); err != nil {
			return err
		}
	}
	return nil
}

func (u *Upstream) publish(ctx context.Context, link domain.UpstreamLink, secret domain.Secret, id domain.AppID, version domain.Version) error {
	var local domain.ManifestRecord
	err := u.store.View(ctx, func(tx ReadTx) error {
		var err error
		local, err = tx.Manifest(ctx, id, version.String())
		return err
	})
	if err != nil {
		return err
	}
	linked, err := domain.LinkedManifest(local.Manifest, link.Link)
	if err != nil {
		return err
	}
	if err := u.client.Publish(ctx, link.Hub, secret, linked.Document); err != nil {
		return err
	}
	u.mu.Lock()
	u.published[id] = version.String()
	u.mu.Unlock()
	return nil
}

// syncSessions holds one session for each shared app online here, and
// closes the others with 1000 (ADR-0035 §5).
func (u *Upstream) syncSessions(ctx context.Context, link domain.UpstreamLink, secret domain.Secret, shared []domain.AppID, apps []domain.App) error {
	now := u.now()
	want := map[domain.AppID]bool{}
	for _, a := range apps {
		if slices.Contains(shared, a.ID) && a.Online(now) {
			want[a.ID] = true
		}
	}
	u.mu.Lock()
	var closing []UpstreamSession
	for app, s := range u.sessions {
		if !want[app] {
			closing = append(closing, s)
			delete(u.sessions, app)
		}
	}
	var opening []domain.AppID
	for app := range want {
		if _, ok := u.sessions[app]; !ok {
			opening = append(opening, app)
		}
	}
	u.mu.Unlock()
	for _, s := range closing {
		s.Close(ctx)
	}
	slices.Sort(opening)
	for _, app := range opening {
		s, err := u.client.Open(context.WithoutCancel(ctx), link.Hub, secret, link.Link.App(app), u.relay(app))
		if err != nil {
			var problem *domain.UpstreamProblemError
			if errors.As(err, &problem) && problem.Status == 403 {
				// Not allowed until the contract is there again.
				u.mu.Lock()
				delete(u.published, app)
				u.mu.Unlock()
			}
			return err
		}
		u.mu.Lock()
		u.sessions[app] = s
		u.mu.Unlock()
		go func() {
			<-s.Done()
			u.Notify()
		}()
	}
	return nil
}

// relay answers the team hub's calls for a local app: as the operator,
// with the team hub's call id, if the app is still shared (ADR-0035 §5).
func (u *Upstream) relay(app domain.AppID) Relay {
	return func(ctx context.Context, req domain.CallRequest) ([]byte, bool) {
		req.App, req.Pinned = app, domain.Version{}
		var shared bool
		err := u.store.View(ctx, func(tx ReadTx) error {
			var err error
			shared, err = tx.Shared(ctx, app)
			return err
		})
		switch {
		case err != nil:
			u.log.Error("the hub could not relay a call from the team hub", "app", app, "call", req.ID, "error", err)
			return domain.RelayAnswer(req.ID, domain.CallRecord{Outcome: domain.CallUnreachable})
		case !shared:
			return domain.RelayAnswer(req.ID, domain.CallRecord{Outcome: domain.CallRefused, Reason: domain.RefusedNotShared})
		}
		rec, err := u.calls.Call(ctx, operator, req)
		if err != nil {
			u.log.Error("the hub could not relay a call from the team hub", "app", app, "call", req.ID, "error", err)
			return domain.RelayAnswer(req.ID, domain.CallRecord{Outcome: domain.CallUnreachable})
		}
		return domain.RelayAnswer(req.ID, rec)
	}
}

// forward expires the rows past OutboxExpiry, then sends the waiting ones,
// oldest first, and counts those the team hub took (ADR-0035 §5). It stops
// at the first failure that isn't the row's own.
func (u *Upstream) forward(ctx context.Context, link domain.UpstreamLink, secret domain.Secret) (int, error) {
	err := u.store.Update(ctx, func(tx Tx) error {
		_, err := tx.ExpireOutbox(ctx, u.now().Add(-OutboxExpiry))
		return err
	})
	if err != nil {
		return 0, err
	}
	sent := 0
	for {
		var items []domain.OutboxItem
		err := u.store.View(ctx, func(tx ReadTx) error {
			var err error
			items, err = tx.WaitingOutbox(ctx, outboxBatch)
			return err
		})
		if err != nil || len(items) == 0 {
			return sent, err
		}
		for _, item := range items {
			if err := u.send(ctx, link, secret, item.Event); err != nil {
				return sent, err
			}
			sent++
		}
	}
}

// send forwards one event and settles its row: deleted once the team hub
// took it, failed with the code of a problem it would answer again.
func (u *Upstream) send(ctx context.Context, link domain.UpstreamLink, secret domain.Secret, event domain.EventRecord) error {
	msg, err := event.Message()
	if err != nil {
		return err
	}
	as := link.Link.App(event.App)
	err = u.client.Forward(ctx, link.Hub, secret, as, msg, string(event.ID))
	var problem *domain.UpstreamProblemError
	if errors.As(err, &problem) && problem.Code == "app_not_found" {
		// The team hub hasn't got the app: publish it, then send again.
		var app domain.App
		if err := u.store.View(ctx, func(tx ReadTx) error {
			var err error
			app, err = tx.App(ctx, event.App)
			return err
		}); err != nil {
			return err
		}
		if err := u.publish(ctx, link, secret, event.App, app.Current); err != nil {
			return err
		}
		err = u.client.Forward(ctx, link.Hub, secret, as, msg, string(event.ID))
	}
	switch {
	case err == nil:
		return u.store.Update(ctx, func(tx Tx) error { return tx.DeleteOutboxItem(ctx, event.ID) })
	case errors.As(err, &problem) && problem.Status != 401 && problem.Status < 500:
		u.log.Warn("the team hub refused a shared app's event", "app", event.App, "event", event.ID, "code", problem.Code)
		return u.store.Update(ctx, func(tx Tx) error { return tx.FailOutboxItem(ctx, event.ID, problem.Code) })
	default:
		return err
	}
}

// failed records why a pass stopped and returns how long to back off.
func (u *Upstream) failed(err error) time.Duration {
	cause := domain.UpstreamError{Code: domain.UpstreamRefused, Detail: err.Error()}
	var (
		unreachable *domain.UpstreamUnreachableError
		problem     *domain.UpstreamProblemError
	)
	switch {
	case errors.As(err, &unreachable):
		cause = unreachable.Cause
	case errors.As(err, &problem):
		cause.Detail = domain.UpstreamHost(problem.Hub) + " refused the request: " + problem.Detail
	default:
		u.log.Error("the hub could not work on its link to the team hub", "error", err)
		cause.Detail = "The local hub failed: its log has the details"
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.backoff = min(max(2*u.backoff, upstreamBackoffFirst), upstreamBackoffLongest)
	wait := time.Duration(float64(u.backoff) * u.jitter())
	u.lastErr, u.retryAt = &cause, u.now().Add(wait)
	return wait
}

// revoked forgets a link whose token the team hub refused, keeping which
// it was and when (ADR-0035 §7).
func (u *Upstream) revoked(ctx context.Context) {
	u.closeSessions(ctx)
	now := u.now()
	err := u.store.Update(ctx, func(tx Tx) error {
		link, linked, err := tx.Upstream(ctx)
		if err != nil || !linked {
			return err
		}
		if err := tx.DeleteUpstream(ctx); err != nil {
			return err
		}
		return tx.PutRevokedUpstream(ctx, domain.RevokedLink{Hub: link.Hub, Link: link.Link, RevokedAt: now})
	})
	if err != nil {
		u.log.Error("the hub could not forget the link the team hub revoked", "error", err)
		return
	}
	u.log.Warn("the team hub revoked this hub's link")
	u.forget()
}

// closeSessions closes every session, each once its relayed calls are
// answered.
func (u *Upstream) closeSessions(ctx context.Context) {
	u.mu.Lock()
	sessions := u.sessions
	u.sessions = map[domain.AppID]UpstreamSession{}
	u.mu.Unlock()
	var closing sync.WaitGroup
	for _, s := range sessions {
		closing.Go(func() { s.Close(ctx) })
	}
	closing.Wait()
}

// forget resets what Run knows, after the link is gone.
func (u *Upstream) forget() {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.token, u.reached, u.published = "", false, map[domain.AppID]string{}
	u.lastErr, u.retryAt, u.backoff = nil, time.Time{}, 0
	u.state, u.since = "", time.Time{}
}
