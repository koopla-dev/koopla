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

// Notifications (ADR-0038 §6): what the hub tells people, on which channel,
// and the outbox that carries it.

// NotificationKind is what a notification is about.
type NotificationKind string

// The kinds. The issue's three triggers are two kinds, since a publish that
// breaks a rule also pauses it.
const (
	// NotifyContractBroke is a published version that breaks at least one
	// active rule, whoever published it. It covers "breaking change" and
	// "auto-pause" together.
	NotifyContractBroke NotificationKind = "contract_broke"
	// NotifyRuleFailing is a rule above FailingThreshold failed calls in
	// FailingWindow.
	NotifyRuleFailing NotificationKind = "rule_failing"
)

// NotificationKinds returns the kinds, in the order Settings shows them.
func NotificationKinds() []NotificationKind {
	return []NotificationKind{NotifyContractBroke, NotifyRuleFailing}
}

// Channel is a way the hub sends notifications.
type Channel string

// The channels, in the order the API lists them.
const (
	ChannelEmail   Channel = "email"
	ChannelSlack   Channel = "slack"
	ChannelWebhook Channel = "webhook"
)

// Channels returns the channels, in the order GET /api/v1/notifications
// lists them.
func Channels() []Channel { return []Channel{ChannelEmail, ChannelSlack, ChannelWebhook} }

// The thresholds of rule_failing and the life of a notification.
const (
	// FailingThreshold is how many failed calls a rule may have in
	// FailingWindow before it is "failing": the sixth is.
	FailingThreshold = 5
	// FailingWindow is the trailing time failed calls are counted in.
	FailingWindow = 10 * time.Minute
	// FailingQuiet is how long a rule that was reported stays quiet.
	FailingQuiet = time.Hour
	// NotificationGiveUp is how long the hub retries a delivery: an alert
	// that late is no use.
	NotificationGiveUp = 24 * time.Hour
	// NotificationRetention is how long a notification is kept.
	NotificationRetention = 30 * 24 * time.Hour
	// NotificationWebhookEndpoint is the endpoint id a webhook channel's
	// messages are signed with. It can't pass as a call to an app or as an
	// audit entry.
	NotificationWebhookEndpoint = "koopla:notifications"
)

// IsFailing reports whether failures failed calls in the window make a rule
// failing, and it was last reported at last (zero for never) before now.
func IsFailing(failures int, last, now time.Time) bool {
	return failures > FailingThreshold && (last.IsZero() || now.Sub(last) >= FailingQuiet)
}

// NotificationID is "ntf_" and a ULID, so notifications sort by time.
type NotificationID string

// NewNotificationID makes a notification's id from when it happened and
// random bytes.
func NewNotificationID(at time.Time, random [EventRandomBytes]byte) NotificationID {
	return NotificationID("ntf_" + ulid(at, random))
}

// ContractBrokeData is what a contract_broke notification says.
type ContractBrokeData struct {
	App     AppID  `json:"app"`
	Version string `json:"version"`
	// Previous is the version before, which a first contract doesn't have.
	Previous *string `json:"previous"`
	// Paused are the rules it paused, sorted.
	Paused []RuleID `json:"paused"`
	// Findings counts its breaking changes.
	Findings int `json:"findings"`
}

// RuleFailingData is what a rule_failing notification says.
type RuleFailingData struct {
	Rule     RuleID `json:"rule"`
	Failures int    `json:"failures"`
	// Window is FailingWindow as text: "10m".
	Window string `json:"window"`
	App    AppID  `json:"app"`
	Action string `json:"action"`
	// Outcome is the last failed attempt's outcome.
	Outcome CallOutcome `json:"outcome"`
}

// Notification is one thing the hub tells people. Exactly one of Broke and
// Failing is set, as Kind says.
type Notification struct {
	ID   NotificationID
	Kind NotificationKind
	At   time.Time
	// Rule is the rule of a rule_failing notification, which the one-hour
	// quiet period counts by; empty otherwise.
	Rule    RuleID
	Broke   *ContractBrokeData
	Failing *RuleFailingData
}

// NewContractBroke is the notification of a publish that paused rules.
func NewContractBroke(id NotificationID, at time.Time, data ContractBrokeData) Notification {
	data.Paused = slices.Clone(data.Paused)
	slices.Sort(data.Paused)
	return Notification{ID: id, Kind: NotifyContractBroke, At: at.UTC().Truncate(time.Millisecond), Broke: &data}
}

// NewRuleFailing is the notification of a rule that went above the
// threshold.
func NewRuleFailing(id NotificationID, at time.Time, data RuleFailingData) Notification {
	data.Window = "10m"
	return Notification{ID: id, Kind: NotifyRuleFailing, At: at.UTC().Truncate(time.Millisecond), Rule: data.Rule, Failing: &data}
}

// Data is the notification's data as the outbox stores it and the webhook
// sends it (NotificationMessage.data).
func (n Notification) Data() ([]byte, error) {
	switch {
	case n.Broke != nil:
		return json.Marshal(n.Broke)
	case n.Failing != nil:
		return json.Marshal(n.Failing)
	default:
		return nil, errors.New("a notification has no data")
	}
}

// ParseNotificationData rebuilds a notification from what the outbox
// stored.
func ParseNotificationData(id NotificationID, kind NotificationKind, at time.Time, rule RuleID, data []byte) (Notification, error) {
	n := Notification{ID: id, Kind: kind, At: at, Rule: rule}
	switch kind {
	case NotifyContractBroke:
		n.Broke = &ContractBrokeData{}
		return n, json.Unmarshal(data, n.Broke)
	case NotifyRuleFailing:
		n.Failing = &RuleFailingData{}
		return n, json.Unmarshal(data, n.Failing)
	default:
		return Notification{}, fmt.Errorf("notification %s has the unknown kind %q", id, kind)
	}
}

// ChannelConfig is how one channel is set up.
type ChannelConfig struct {
	Channel Channel
	Enabled bool
	// Kinds are what it sends, sorted.
	Kinds []NotificationKind
	// Origin is the scheme and host of a Slack or webhook URL, which is all
	// anything shows of it.
	Origin string
	// Sealed is the URL, sealed; nil for email and for a channel with none.
	Sealed *SealedCredential
}

// Sends reports whether the channel is on for kind.
func (c ChannelConfig) Sends(kind NotificationKind) bool {
	return c.Enabled && slices.Contains(c.Kinds, kind)
}

// Configured reports whether the channel has what it needs besides the
// hub's environment: a URL for Slack and the webhook.
func (c ChannelConfig) Configured() bool {
	return c.Channel == ChannelEmail || c.Sealed != nil
}

// SendState is where a notification's delivery on one channel is.
type SendState string

// The states.
const (
	SendPending SendState = "pending"
	SendSent    SendState = "sent"
	SendFailed  SendState = "failed"
)

// NotifyDelivery is one notification on one channel, a row of the outbox.
type NotifyDelivery struct {
	Notification NotificationID
	Channel      Channel
	State        SendState
	Attempts     int
	// NextAt is when a pending delivery is next tried.
	NextAt    time.Time
	LastError string
	SentAt    time.Time
}

// DueNotification is a pending delivery with its notification.
type DueNotification struct {
	Delivery     NotifyDelivery
	Notification Notification
}

// AfterFailure returns the delivery after an attempt at now that failed
// with reason: tried again after the backoff, or failed for good once the
// notification is older than NotificationGiveUp.
func (d NotifyDelivery) AfterFailure(n Notification, now time.Time, reason string) NotifyDelivery {
	next := d
	next.Attempts++
	next.LastError = reason
	if now.Sub(n.At) >= NotificationGiveUp {
		next.State, next.NextAt = SendFailed, time.Time{}
		return next
	}
	next.State, next.NextAt = SendPending, now.Add(Backoff(next.Attempts, 0))
	return next
}

// NotificationTarget is where a channel's sender sends one notification.
type NotificationTarget struct {
	Channel Channel
	// URL is the Slack or webhook URL, opened.
	URL Secret
	// Recipients are the emails of every current owner and editor.
	Recipients []string
	// Hub is the hub's name, and PublicURL the address of its dashboard,
	// which links in a message start with.
	Hub, PublicURL string
}

// ChannelState is what the Notifications page shows of a channel.
type ChannelState string

// The states: off when not enabled, failing when the newest delivery
// didn't go through, live otherwise.
const (
	ChannelOff     ChannelState = "off"
	ChannelLive    ChannelState = "live"
	ChannelFailing ChannelState = "failing"
)

// ChannelRequest is the body of PUT /api/v1/notifications/{channel}. URL is
// empty when the request leaves it out, which keeps the stored one.
type ChannelRequest struct {
	Enabled bool
	Kinds   []NotificationKind
	URL     string
}

// ParseChannel checks that s names a channel. It fails with an
// *InvalidChannelError for anything else.
func ParseChannel(s string) (Channel, error) {
	if c := Channel(s); slices.Contains(Channels(), c) {
		return c, nil
	}
	return "", &InvalidChannelError{Channel: s}
}

// InvalidChannelError reports a channel that isn't email, slack or webhook.
type InvalidChannelError struct{ Channel string }

func (e *InvalidChannelError) Error() string {
	return fmt.Sprintf("%q is not a notification channel: use email, slack or webhook", e.Channel)
}

// ParseChannelRequest checks the body of PUT /api/v1/notifications/{channel}
// for channel and decodes it. A url is refused for email, and must be an
// https URL for Slack and an http or https URL for the webhook. It returns
// an *InvalidRequestError, or an error matching ErrRequestNotJSON.
func ParseChannelRequest(channel Channel, doc []byte) (ChannelRequest, error) {
	var d struct {
		Enabled bool               `json:"enabled"`
		Kinds   []NotificationKind `json:"kinds"`
		URL     string             `json:"url"`
	}
	if err := parseRequest(AreaNotifications, "NotificationChannelRequest", doc, &d); err != nil {
		return ChannelRequest{}, err
	}
	if d.URL != "" {
		if reason := checkChannelURL(channel, d.URL); reason != "" {
			return ChannelRequest{}, &InvalidRequestError{Area: AreaNotifications, Problems: []validate.Problem{problem("/url", reason)}}
		}
	}
	kinds := slices.Clone(d.Kinds)
	slices.Sort(kinds)
	return ChannelRequest{Enabled: d.Enabled, Kinds: slices.Compact(kinds), URL: d.URL}, nil
}

// checkChannelURL says why url isn't one channel may send to, or "".
func checkChannelURL(channel Channel, url string) string {
	scheme, rest, ok := strings.Cut(url, "://")
	switch {
	case channel == ChannelEmail:
		return "the email channel takes no URL: its recipients are the owners and editors"
	case !ok || rest == "" || strings.HasPrefix(rest, "/") || strings.ContainsAny(url, " \t\r\n"):
		return "a URL is absolute, such as https://hooks.slack.com/services/…"
	case strings.Contains(strings.SplitN(rest, "/", 2)[0], "@"):
		return "a URL has no user name or password"
	case channel == ChannelSlack && !strings.EqualFold(scheme, "https"):
		return "a Slack URL starts with https://"
	case !strings.EqualFold(scheme, "https") && !strings.EqualFold(scheme, "http"):
		return "a URL starts with https:// or http://"
	}
	return ""
}

// URLOriginOnly returns the scheme and host of an absolute URL, as
// "https://hooks.slack.com": all anything shows of a URL whose path holds a
// key. anything else gives "".
func URLOriginOnly(raw string) string {
	scheme, rest, ok := strings.Cut(raw, "://")
	if !ok || scheme == "" {
		return ""
	}
	authority := rest
	if end := strings.IndexAny(rest, "/?#"); end >= 0 {
		authority = rest[:end]
	}
	if at := strings.LastIndex(authority, "@"); at >= 0 {
		authority = authority[at+1:]
	}
	if authority == "" {
		return ""
	}
	return strings.ToLower(scheme) + "://" + strings.ToLower(authority)
}

// AuditChannelSetting names a channel's settings in a settings.changed
// entry: "notifications.slack".
func AuditChannelSetting(c Channel) string { return "notifications." + string(c) }

// ChannelAudit is what a settings.changed entry records of a channel: it
// never holds the URL, only its origin.
type ChannelAudit struct {
	Enabled bool               `json:"enabled"`
	Kinds   []NotificationKind `json:"kinds"`
	Origin  *string            `json:"origin"`
}

// Audit is the channel as an entry records it.
func (c ChannelConfig) Audit() ChannelAudit {
	out := ChannelAudit{Enabled: c.Enabled, Kinds: slices.Clone(c.Kinds)}
	if out.Kinds == nil {
		out.Kinds = []NotificationKind{}
	}
	if c.Origin != "" {
		origin := c.Origin
		out.Origin = &origin
	}
	return out
}

// SealChannelURL seals a channel's URL under key, labelled with the channel
// so it opens nowhere else. nonce is random.
func SealChannelURL(key SealingKey, nonce [NonceBytes]byte, channel Channel, url string, at time.Time) SealedCredential {
	label := CredentialLabel{Token: TokenID("notifications:" + channel), Kind: CredentialBearer, Origin: URLOriginOnly(url)}
	return SealCredential(key, nonce, label, Secret(url), at)
}

// NewChannelNeedsURLError is the problem of enabling Slack or the webhook
// with no URL set.
func NewChannelNeedsURLError(channel Channel) error {
	return &InvalidRequestError{Area: AreaNotifications, Problems: []validate.Problem{
		problem("/url", fmt.Sprintf("the %s channel needs a url to be enabled", channel)),
	}}
}
