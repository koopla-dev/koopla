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
//     *domain.PairingCodeNotFoundError (ADR-0007 §10),
//     *domain.EventNotFoundError or *domain.RuleNotFoundError (ADR-0010 §8),
//     *domain.RevisionNotFoundError (ADR-0017 §4) or
//     *domain.SignInLinkNotFoundError (ADR-0036 §9), *domain.MemberNotFoundError or
//     *domain.InviteNotFoundError (ADR-0038 §9). Any other failure is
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
	// App returns an app. Its FirstSeen is the earliest PublishedAt of its
	// manifests.
	App(ctx context.Context, id domain.AppID) (domain.App, error)
	// Apps returns every app as App does, ordered by id.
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
	// SignInLinkByHash looks a sign-in link up by the hash of its secret.
	SignInLinkByHash(ctx context.Context, hash string) (domain.SignInLink, error)
	// Member returns a member, removed or not, or a
	// *domain.MemberNotFoundError (ADR-0038 §2).
	Member(ctx context.Context, id domain.MemberID) (domain.Member, error)
	// MemberByEmail returns the current member with a lower-cased email, or
	// a *domain.MemberNotFoundError.
	MemberByEmail(ctx context.Context, email string) (domain.Member, error)
	// Members returns every current member, in any order.
	Members(ctx context.Context) ([]domain.Member, error)
	// Invite returns an invite, or a *domain.InviteNotFoundError.
	Invite(ctx context.Context, id domain.InviteID) (domain.Invite, error)
	// InviteByHash looks an invite up by the hash of its secret.
	InviteByHash(ctx context.Context, hash string) (domain.Invite, error)
	// OpenInvites returns the invites that were neither used nor revoked,
	// expired ones included, newest first.
	OpenInvites(ctx context.Context) ([]domain.Invite, error)
	// HubSettings returns the hub's settings: the defaults while no owner
	// has changed one (ADR-0038 §5).
	HubSettings(ctx context.Context) (domain.HubSettings, error)
	// NotificationChannels returns the channels an owner has set up, in any
	// order. A channel never set up is left out (ADR-0038 §6).
	NotificationChannels(ctx context.Context) ([]domain.ChannelConfig, error)
	// DueNotifications returns up to limit pending deliveries on channel
	// that are due at now, oldest notification first.
	DueNotifications(ctx context.Context, channel domain.Channel, now time.Time, limit int) ([]domain.DueNotification, error)
	// NextNotificationDue returns when the earliest pending delivery on
	// channel is due, and the zero time for none.
	NextNotificationDue(ctx context.Context, channel domain.Channel) (time.Time, error)
	// LatestDeliveries returns, for each channel that has one, the delivery
	// of its newest notification.
	LatestDeliveries(ctx context.Context) (map[domain.Channel]domain.NotifyDelivery, error)
	// FailedCalls counts the attempts of a rule's calls that started at or
	// after since and did not end ok or interrupted.
	FailedCalls(ctx context.Context, rule domain.RuleID, since time.Time) (int, error)
	// LastRuleNotification returns when the rule's newest notification was
	// made, and the zero time for none.
	LastRuleNotification(ctx context.Context, rule domain.RuleID) (time.Time, error)
	// AppTokens returns one app's tokens, revoked ones included, in any
	// order. A linked app's are its link's tokens: those whose link is the
	// app id's first segment (ADR-0035 §11).
	AppTokens(ctx context.Context, app domain.AppID) ([]domain.Token, error)
	// LinkTokens returns a link's tokens, revoked ones included, in any
	// order.
	LinkTokens(ctx context.Context, link domain.LinkName) ([]domain.Token, error)
	// LinkExists reports whether the hub knows a link: a token or a
	// pairing code names it.
	LinkExists(ctx context.Context, link domain.LinkName) (bool, error)
	// ServerCredential returns the sealed server credential of a token, or
	// a *domain.CredentialNotFoundError when it has none (ADR-0030 §4).
	ServerCredential(ctx context.Context, token domain.TokenID) (domain.SealedCredential, error)
	// ServerCredentials returns every sealed server credential, in any
	// order.
	ServerCredentials(ctx context.Context) ([]domain.SealedCredential, error)
	// DueGrants returns the oauth credentials whose Grant.RefreshAt is at
	// or before by, in any order (ADR-0034 §8).
	DueGrants(ctx context.Context, by time.Time) ([]domain.SealedCredential, error)
	// NextGrantRefresh returns the earliest Grant.RefreshAt of every oauth
	// credential, and the zero time when none is scheduled.
	NextGrantRefresh(ctx context.Context) (time.Time, error)

	// CallRecords returns every attempt of one call, in any order. It
	// returns none, and no error, for a call it does not have.
	CallRecords(ctx context.Context, id domain.CallID) ([]domain.CallRecord, error)
	// CallActivity counts attempts per app, rule and minute that started at
	// or after since, in any order. Minute k covers [since + k min,
	// since + (k+1) min); minutes with no attempts are left out. Attempts
	// made for no rule have the Rule "".
	CallActivity(ctx context.Context, since time.Time) ([]domain.CallMinute, error)
	// FailingCalls returns, for each call whose latest attempt started at or
	// after since and did not end ok, that attempt without its bodies, in
	// any order.
	FailingCalls(ctx context.Context, since time.Time) ([]domain.CallSummary, error)
	// LastCallTimes returns when each app's newest attempt started, for the
	// apps that have one. Apps the hub doesn't know are left out.
	LastCallTimes(ctx context.Context) (map[domain.AppID]time.Time, error)
	// ActiveRuleCalls returns every rule of the active set, sorted by id,
	// with its newest attempt in the log and whether that attempt's
	// delivery will be attempted again. It returns none when no set was
	// ever applied.
	ActiveRuleCalls(ctx context.Context) ([]domain.RuleCall, error)
	// LatestCallAt returns when the newest attempt in the log started, and
	// false when the log is empty.
	LatestCallAt(ctx context.Context) (time.Time, bool, error)

	// CallKeys returns the keys the hub signs its calls with, newest first.
	CallKeys(ctx context.Context) ([]domain.CallKey, error)

	// ActiveRuleSet returns the highest revision of the rule set with its
	// rules, sorted by id. It returns revision 0, with no rules, when no set
	// was ever applied.
	ActiveRuleSet(ctx context.Context) (domain.RuleSetRecord, error)
	// RuleSet returns one revision of the rule set with its rules, sorted by
	// id, as ActiveRuleSet does. Revision 0 is the empty set. It returns a
	// *domain.RevisionNotFoundError for a revision it doesn't have.
	RuleSet(ctx context.Context, revision int) (domain.RuleSetRecord, error)
	// RuleActivity returns, for each rule id that ever ran or has queued
	// or held deliveries, across revisions, when it last ran, how many of
	// its deliveries are pending or sending, and how many paused
	// (ADR-0017 §6, ADR-0022 §8).
	RuleActivity(ctx context.Context) (map[domain.RuleID]domain.RuleActivity, error)
	// RuleSetRevision returns only the active revision's number, or 0.
	RuleSetRevision(ctx context.Context) (int, error)
	// Rule returns one rule of a revision, which need not be the active
	// one. It returns a *domain.RuleNotFoundError for a rule it doesn't
	// have.
	Rule(ctx context.Context, revision int, id domain.RuleID) (domain.RuleRecord, error)
	// DueDeliveries returns up to limit pending deliveries whose next
	// attempt may start at now, earliest due_at first, then oldest event
	// (ADR-0013 §5, §9). It leaves out an unreachable app's held
	// deliveries: it returns only its probe, the first attempt due
	// earliest, and that only while none of the app's deliveries is
	// sending. It leaves out every delivery of a disconnected app
	// (domain.App.Disconnected), with no probe (ADR-0031 §4). Held
	// deliveries are not read, however many there are.
	DueDeliveries(ctx context.Context, now time.Time, limit int) ([]domain.Delivery, error)
	// SendingDeliveries returns up to limit sending deliveries, oldest
	// event first: the candidates for orphans (ADR-0013 §7).
	SendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error)
	// Event returns an event with its deliveries, sorted by rule. It
	// returns a *domain.EventNotFoundError for an event it doesn't have.
	Event(ctx context.Context, id domain.EventID) (domain.EventRecord, []domain.Delivery, error)
	// EventByIdempotencyKey returns the app's event with that
	// Idempotency-Key, without its deliveries, or a
	// *domain.EventNotFoundError (ADR-0035 §6).
	EventByIdempotencyKey(ctx context.Context, app domain.AppID, key string) (domain.EventRecord, error)

	// The reads of the Events feed (ADR-0015). They read no bodies, and
	// share one rule for an event's status that agrees with
	// domain.StatusOf.
	//
	// ListEvents answers a page of the feed. It reads candidates newest
	// first from one index chosen by the filter (ADR-0015 §4), checks the
	// rest of the filter on each, and stops at q.Limit matches or
	// domain.EventCandidates candidates, so a page can be short and still
	// have a Next.
	ListEvents(ctx context.Context, q domain.EventQuery) (domain.EventPage, error)
	// EventsByID returns the rows of the events it has among ids, newest
	// first. Ids it doesn't have are left out.
	EventsByID(ctx context.Context, ids []domain.EventID) ([]domain.EventSummary, error)
	// EventCounts counts the events received in [since, until) by bucket
	// and by what they are now, in any order. Bucket k covers
	// [since + k × bucket, since + (k+1) × bucket); empty buckets are left
	// out.
	EventCounts(ctx context.Context, since, until time.Time, bucket time.Duration) ([]domain.EventBucketCount, error)
	// LatestEventAt returns when the newest event was received, and false
	// when there are none.
	LatestEventAt(ctx context.Context) (time.Time, bool, error)

	// The local hub's link to a team hub (ADR-0035 §11), empty on a team
	// hub.
	//
	// Upstream returns the link, and false when there is none.
	Upstream(ctx context.Context) (domain.UpstreamLink, bool, error)
	// RevokedUpstream returns the link the team hub revoked, and false when
	// there is none.
	RevokedUpstream(ctx context.Context) (domain.RevokedLink, bool, error)
	// SharedApps returns the shared apps, sorted.
	SharedApps(ctx context.Context) ([]domain.AppID, error)
	// Shared reports whether app is shared.
	Shared(ctx context.Context, app domain.AppID) (bool, error)
	// WaitingOutbox returns up to limit waiting outbox rows with their
	// events, oldest event first.
	WaitingOutbox(ctx context.Context, limit int) ([]domain.OutboxItem, error)
	// OutboxCounts counts the waiting and the failed outbox rows.
	OutboxCounts(ctx context.Context) (waiting, failed int, err error)

	// The audit log's reads (ADR-0019 §4). Entries come back as stored.
	//
	// AuditHead returns the newest entry's Seq and Hash, or
	// domain.EmptyAuditHead when the log is empty.
	AuditHead(ctx context.Context) (domain.AuditHead, error)
	// AuditEntriesBefore returns up to n entries with a Seq below before,
	// newest first. A before of 0 starts at the newest.
	AuditEntriesBefore(ctx context.Context, before int64, n int) ([]domain.AuditEntry, error)
	// AuditEntriesAfter returns up to n entries with a Seq above after,
	// oldest first.
	AuditEntriesAfter(ctx context.Context, after int64, n int) ([]domain.AuditEntry, error)
	// AuditCounts counts the entries made at or after since, by actor.
	// Actors with none are left out.
	AuditCounts(ctx context.Context, since time.Time) (map[domain.AuditActor]int, error)
	// AuditWebhook returns the webhook's settings and progress, or the zero
	// value when they were never set.
	AuditWebhook(ctx context.Context) (domain.AuditWebhook, error)

	// Replays (ADR-0024 §8). Delivery reads return each delivery's Base and
	// its latest Replay.
	//
	// Replay returns a stored replay, or a *domain.ReplayNotFoundError.
	Replay(ctx context.Context, id domain.ReplayID) (domain.ReplayRecord, error)
	// ReplayProgress counts the replay's deliveries by state, those that
	// name it no more as untracked, and returns up to
	// domain.MaxReplayFailures of them that failed again, newest attempt
	// first, each with that attempt. It returns a
	// *domain.ReplayNotFoundError for a replay it doesn't have.
	ReplayProgress(ctx context.Context, id domain.ReplayID) (domain.ReplayProgress, []domain.ReplayFailure, error)
	// Pauses, pins and each app's check (ADR-0022 §11).
	//
	// RulePauses returns every pause, by rule then app, and RulePins every
	// pin, by rule then app. Both are keyed by rule id across revisions.
	RulePauses(ctx context.Context) ([]domain.RulePause, error)
	RulePins(ctx context.Context) ([]domain.RulePin, error)
	// AppCheck returns the check of the app's current version: what it
	// was compared with and the report, or no Against when it never
	// changed version. It returns a *domain.NotFoundError for an app the
	// hub doesn't have.
	AppCheck(ctx context.Context, app domain.AppID) (domain.AppCheck, error)

	// Drafts and one rule's revisions (ADR-0026 §9).
	//
	// RuleDrafts returns every draft, by rule id. RuleRevisions returns, newest
	// first, at most limit revisions that added, changed (its digest or
	// source) or removed the rule.
	RuleDrafts(ctx context.Context) ([]domain.RuleDraft, error)
	RuleRevisions(ctx context.Context, rule domain.RuleID, limit int) ([]domain.RuleRevision, error)
}

// Tx reads and writes the hub's state inside a transaction.
type Tx interface {
	ReadTx
	// PutApp inserts the app or replaces it. Its FirstSeen is ignored:
	// stores derive it from the app's manifests. A zero Kind is stored as
	// http.
	PutApp(ctx context.Context, app domain.App) error
	// ClearSessions sets every app's ConnectedAt to zero: no WebSocket
	// session survives a restart (ADR-0031 §3).
	ClearSessions(ctx context.Context) error
	// AddManifest stores a new version of an app.
	AddManifest(ctx context.Context, m domain.ManifestRecord) error
	// PutUpstream stores the link, in place of any other. DeleteUpstream
	// deletes it with the shared apps and the whole outbox.
	PutUpstream(ctx context.Context, u domain.UpstreamLink) error
	DeleteUpstream(ctx context.Context) error
	// PutRevokedUpstream remembers the link the team hub revoked, in place
	// of any other; DeleteRevokedUpstream forgets it.
	PutRevokedUpstream(ctx context.Context, r domain.RevokedLink) error
	DeleteRevokedUpstream(ctx context.Context) error
	// SetSharedApps replaces the shared apps. Each must exist.
	SetSharedApps(ctx context.Context, apps []domain.AppID) error
	// AddOutboxItem adds a waiting outbox row for an event; DeleteOutboxItem
	// deletes its row; FailOutboxItem fails it with a reason.
	AddOutboxItem(ctx context.Context, event domain.EventID) error
	DeleteOutboxItem(ctx context.Context, event domain.EventID) error
	FailOutboxItem(ctx context.Context, event domain.EventID, reason string) error
	// ExpireOutbox fails, as domain.OutboxExpired, the waiting rows of
	// events received before receivedBefore, and counts them.
	ExpireOutbox(ctx context.Context, receivedBefore time.Time) (int, error)
	// DropWaitingOutbox deletes every waiting row, and counts them.
	DropWaitingOutbox(ctx context.Context) (int, error)
	// PutToken inserts the token or replaces it. An app token's app must
	// exist.
	PutToken(ctx context.Context, t domain.Token) error
	// PutServerCredential inserts the token's server credential or
	// replaces it, with an oauth credential's Grant columns. The token must
	// exist.
	PutServerCredential(ctx context.Context, c domain.SealedCredential) error
	// DeleteServerCredential deletes the token's server credential.
	// Nothing to delete is not an error.
	DeleteServerCredential(ctx context.Context, token domain.TokenID) error
	// PutPairingCode inserts the code or replaces it. A used code's token
	// must exist. Its App is ignored: stores derive it from the token.
	PutPairingCode(ctx context.Context, c domain.PairingCode) error
	// DeletePairingCodes deletes the codes that expired before a time.
	DeletePairingCodes(ctx context.Context, expiredBefore time.Time) error
	// DeleteSessions deletes the sessions that expired before a time.
	DeleteSessions(ctx context.Context, expiredBefore time.Time) error
	// PutMember inserts the member or replaces the one with its id. A removed
	// member keeps their row.
	PutMember(ctx context.Context, m domain.Member) error
	// PutInvite inserts the invite or replaces the one with its id.
	PutInvite(ctx context.Context, i domain.Invite) error
	// PutHubSettings stores the hub's settings.
	PutHubSettings(ctx context.Context, s domain.HubSettings) error
	// PutNotificationChannel stores a channel's setup.
	PutNotificationChannel(ctx context.Context, c domain.ChannelConfig) error
	// AddNotification stores a notification with one pending delivery, due
	// at its time, on each of channels.
	AddNotification(ctx context.Context, n domain.Notification, channels []domain.Channel) error
	// PutNotifyDelivery stores a delivery's new state. It must exist.
	PutNotifyDelivery(ctx context.Context, d domain.NotifyDelivery) error
	// DeleteNotifications deletes the notifications made before a time, with
	// their deliveries.
	DeleteNotifications(ctx context.Context, before time.Time) error
	// PutSignInLink inserts the sign-in link or replaces the one with its
	// hash.
	PutSignInLink(ctx context.Context, l domain.SignInLink) error
	// DeleteSignInLinks deletes the sign-in links that expired before a
	// time, used or not.
	DeleteSignInLinks(ctx context.Context, expiredBefore time.Time) error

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
	// AddAuditEntry appends a sealed entry to the audit log. Its Seq must be
	// new. Entries can't be changed or deleted through the store (ADR-0017
	// §7, ADR-0019 §4): core.appendAudit is the only caller.
	AddAuditEntry(ctx context.Context, e domain.AuditEntry) error
	// PutAuditWebhook replaces the webhook's settings and progress.
	PutAuditWebhook(ctx context.Context, w domain.AuditWebhook) error
	// MarkAuditSent moves the webhook's SentSeq from from to sent, records
	// when, and clears its failure. MarkAuditFailed records that entry
	// from + 1 failed, keeping the first FailingSince. Both move it only
	// while it is enabled with url and SentSeq from, and report false,
	// changing nothing, when its settings or progress moved since the
	// sender read them (ADR-0019 §8).
	MarkAuditSent(ctx context.Context, url string, from, sent int64, at time.Time) (bool, error)
	MarkAuditFailed(ctx context.Context, url string, from int64, at time.Time, failure domain.WebhookError) (bool, error)
	// AddEvent records an event and its deliveries, and that each
	// delivery's rule ran when the event was received. The event's app and
	// the rules of its deliveries must exist.
	AddEvent(ctx context.Context, e domain.EventRecord, ds []domain.Delivery) error
	// The delivery moves below only from the state and attempt they name,
	// and report false, changing nothing, when it isn't there: something
	// else moved it (ADR-0013 §7).
	//
	// ClaimDelivery moves the delivery that makes call from pending at
	// attempt−1 to sending at attempt. While the delivery's app is
	// unreachable it claims only a first attempt, and only when none of the
	// app's deliveries is sending, and while it is disconnected it claims
	// nothing: the holds and the one probe of DueDeliveries, checked again
	// in the write (ADR-0013 §5, ADR-0031 §4). params is
	// the input the caller mapped for a delivery that has none, stored in
	// the same write; nil for one that has (ADR-0022 §6). A delivery with
	// no input isn't claimed without params.
	ClaimDelivery(ctx context.Context, call domain.CallID, attempt int, params []byte) (bool, error)
	// UnclaimDelivery undoes a claim when nothing was sent: from sending at
	// attempt back to pending at attempt−1, due at dueAt.
	UnclaimDelivery(ctx context.Context, call domain.CallID, attempt int, dueAt time.Time) (bool, error)
	// SetDelivery moves the delivery from sending at attempt to next's
	// State, Attempts, DueAt and Reason.
	SetDelivery(ctx context.Context, call domain.CallID, attempt int, next domain.Delivery) (bool, error)
	// AddEvent, UnclaimDelivery, SetDelivery and ReplayDelivery keep the
	// paused queue's invariant: a delivery that would be pending while its
	// rule has a pause is stored paused, with no DueAt (ADR-0022 §6).
	//
	// ExpireDeliveries fails up to limit pending or paused deliveries
	// whose event was received before a time, and whose latest replay, if
	// any, started before it too, oldest event first, as expired. Sending
	// ones never expire. It returns the deliveries it failed, as they are
	// now.
	ExpireDeliveries(ctx context.Context, receivedBefore time.Time, limit int) ([]domain.Delivery, error)
	// DeleteEvents deletes up to limit events received before a time that
	// have no pending, paused or sending delivery and no delivery replayed
	// since it, oldest first, with their deliveries.
	DeleteEvents(ctx context.Context, receivedBefore time.Time, limit int) error
	// AddReplay stores a new replay. Its ID must be new.
	AddReplay(ctx context.Context, r domain.ReplayRecord) error
	// ReplayDelivery moves the delivery that makes call from failed at
	// changes to next: its RuleSet, App, Params, DueAt and Replay, pending,
	// or paused while its rule has a pause, with base set to its attempts.
	// It reports false, changing nothing, when the delivery isn't failed at
	// changes.
	ReplayDelivery(ctx context.Context, call domain.CallID, changes int, next domain.Delivery) (bool, error)

	// Pauses, pins and the paused queue (ADR-0022 §11).
	//
	// PutAppCheck stores the check of the app's current version, which
	// must be check.Version.
	PutAppCheck(ctx context.Context, check domain.AppCheck) error
	// PutRulePause inserts the pause or replaces the rule's one at its
	// app. It doesn't move deliveries: HoldDeliveries does.
	PutRulePause(ctx context.Context, p domain.RulePause) error
	// DeleteRulePause ends the rule's pause at app, "" for the manual one.
	DeleteRulePause(ctx context.Context, rule domain.RuleID, app domain.AppID) error
	// PutRulePin inserts the pin or replaces the rule's one at its app.
	PutRulePin(ctx context.Context, p domain.RulePin) error
	DeleteRulePin(ctx context.Context, rule domain.RuleID, app domain.AppID) error
	// HoldDeliveries moves the rule's pending deliveries to paused.
	// ReleaseDeliveries moves its paused ones to pending, due at due, from
	// revision, with no input: the dispatcher maps them again. DropDeliveries
	// fails its paused ones as rule_removed. Each returns the events whose
	// delivery it moved.
	HoldDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error)
	ReleaseDeliveries(ctx context.Context, rule domain.RuleID, revision int, due time.Time) ([]domain.EventID, error)
	DropDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error)
	// FailUnmapped fails a pending delivery that has no input, at
	// failed.Attempts, as mapping_error with failed.Problems: what
	// domain.MapReleased made of it.
	FailUnmapped(ctx context.Context, failed domain.Delivery) (bool, error)
	// PutRuleDraft inserts the draft or replaces the one with its rule id.
	// DeleteRuleDraft reports whether there was one to delete.
	// DeleteLandedDrafts deletes each draft whose rule id is in rules with
	// the digest rules maps it to, and returns how many it deleted.
	PutRuleDraft(ctx context.Context, d domain.RuleDraft) error
	DeleteRuleDraft(ctx context.Context, rule domain.RuleID) (bool, error)
	DeleteLandedDrafts(ctx context.Context, rules map[domain.RuleID]string) (int, error)
}
