package core

import (
	"context"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Sessions is the use case of websocket apps' sessions (ADR-0031 §3). The
// WebSocket transport keeps the sessions themselves in memory; Sessions
// admits them and stores what the dispatcher and the API read: whether the
// app has one, and when it was last heard from. It is safe for concurrent
// use.
type Sessions struct {
	store Store
	feed  *Feed
	hooks Hooks
	now   func() time.Time
}

// NewSessions returns Sessions on store. feed gets TopicApps when an app's
// presence flips with a session, and hooks' Wake is called when a session
// releases held deliveries. now is the hub's clock, as for NewRegistry.
func NewSessions(store Store, feed *Feed, hooks Hooks, now func() time.Time) *Sessions {
	return &Sessions{store: store, feed: feed, hooks: hooks, now: now}
}

// Admit checks that who may open a session for app, in one View: who is the
// app itself with actions:serve (domain.Principal.RequireSession), the app
// exists, and its current manifest is websocket. It fails with a
// *domain.ForbiddenError, a *domain.NotFoundError or a
// *domain.NotWebSocketError, in that order.
//
// Whether the app may receive calls at all is still Calls' check on every
// attempt: an active token with actions:serve (ADR-0009 §5).
func (s *Sessions) Admit(ctx context.Context, who domain.Principal, app domain.AppID) error {
	if err := who.RequireSession(app); err != nil {
		return err
	}
	return s.store.View(ctx, func(tx ReadTx) error {
		_, err := admitted(ctx, tx, app)
		return err
	})
}

// admitted reads the app and checks that it takes sessions.
func admitted(ctx context.Context, tx ReadTx, id domain.AppID) (domain.App, error) {
	app, err := tx.App(ctx, id)
	if err != nil {
		return domain.App{}, err
	}
	if app.Kind != domain.TransportWebSocket {
		return domain.App{}, &domain.NotWebSocketError{App: id, Kind: app.Kind}
	}
	return app, nil
}

// Opened records that a session of app opened, in one Update, after
// checking what Admit checks again. It sets ConnectedAt when the app had no
// session, and moves LastSeen to now, or to its UnreachedAt if that is
// later, so the open ends both holds (ADR-0031 §4). After the commit it
// publishes TopicApps if the app came online, and wakes the dispatcher if
// the app's deliveries were held.
func (s *Sessions) Opened(ctx context.Context, who domain.Principal, id domain.AppID) error {
	if err := who.RequireSession(id); err != nil {
		return err
	}
	now := s.now()
	var cameOnline, released bool
	err := s.store.Update(ctx, func(tx Tx) error {
		app, err := admitted(ctx, tx, id)
		if err != nil {
			return err
		}
		updated := app
		if updated.ConnectedAt.IsZero() {
			updated.ConnectedAt = now
		}
		updated.LastSeen = latest(now, app.UnreachedAt, app.LastSeen)
		cameOnline = !app.Online(now) && updated.Online(now)
		released = (app.Disconnected() || app.Unreachable()) && !updated.Disconnected() && !updated.Unreachable()
		return tx.PutApp(ctx, updated)
	})
	if err != nil {
		return err
	}
	if cameOnline {
		s.feed.Publish(TopicApps)
	}
	if released {
		s.hooks.wake()
	}
	return nil
}

// Seen records contact on one of the app's sessions: any frame. It is the
// heartbeat's step: it moves LastSeen forward, and wakes the dispatcher when
// that ends an UnreachedAt hold (ADR-0013 §5). The transport calls it at
// most once every 25 seconds per app.
func (s *Sessions) Seen(ctx context.Context, who domain.Principal, id domain.AppID) error {
	if err := who.RequireSession(id); err != nil {
		return err
	}
	now := s.now()
	var released bool
	err := s.store.Update(ctx, func(tx Tx) error {
		app, err := tx.App(ctx, id)
		if err != nil || !now.After(app.LastSeen) {
			return err
		}
		updated := app
		updated.LastSeen = now
		released = app.Unreachable() && !updated.Unreachable()
		return tx.PutApp(ctx, updated)
	})
	if err != nil {
		return err
	}
	if released {
		s.hooks.wake()
	}
	return nil
}

// Closed records that the app's last session closed, in one Update: it
// clears ConnectedAt, so the session hold holds its deliveries again, and
// moves LastSeen to lastFrame, the last frame the app sent, when that is
// later. It checks only who itself, not the store: a session that closes
// because its token was revoked still has to record its close. After the
// commit it publishes TopicApps.
func (s *Sessions) Closed(ctx context.Context, who domain.Principal, id domain.AppID, lastFrame time.Time) error {
	if err := who.RequireSession(id); err != nil {
		return err
	}
	err := s.store.Update(ctx, func(tx Tx) error {
		app, err := tx.App(ctx, id)
		if err != nil {
			return err
		}
		updated := app
		updated.ConnectedAt = time.Time{}
		updated.LastSeen = latest(app.LastSeen, lastFrame.UTC().Truncate(time.Millisecond))
		return tx.PutApp(ctx, updated)
	})
	if err != nil {
		return err
	}
	s.feed.Publish(TopicApps)
	return nil
}

// Reset forgets every session, in one Update. No session survives the
// process, so cmd runs it once before it serves; it takes no principal,
// like Access.EnsureOperator. A hub that stopped without closing its
// sessions then shows its websocket apps offline, and holds their calls,
// until each connects again (ADR-0031 §3).
func (s *Sessions) Reset(ctx context.Context) error {
	return s.store.Update(ctx, func(tx Tx) error { return tx.ClearSessions(ctx) })
}

// latest returns the latest of times.
func latest(first time.Time, rest ...time.Time) time.Time {
	out := first
	for _, t := range rest {
		if t.After(out) {
			out = t
		}
	}
	return out
}
