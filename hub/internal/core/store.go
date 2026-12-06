package core

import (
	"context"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Store keeps the hub's state. Adapters implement it (ADR-0005 §4):
//
//   - Update transactions are serialisable. An adapter may retry fn after a
//     serialisation failure, so fn reads and writes only through its Tx and
//     has no other side effects.
//   - A lookup that finds nothing returns the matching not-found error:
//     *domain.NotFoundError, *domain.TokenNotFoundError,
//     *domain.PairingCodeNotFoundError (ADR-0007 §10) or
//     *domain.EventNotFoundError or *domain.RuleNotFoundError (ADR-0010 §8). Any other failure is
//     the adapter's own error, which callers treat as internal.
//   - fn must not keep its transaction after it returns.
type Store interface {
	// View runs fn in a read-only transaction that sees one consistent
	// snapshot.
	View(ctx context.Context, fn func(ReadTx) error) error
	// Update runs fn in a read-write transaction. Its writes commit together
	// if fn returns nil, and are rolled back otherwise.
	Update(ctx context.Context, fn func(Tx) error) error
	Close() error
}

// ReadTx reads the hub's state inside a transaction.
type ReadTx interface {
	App(ctx context.Context, id domain.AppID) (domain.App, error)
	// Apps returns every app, ordered by id.
	Apps(ctx context.Context) ([]domain.App, error)
	Manifest(ctx context.Context, id domain.AppID, version string) (domain.ManifestRecord, error)
	// Manifests returns every version of an app, in any order.
	Manifests(ctx context.Context, id domain.AppID) ([]domain.ManifestRecord, error)

	Token(ctx context.Context, id domain.TokenID) (domain.Token, error)
	// TokenByHash looks a token up by the hash of its secret.
	TokenByHash(ctx context.Context, hash string) (domain.Token, error)
	// Tokens returns every token of every kind, revoked ones included, in
	// any order.
	Tokens(ctx context.Context) ([]domain.Token, error)
	// PairingCode returns a code with the app its token paired, if any.
	PairingCode(ctx context.Context, id domain.PairingCodeID) (domain.PairingCode, error)
	// PairingCodeByHash looks a code up by the hash of its normalised text.
	PairingCodeByHash(ctx context.Context, hash string) (domain.PairingCode, error)
	// AppTokens returns one app's tokens, revoked ones included, in any
	// order.
	AppTokens(ctx context.Context, app domain.AppID) ([]domain.Token, error)

	// CallRecords returns every attempt of one call, in any order. It
	// returns none, and no error, for a call it does not have.
	CallRecords(ctx context.Context, id domain.CallID) ([]domain.CallRecord, error)

	// CallKeys returns the keys the hub signs its calls with, newest first.
	CallKeys(ctx context.Context) ([]domain.CallKey, error)

	// ActiveRuleSet returns the highest revision of the rule set with its
	// rules, sorted by id. It returns revision 0, with no rules, when no set
	// was ever applied.
	ActiveRuleSet(ctx context.Context) (domain.RuleSetRecord, error)
	// RuleSetRevision returns only the active revision's number, or 0.
	RuleSetRevision(ctx context.Context) (int, error)
	// Rule returns one rule of a revision, which need not be the active
	// one. It returns a *domain.RuleNotFoundError for a rule it doesn't
	// have.
	Rule(ctx context.Context, revision int, id domain.RuleID) (domain.RuleRecord, error)
	// PendingDeliveries returns up to limit pending deliveries, oldest
	// event first.
	PendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error)
	// Event returns an event with its deliveries, sorted by rule. It
	// returns a *domain.EventNotFoundError for an event it doesn't have.
	Event(ctx context.Context, id domain.EventID) (domain.EventRecord, []domain.Delivery, error)
}

// Tx reads and writes the hub's state inside a transaction.
type Tx interface {
	ReadTx
	// PutApp inserts the app or replaces it.
	PutApp(ctx context.Context, app domain.App) error
	// AddManifest stores a new version of an app.
	AddManifest(ctx context.Context, m domain.ManifestRecord) error
	// PutToken inserts the token or replaces it. An app token's app must
	// exist.
	PutToken(ctx context.Context, t domain.Token) error
	// PutPairingCode inserts the code or replaces it. A used code's token
	// must exist. Its App is ignored: stores derive it from the token.
	PutPairingCode(ctx context.Context, c domain.PairingCode) error
	// DeletePairingCodes deletes the codes that expired before a time.
	DeletePairingCodes(ctx context.Context, expiredBefore time.Time) error
	// DeleteSessions deletes the sessions that expired before a time.
	DeleteSessions(ctx context.Context, expiredBefore time.Time) error

	// AddCallRecord stores the record of a new attempt. Its (ID, Attempt)
	// must be new.
	AddCallRecord(ctx context.Context, r domain.CallRecord) error
	// DeleteCallRecords deletes up to limit records of attempts that
	// started before a time, oldest first.
	DeleteCallRecords(ctx context.Context, startedBefore time.Time, limit int) error

	// AddCallKey stores a new key to sign calls with.
	AddCallKey(ctx context.Context, k domain.CallKey) error

	// AddRuleSet stores a new revision of the rule set, with its rules. Its
	// revision must be new.
	AddRuleSet(ctx context.Context, s domain.RuleSetRecord) error
	// AddEvent records an event and its deliveries. The event's app and
	// the rules of its deliveries must exist.
	AddEvent(ctx context.Context, e domain.EventRecord, ds []domain.Delivery) error
	// SetDeliveryState sets the state of the delivery that makes a call.
	SetDeliveryState(ctx context.Context, call domain.CallID, s domain.DeliveryState) error
	// DeleteEvents deletes up to limit events received before a time that
	// have no pending delivery, oldest first, with their deliveries.
	DeleteEvents(ctx context.Context, receivedBefore time.Time, limit int) error
}
