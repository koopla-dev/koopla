package sqlite_test

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// testKey seals the URLs of the channels under test.
var testKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{0x4e, 0x01})

func TestNotificationOutbox(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	sealed := domain.SealChannelURL(testKey, [domain.NonceBytes]byte{1}, domain.ChannelSlack, "https://hooks.slack.com/services/T0/B0/k", t0)
	slack := domain.ChannelConfig{
		Channel: domain.ChannelSlack, Enabled: true, Kinds: []domain.NotificationKind{domain.NotifyContractBroke, domain.NotifyRuleFailing},
		Origin: "https://hooks.slack.com", Sealed: &sealed,
	}
	email := domain.ChannelConfig{Channel: domain.ChannelEmail, Enabled: true, Kinds: []domain.NotificationKind{domain.NotifyContractBroke}}

	previous := "1.2.0"
	broke := domain.NewContractBroke("ntf_01M95Z1ZZK6PZ34B899YEHAJMA", t0, domain.ContractBrokeData{
		App: "invoicer", Version: "2.0.0", Previous: &previous, Paused: []domain.RuleID{"b-rule", "a-rule"}, Findings: 3,
	})
	failing := domain.NewRuleFailing("ntf_01M95Z1ZZK6PZ34B899YEHAJMB", t0.Add(time.Minute), domain.RuleFailingData{
		Rule: "a-rule", Failures: 6, App: "invoicer", Action: "create_invoice", Outcome: domain.CallTimeout,
	})
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, step := range []func() error{
			func() error { return tx.PutNotificationChannel(ctx, slack) },
			func() error { return tx.PutNotificationChannel(ctx, email) },
			func() error {
				return tx.AddNotification(ctx, broke, []domain.Channel{domain.ChannelEmail, domain.ChannelSlack})
			},
			func() error { return tx.AddNotification(ctx, failing, []domain.Channel{domain.ChannelSlack}) },
		} {
			if err := step(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	err = store.View(ctx, func(tx core.ReadTx) error {
		channels, err := tx.NotificationChannels(ctx)
		if err != nil {
			return err
		}
		byName := map[domain.Channel]domain.ChannelConfig{}
		for _, c := range channels {
			byName[c.Channel] = c
		}
		if got := byName[domain.ChannelSlack]; got.Origin != slack.Origin || !got.Sends(domain.NotifyRuleFailing) || got.Sealed == nil {
			t.Errorf("slack = %+v", got)
		} else if url, err := got.Sealed.Open(testKey); err != nil || url.Reveal() != "https://hooks.slack.com/services/T0/B0/k" {
			t.Errorf("the stored URL opens to %q, %v", url.Reveal(), err)
		}
		if got := byName[domain.ChannelEmail]; got.Sealed != nil || !got.Configured() || !got.Sends(domain.NotifyContractBroke) || got.Sends(domain.NotifyRuleFailing) {
			t.Errorf("email = %+v", got)
		}

		due, err := tx.DueNotifications(ctx, domain.ChannelSlack, t0.Add(time.Hour), 10)
		if err != nil {
			return err
		}
		if len(due) != 2 || due[0].Notification.ID != broke.ID || due[1].Notification.ID != failing.ID {
			t.Fatalf("slack's due deliveries = %+v, want the two, oldest first", due)
		}
		if diff := cmp.Diff(broke, due[0].Notification); diff != "" {
			t.Errorf("the notification read back (-want +got):\n%s", diff)
		}
		if diff := cmp.Diff(failing, due[1].Notification); diff != "" {
			t.Errorf("the notification read back (-want +got):\n%s", diff)
		}
		if limited, _ := tx.DueNotifications(ctx, domain.ChannelSlack, t0.Add(time.Hour), 1); len(limited) != 1 {
			t.Errorf("a limit of 1 returned %d", len(limited))
		}
		if early, _ := tx.DueNotifications(ctx, domain.ChannelSlack, t0.Add(-time.Second), 10); len(early) != 0 {
			t.Errorf("deliveries due before their notification: %+v", early)
		}
		if next, err := tx.NextNotificationDue(ctx, domain.ChannelEmail); err != nil || !next.Equal(t0) {
			t.Errorf("NextNotificationDue = %v, %v, want %v", next, err, t0)
		}
		if at, err := tx.LastRuleNotification(ctx, "a-rule"); err != nil || !at.Equal(failing.At) {
			t.Errorf("LastRuleNotification = %v, %v, want %v", at, err, failing.At)
		}
		if at, err := tx.LastRuleNotification(ctx, "nope"); err != nil || !at.IsZero() {
			t.Errorf("LastRuleNotification of a rule never reported = %v, %v", at, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// One delivery fails, then goes through; the latest is the newest
	// notification's.
	sent := domain.NotifyDelivery{Notification: broke.ID, Channel: domain.ChannelEmail, State: domain.SendSent, Attempts: 1, SentAt: t0.Add(time.Second)}
	retry := domain.NotifyDelivery{
		Notification: failing.ID, Channel: domain.ChannelSlack, State: domain.SendPending, Attempts: 1,
		NextAt: t0.Add(time.Hour), LastError: "http_status 503",
	}
	err = store.Update(ctx, func(tx core.Tx) error {
		if err := tx.PutNotifyDelivery(ctx, sent); err != nil {
			return err
		}
		if err := tx.PutNotifyDelivery(ctx, retry); err != nil {
			return err
		}
		if err := tx.PutNotifyDelivery(ctx, domain.NotifyDelivery{Notification: "ntf_nope", Channel: domain.ChannelEmail, State: domain.SendSent}); err == nil {
			t.Error("a delivery that doesn't exist was stored")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		latest, err := tx.LatestDeliveries(ctx)
		if err != nil {
			return err
		}
		if latest[domain.ChannelSlack].Notification != failing.ID || latest[domain.ChannelSlack].LastError != "http_status 503" || latest[domain.ChannelSlack].Attempts != 1 {
			t.Errorf("slack's latest = %+v, want the failing one's, retrying", latest[domain.ChannelSlack])
		}
		if latest[domain.ChannelEmail].State != domain.SendSent {
			t.Errorf("email's latest = %+v, want sent", latest[domain.ChannelEmail])
		}
		if _, ok := latest[domain.ChannelWebhook]; ok {
			t.Error("a channel with no delivery has a latest")
		}
		due, err := tx.DueNotifications(ctx, domain.ChannelSlack, t0.Add(30*time.Minute), 10)
		if err != nil || len(due) != 1 || due[0].Notification.ID != broke.ID {
			t.Errorf("due before the retry = %+v, %v, want only the first notification", due, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Pruning deletes a notification with its deliveries.
	err = store.Update(ctx, func(tx core.Tx) error { return tx.DeleteNotifications(ctx, t0.Add(30*time.Second)) })
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		due, err := tx.DueNotifications(ctx, domain.ChannelSlack, t0.Add(48*time.Hour), 10)
		if err != nil || len(due) != 1 || due[0].Notification.ID != failing.ID {
			t.Errorf("after pruning: %+v, %v, want only the newer notification", due, err)
		}
		latest, _ := tx.LatestDeliveries(ctx)
		if _, ok := latest[domain.ChannelEmail]; ok {
			t.Errorf("a pruned notification's delivery is still the latest: %+v", latest[domain.ChannelEmail])
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestFailedCallsCounted(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	record := func(i int, rule string, outcome domain.CallOutcome, at time.Time) domain.CallRecord {
		r := domain.CallRecord{
			ID: domain.CallID(fmt.Sprintf("call_%016d", i)), Attempt: 1, App: "invoicer", Action: "create_invoice",
			Rule: rule, StartedAt: at, Outcome: outcome, Params: []byte(`{}`),
		}
		if outcome == domain.CallRefused {
			r.Reason = domain.RefusedNotServing
		} else {
			r.Duration = time.Millisecond
		}
		if outcome == domain.CallAppError {
			r.ErrorCode = -32603
		}
		return r
	}
	err := store.Update(ctx, func(tx core.Tx) error {
		for i, r := range []domain.CallRecord{
			record(0, "a", domain.CallOK, t0),
			record(1, "a", domain.CallTimeout, t0),
			record(2, "a", domain.CallAppError, t0.Add(time.Minute)),
			record(3, "a", domain.CallInterrupted, t0.Add(time.Minute)),
			record(4, "a", domain.CallRefused, t0.Add(2*time.Minute)),
			record(5, "b", domain.CallTimeout, t0.Add(2*time.Minute)),
			record(6, "a", domain.CallTimeout, t0.Add(-time.Hour)),
		} {
			if err := tx.AddCallRecord(ctx, r); err != nil {
				t.Fatalf("record %d: %v", i, err)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.View(ctx, func(tx core.ReadTx) error {
		got, err := tx.FailedCalls(ctx, "a", t0.Add(-10*time.Minute))
		if err != nil || got != 3 {
			t.Errorf("FailedCalls(a) = %d, %v, want 3: a timeout, an app error and a refusal, in the window", got, err)
		}
		if got, _ := tx.FailedCalls(ctx, "a", t0.Add(90*time.Second)); got != 1 {
			t.Errorf("FailedCalls(a) later = %d, want 1", got)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
