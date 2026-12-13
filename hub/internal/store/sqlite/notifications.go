package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Notification channels, notifications and their outbox (ADR-0038 §6,
// migrations/0020_members.sql).

func (r readTx) NotificationChannels(ctx context.Context) (_ []domain.ChannelConfig, err error) {
	rows, err := r.tx.QueryContext(ctx, `SELECT channel, enabled, kinds, origin, key_id, sealed FROM notification_channels`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: notification channels: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.ChannelConfig
	for rows.Next() {
		var (
			channel, kinds string
			enabled        bool
			origin, keyID  sql.NullString
			sealed         []byte
		)
		if err := rows.Scan(&channel, &enabled, &kinds, &origin, &keyID, &sealed); err != nil {
			return nil, fmt.Errorf("sqlite: notification channels: %w", err)
		}
		c := domain.ChannelConfig{Channel: domain.Channel(channel), Enabled: enabled, Origin: origin.String}
		for k := range strings.FieldsSeq(kinds) {
			c.Kinds = append(c.Kinds, domain.NotificationKind(k))
		}
		if keyID.Valid {
			c.Sealed = &domain.SealedCredential{
				CredentialLabel: channelLabel(c.Channel, c.Origin), KeyID: keyID.String, Sealed: sealed,
			}
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: notification channels: %w", err)
	}
	return out, nil
}

// channelLabel is the label a channel's URL was sealed with.
func channelLabel(c domain.Channel, origin string) domain.CredentialLabel {
	return domain.CredentialLabel{Token: domain.TokenID("notifications:" + c), Kind: domain.CredentialBearer, Origin: origin}
}

func (w writeTx) PutNotificationChannel(ctx context.Context, c domain.ChannelConfig) error {
	kinds := make([]string, len(c.Kinds))
	for i, k := range c.Kinds {
		kinds[i] = string(k)
	}
	var keyID sql.NullString
	var sealed []byte
	if c.Sealed != nil {
		keyID, sealed = sql.NullString{String: c.Sealed.KeyID, Valid: true}, c.Sealed.Sealed
	}
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO notification_channels (channel, enabled, kinds, origin, key_id, sealed) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (channel) DO UPDATE SET
		   enabled = excluded.enabled, kinds = excluded.kinds, origin = excluded.origin,
		   key_id = excluded.key_id, sealed = excluded.sealed`,
		string(c.Channel), c.Enabled, strings.Join(kinds, " "), nullString(c.Origin), keyID, sealed)
	if err != nil {
		return fmt.Errorf("sqlite: put notification channel %s: %w", c.Channel, err)
	}
	return nil
}

func (w writeTx) AddNotification(ctx context.Context, n domain.Notification, channels []domain.Channel) error {
	data, err := n.Data()
	if err != nil {
		return fmt.Errorf("sqlite: add notification %s: %w", n.ID, err)
	}
	_, err = w.tx.ExecContext(ctx, `INSERT INTO notifications (id, kind, at, rule, data) VALUES (?, ?, ?, ?, ?)`,
		string(n.ID), string(n.Kind), n.At.UnixMilli(), nullString(string(n.Rule)), string(data))
	if err != nil {
		return fmt.Errorf("sqlite: add notification %s: %w", n.ID, err)
	}
	for _, c := range channels {
		_, err := w.tx.ExecContext(ctx,
			`INSERT INTO notification_deliveries (notification, channel, state, attempts, next_at) VALUES (?, ?, 'pending', 0, ?)`,
			string(n.ID), string(c), n.At.UnixMilli())
		if err != nil {
			return fmt.Errorf("sqlite: add the delivery of %s on %s: %w", n.ID, c, err)
		}
	}
	return nil
}

func (w writeTx) PutNotifyDelivery(ctx context.Context, d domain.NotifyDelivery) error {
	res, err := w.tx.ExecContext(ctx,
		`UPDATE notification_deliveries SET state = ?, attempts = ?, next_at = ?, last_error = ?, sent_at = ?
		 WHERE notification = ? AND channel = ?`,
		string(d.State), d.Attempts, nullMillis(d.NextAt), nullString(d.LastError), nullMillis(d.SentAt),
		string(d.Notification), string(d.Channel))
	if err != nil {
		return fmt.Errorf("sqlite: put the delivery of %s on %s: %w", d.Notification, d.Channel, err)
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return fmt.Errorf("sqlite: the delivery of %s on %s doesn't exist", d.Notification, d.Channel)
	}
	return nil
}

func (w writeTx) DeleteNotifications(ctx context.Context, before time.Time) error {
	_, err := w.tx.ExecContext(ctx, `DELETE FROM notifications WHERE at < ?`, before.UnixMilli())
	if err != nil {
		return fmt.Errorf("sqlite: delete notifications: %w", err)
	}
	return nil
}

func (r readTx) DueNotifications(ctx context.Context, channel domain.Channel, now time.Time, limit int) (_ []domain.DueNotification, err error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT n.id, n.kind, n.at, n.rule, n.data, d.attempts, d.next_at, d.last_error
		 FROM notification_deliveries d JOIN notifications n ON n.id = d.notification
		 WHERE d.channel = ? AND d.state = 'pending' AND d.next_at <= ?
		 ORDER BY n.at, n.id LIMIT ?`, string(channel), now.UnixMilli(), limit)
	if err != nil {
		return nil, fmt.Errorf("sqlite: due notifications: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	var out []domain.DueNotification
	for rows.Next() {
		var (
			id, kind, data string
			at, next       int64
			rule, lastErr  sql.NullString
			attempts       int
		)
		if err := rows.Scan(&id, &kind, &at, &rule, &data, &attempts, &next, &lastErr); err != nil {
			return nil, fmt.Errorf("sqlite: due notifications: %w", err)
		}
		n, err := domain.ParseNotificationData(domain.NotificationID(id), domain.NotificationKind(kind), fromMillis(at), domain.RuleID(rule.String), []byte(data))
		if err != nil {
			return nil, fmt.Errorf("sqlite: due notifications: %w", err)
		}
		out = append(out, domain.DueNotification{
			Notification: n,
			Delivery: domain.NotifyDelivery{
				Notification: n.ID, Channel: channel, State: domain.SendPending, Attempts: attempts,
				NextAt: fromMillis(next), LastError: lastErr.String,
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: due notifications: %w", err)
	}
	return out, nil
}

func (r readTx) NextNotificationDue(ctx context.Context, channel domain.Channel) (time.Time, error) {
	var next sql.NullInt64
	err := r.tx.QueryRowContext(ctx,
		`SELECT MIN(next_at) FROM notification_deliveries WHERE channel = ? AND state = 'pending'`, string(channel)).Scan(&next)
	if err != nil {
		return time.Time{}, fmt.Errorf("sqlite: next notification due: %w", err)
	}
	return fromNullMillis(next), nil
}

func (r readTx) LatestDeliveries(ctx context.Context) (_ map[domain.Channel]domain.NotifyDelivery, err error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT d.channel, d.notification, d.state, d.attempts, d.last_error
		 FROM notification_deliveries d JOIN notifications n ON n.id = d.notification
		 WHERE NOT EXISTS (
		   SELECT 1 FROM notification_deliveries d2 JOIN notifications n2 ON n2.id = d2.notification
		   WHERE d2.channel = d.channel AND (n2.at > n.at OR (n2.at = n.at AND n2.id > n.id)))`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: latest deliveries: %w", err)
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	out := map[domain.Channel]domain.NotifyDelivery{}
	for rows.Next() {
		var (
			channel, id, state string
			attempts           int
			lastErr            sql.NullString
		)
		if err := rows.Scan(&channel, &id, &state, &attempts, &lastErr); err != nil {
			return nil, fmt.Errorf("sqlite: latest deliveries: %w", err)
		}
		out[domain.Channel(channel)] = domain.NotifyDelivery{
			Notification: domain.NotificationID(id), Channel: domain.Channel(channel), State: domain.SendState(state),
			Attempts: attempts, LastError: lastErr.String,
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: latest deliveries: %w", err)
	}
	return out, nil
}

func (r readTx) FailedCalls(ctx context.Context, rule domain.RuleID, since time.Time) (int, error) {
	var n int
	err := r.tx.QueryRowContext(ctx,
		`SELECT count(*) FROM calls WHERE rule = ? AND started_at >= ? AND outcome NOT IN ('ok', 'interrupted')`,
		string(rule), since.UnixMilli()).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("sqlite: failed calls of %s: %w", rule, err)
	}
	return n, nil
}

func (r readTx) LastRuleNotification(ctx context.Context, rule domain.RuleID) (time.Time, error) {
	var at sql.NullInt64
	err := r.tx.QueryRowContext(ctx, `SELECT MAX(at) FROM notifications WHERE rule = ?`, string(rule)).Scan(&at)
	if err != nil {
		return time.Time{}, fmt.Errorf("sqlite: last notification of %s: %w", rule, err)
	}
	return fromNullMillis(at), nil
}
