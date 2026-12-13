package core

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// NotificationSender delivers one notification on one channel.
// transport/smtp, transport/slack and transport/webhook implement it. It
// fails with a *domain.WebhookError, or with an error wrapping
// domain.ErrURLNotAllowed or domain.ErrMailRefused; any other error is an
// unreachable server.
type NotificationSender interface {
	Send(ctx context.Context, to domain.NotificationTarget, n domain.Notification) error
}

// Timings of the worker.
const (
	// NotificationSendTimeout is how long one send may take.
	NotificationSendTimeout = 15 * time.Second
	// NotificationInterval is how often the worker looks for due
	// deliveries when nothing wakes it.
	NotificationInterval = 30 * time.Second
	// notificationBatch is how many deliveries one pass reads.
	notificationBatch = 50
)

// recordNotification stores n in tx with a delivery on each channel that is
// on for its kind and has what it needs now. It is written in the Update of
// the change that caused it, so a notification exists exactly when its cause
// committed. Changing a channel later doesn't send old notifications again
// (ADR-0038 §6).
func recordNotification(ctx context.Context, tx Tx, n domain.Notification) error {
	configs, err := tx.NotificationChannels(ctx)
	if err != nil {
		return err
	}
	var on []domain.Channel
	for _, channel := range domain.Channels() {
		i := slices.IndexFunc(configs, func(c domain.ChannelConfig) bool { return c.Channel == channel })
		if i >= 0 && configs[i].Sends(n.Kind) && configs[i].Configured() {
			on = append(on, channel)
		}
	}
	return tx.AddNotification(ctx, n, on)
}

// Notifications keeps the channels owners set up, and sends the
// notifications that the hub's changes make (ADR-0038 §6). It is safe for
// concurrent use.
type Notifications struct {
	store   Store
	feed    *Feed
	now     func() time.Time
	random  randomSource
	key     domain.SealingKey
	senders map[domain.Channel]NotificationSender
	setup   EmailSetup
	hubName func() string
	public  string
	log     *slog.Logger
}

// NewNotifications returns Notifications on store. senders has one sender
// for each channel the hub can send on; a channel without one has its
// deliveries recorded as failed, with not_configured. It publishes
// TopicNotifications and TopicAudit on feed. now and random are as for
// NewAccess. key seals the Slack and webhook URLs. setup is the hub's SMTP
// setup, which email needs. hubName and publicURL are what messages say of
// the hub.
func NewNotifications(store Store, feed *Feed, now func() time.Time, random io.Reader, key domain.SealingKey,
	senders map[domain.Channel]NotificationSender, setup EmailSetup, hubName func() string, publicURL string, log *slog.Logger,
) *Notifications {
	return &Notifications{
		store: store, feed: feed, now: now, random: randomSource{random: random}, key: key,
		senders: senders, setup: setup, hubName: hubName, public: publicURL, log: log,
	}
}

// ChannelStatus is a channel as GET /api/v1/notifications shows it.
type ChannelStatus struct {
	Channel    domain.Channel
	Enabled    bool
	Kinds      []domain.NotificationKind
	Configured bool
	Origin     string
	State      domain.ChannelState
	// LastError is why the newest delivery failed; empty unless failing.
	LastError string
}

// Read returns all three channels, in the order email, slack, webhook.
func (n *Notifications) Read(ctx context.Context, who domain.Principal) ([]ChannelStatus, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	var (
		configs []domain.ChannelConfig
		latest  map[domain.Channel]domain.NotifyDelivery
	)
	err := n.store.View(ctx, func(tx ReadTx) error {
		var err error
		if configs, err = tx.NotificationChannels(ctx); err != nil {
			return err
		}
		latest, err = tx.LatestDeliveries(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]ChannelStatus, 0, len(domain.Channels()))
	for _, channel := range domain.Channels() {
		out = append(out, n.status(configs, latest, channel))
	}
	return out, nil
}

func (n *Notifications) status(configs []domain.ChannelConfig, latest map[domain.Channel]domain.NotifyDelivery, channel domain.Channel) ChannelStatus {
	config := domain.ChannelConfig{Channel: channel}
	if i := slices.IndexFunc(configs, func(c domain.ChannelConfig) bool { return c.Channel == channel }); i >= 0 {
		config = configs[i]
	}
	s := ChannelStatus{
		Channel: channel, Enabled: config.Enabled, Kinds: config.Kinds, Origin: config.Origin,
		Configured: config.Configured(), State: domain.ChannelOff,
	}
	if s.Kinds == nil {
		s.Kinds = []domain.NotificationKind{}
	}
	if channel == domain.ChannelEmail {
		s.Configured = n.setup.Configured
	}
	if !config.Enabled {
		return s
	}
	s.State = domain.ChannelLive
	if d, ok := latest[channel]; ok && (d.State == domain.SendFailed || (d.State == domain.SendPending && d.Attempts > 0)) {
		s.State, s.LastError = domain.ChannelFailing, d.LastError
	}
	return s
}

// SetChannel sets a channel up. Enabling email needs the hub's SMTP setup
// (domain.ErrEmailNotConfigured), and enabling Slack or the webhook for the
// first time needs a URL. A URL is sealed and shown only by its origin. It
// writes one settings.changed entry, which holds origins and never a URL,
// unless nothing changed.
func (n *Notifications) SetChannel(ctx context.Context, who domain.Principal, channel domain.Channel, req domain.ChannelRequest) (ChannelStatus, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return ChannelStatus{}, err
	}
	if channel == domain.ChannelEmail && req.Enabled && !n.setup.Configured {
		return ChannelStatus{}, domain.ErrEmailNotConfigured
	}
	now := n.now()
	auditID, err := n.random.auditID(now)
	if err != nil {
		return ChannelStatus{}, err
	}
	var nonce [domain.NonceBytes]byte
	if err := n.random.read(nonce[:]); err != nil {
		return ChannelStatus{}, err
	}
	changed := false
	err = n.store.Update(ctx, func(tx Tx) error {
		changed = false
		configs, err := tx.NotificationChannels(ctx)
		if err != nil {
			return err
		}
		before := domain.ChannelConfig{Channel: channel}
		if i := slices.IndexFunc(configs, func(c domain.ChannelConfig) bool { return c.Channel == channel }); i >= 0 {
			before = configs[i]
		}
		after := before
		after.Enabled, after.Kinds = req.Enabled, req.Kinds
		if req.URL != "" {
			sealed := domain.SealChannelURL(n.key, nonce, channel, req.URL, now)
			after.Sealed, after.Origin = &sealed, domain.URLOriginOnly(req.URL)
		}
		if after.Enabled && !after.Configured() {
			return domain.NewChannelNeedsURLError(channel)
		}
		if req.URL == "" && before.Enabled == after.Enabled && slices.Equal(before.Kinds, after.Kinds) {
			return nil
		}
		changed = true
		if err := tx.PutNotificationChannel(ctx, after); err != nil {
			return err
		}
		entry, err := domain.NewChannelChangedAuditEntry(auditID, now, who, channel, before, after)
		if err != nil {
			return err
		}
		return appendAudit(ctx, tx, entry)
	})
	if err != nil {
		return ChannelStatus{}, err
	}
	if changed {
		n.feed.Publish(TopicNotifications)
		n.feed.Publish(TopicAudit)
	}
	statuses, err := n.Read(ctx, who)
	if err != nil {
		return ChannelStatus{}, err
	}
	return statuses[slices.Index(domain.Channels(), channel)], nil
}

// Run sends notifications until ctx ends: one loop for each channel, so a
// slow mail server never holds up the webhook. Each wakes when a
// notification is stored and when a retry is due, and sends its due
// deliveries oldest first. A failure is retried after domain.Backoff, and a
// delivery is given up after 24 hours (ADR-0038 §6). It also deletes
// notifications older than 30 days.
func (n *Notifications) Run(ctx context.Context) {
	var wg sync.WaitGroup
	for _, channel := range domain.Channels() {
		wake := n.feed.Notify(TopicNotifications)
		wg.Go(func() { n.loop(ctx, channel, wake) })
	}
	wg.Wait()
}

func (n *Notifications) loop(ctx context.Context, channel domain.Channel, wake <-chan struct{}) {
	for {
		n.drain(ctx, channel)
		wait := NotificationInterval
		var next time.Time
		err := n.store.View(ctx, func(tx ReadTx) error {
			var err error
			next, err = tx.NextNotificationDue(ctx, channel)
			return err
		})
		if err == nil && !next.IsZero() {
			wait = min(max(next.Sub(n.now()), 0), NotificationInterval)
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-wake:
		case <-timer.C:
			n.prune(ctx)
		}
		timer.Stop()
	}
}

func (n *Notifications) prune(ctx context.Context) {
	err := n.store.Update(ctx, func(tx Tx) error {
		return tx.DeleteNotifications(ctx, n.now().Add(-domain.NotificationRetention))
	})
	if err != nil && ctx.Err() == nil {
		n.log.Error("could not delete old notifications", "error", err)
	}
}

// drain sends what is due on channel now, in batches, until nothing is.
func (n *Notifications) drain(ctx context.Context, channel domain.Channel) {
	for ctx.Err() == nil {
		var (
			due    []domain.DueNotification
			config domain.ChannelConfig
			emails []string
		)
		now := n.now()
		err := n.store.View(ctx, func(tx ReadTx) error {
			var err error
			if due, err = tx.DueNotifications(ctx, channel, now, notificationBatch); err != nil || len(due) == 0 {
				return err
			}
			configs, err := tx.NotificationChannels(ctx)
			if err != nil {
				return err
			}
			if i := slices.IndexFunc(configs, func(c domain.ChannelConfig) bool { return c.Channel == channel }); i >= 0 {
				config = configs[i]
			}
			if channel != domain.ChannelEmail {
				return nil
			}
			members, err := tx.Members(ctx)
			for _, m := range members {
				if m.Role != domain.RoleViewer {
					emails = append(emails, m.Email)
				}
			}
			slices.Sort(emails)
			return err
		})
		if err != nil {
			if ctx.Err() == nil {
				n.log.Error("could not read the due notifications", "channel", channel, "error", err)
			}
			return
		}
		if len(due) == 0 {
			return
		}
		for _, d := range due {
			if ctx.Err() != nil {
				return
			}
			n.deliver(ctx, d, config, emails)
		}
		n.feed.Publish(TopicNotifications)
		if len(due) < notificationBatch {
			return
		}
	}
}

// deliver sends one due notification and records how it went.
func (n *Notifications) deliver(ctx context.Context, d domain.DueNotification, config domain.ChannelConfig, emails []string) {
	target := domain.NotificationTarget{Channel: d.Delivery.Channel, Recipients: emails, Hub: n.hubName(), PublicURL: n.public}
	result := n.send(ctx, d, config, &target)
	if ctx.Err() != nil {
		return // interrupted by shutdown: sent again on the next start
	}
	now := n.now()
	next := d.Delivery
	if result == "" {
		next.State, next.NextAt, next.LastError, next.SentAt = domain.SendSent, time.Time{}, "", now
		next.Attempts++
	} else {
		next = d.Delivery.AfterFailure(d.Notification, now, result)
	}
	err := n.store.Update(ctx, func(tx Tx) error { return tx.PutNotifyDelivery(ctx, next) })
	if err != nil && ctx.Err() == nil {
		n.log.Error("could not record a notification's delivery", "notification", d.Notification.ID, "channel", next.Channel, "error", err)
	}
}

// send returns "" when the notification went out, and otherwise a short
// reason that carries no URL, since a reason is stored and shown.
func (n *Notifications) send(ctx context.Context, d domain.DueNotification, config domain.ChannelConfig, target *domain.NotificationTarget) string {
	sender, ok := n.senders[d.Delivery.Channel]
	if !ok {
		return "not_configured"
	}
	switch d.Delivery.Channel {
	case domain.ChannelEmail:
		if len(target.Recipients) == 0 {
			return "" // nobody to tell: owners and editors are who gets email
		}
	case domain.ChannelSlack, domain.ChannelWebhook:
		if config.Sealed == nil {
			return "not_configured"
		}
		url, err := config.Sealed.Open(n.key)
		if err != nil {
			return "unreadable"
		}
		target.URL = url
	}
	ctx, cancel := context.WithTimeout(ctx, NotificationSendTimeout)
	defer cancel()
	err := sender.Send(ctx, *target, d.Notification)
	var webhook *domain.WebhookError
	switch {
	case err == nil:
		return ""
	case errors.As(err, &webhook) && webhook.Code == domain.WebhookHTTPStatus:
		return fmt.Sprintf("http_status %d", webhook.HTTPStatus)
	case errors.As(err, &webhook):
		return string(webhook.Code)
	case errors.Is(err, domain.ErrURLNotAllowed):
		return string(domain.WebhookURLNotAllowed)
	case errors.Is(err, domain.ErrMailRefused):
		return "refused"
	case errors.Is(err, context.DeadlineExceeded):
		return string(domain.WebhookTimeout)
	default:
		return string(domain.WebhookUnreachable)
	}
}
