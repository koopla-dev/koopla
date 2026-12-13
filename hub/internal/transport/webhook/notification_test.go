package webhook_test

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/webhook"
	"github.com/koopla-dev/koopla/spec/callsig"
	"github.com/koopla-dev/koopla/spec/validate"
)

func brokeNotification() domain.Notification {
	previous := "1.2.0"
	return domain.NewContractBroke("ntf_01KBXC3M8N9P0Q1R2S3T4V5W6X", time.Date(2026, 12, 7, 10, 12, 3, 114e6, time.UTC),
		domain.ContractBrokeData{App: "invoicer", Version: "2.0.0", Previous: &previous, Paused: []domain.RuleID{"invoice-on-order"}, Findings: 1})
}

func newNotifier() *webhook.Notifier {
	return webhook.NewNotifier(webhook.Options{Version: "0.1.0", Key: hubKey, Now: func() time.Time { return sentAt }})
}

func sendNotification(t *testing.T, url string, n domain.Notification) error {
	t.Helper()
	to := domain.NotificationTarget{Channel: domain.ChannelWebhook, URL: domain.Secret(url), Hub: "acme-hub", PublicURL: "https://hub.example.com"}
	ctx, cancel := t.Context(), func() {}
	defer cancel()
	return newNotifier().Send(ctx, to, n)
}

// TestNotificationMessage pins the body of a webhook channel: a
// NotificationMessage with the notification's data, the hub's name and the
// link.
func TestNotificationMessage(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusOK)
	if err := sendNotification(t, r.URL, brokeNotification()); err != nil {
		t.Fatal(err)
	}
	body := *r.body.Load()
	if err := validate.HubAPI("NotificationMessage", body); err != nil {
		t.Errorf("the body breaks NotificationMessage: %v\n%s", err, body)
	}
	want := `{"type":"notification.contract_broke","timestamp":"2026-12-07T10:12:03.114Z","data":` +
		`{"app":"invoicer","findings":1,"hub":"acme-hub","paused":["invoice-on-order"],"previous":"1.2.0",` +
		`"url":"https://hub.example.com/contracts/invoicer?from=1.2.0&only=breaking","version":"2.0.0"}}`
	if string(body) != want {
		t.Errorf("body:\n got %s\nwant %s", body, want)
	}
	if id := r.header.Load().Get("webhook-id"); id != "ntf_01KBXC3M8N9P0Q1R2S3T4V5W6X" {
		t.Errorf("webhook-id = %q, want the notification's id", id)
	}

	failing := domain.NewRuleFailing("ntf_01KBXC3M8N9P0Q1R2S3T4V5W6Y", sentAt, domain.RuleFailingData{
		Rule: "invoice-on-order", Failures: 6, App: "invoicer", Action: "create_invoice", Outcome: domain.CallTimeout,
	})
	if err := sendNotification(t, r.URL, failing); err != nil {
		t.Fatal(err)
	}
	if body := *r.body.Load(); validate.HubAPI("NotificationMessage", body) != nil || !strings.Contains(string(body), `"type":"notification.rule_failing"`) ||
		!strings.Contains(string(body), `"window":"10m"`) {
		t.Errorf("rule_failing body = %s", body)
	}
}

// TestNotificationSignature: a notification verifies with
// koopla:notifications, and as neither an audit entry nor a call to an app.
func TestNotificationSignature(t *testing.T) {
	t.Parallel()
	r := newReceiver(t, http.StatusNoContent)
	if err := sendNotification(t, r.URL, brokeNotification()); err != nil {
		t.Fatal(err)
	}
	keys := []callsig.PublicKey{hubKey.PublicKey()}
	header, body := *r.header.Load(), *r.body.Load()
	if err := callsig.Verify(keys, domain.NotificationWebhookEndpoint, header, body, sentAt); err != nil {
		t.Errorf("Verify(koopla:notifications) = %v", err)
	}
	var invalid *callsig.VerifyError
	for _, endpoint := range []string{domain.AuditWebhookEndpoint, "invoicer"} {
		if err := callsig.Verify(keys, endpoint, header, body, sentAt); !errors.As(err, &invalid) {
			t.Errorf("Verify(%s) = %v, want a *VerifyError", endpoint, err)
		}
	}
}

func TestNotificationFailures(t *testing.T) {
	t.Parallel()
	err := sendNotification(t, newReceiver(t, http.StatusBadGateway).URL, brokeNotification())
	var failed *domain.WebhookError
	if !errors.As(err, &failed) || failed.Code != domain.WebhookHTTPStatus || failed.HTTPStatus != http.StatusBadGateway {
		t.Errorf("error = %v, want WebhookError{http_status, 502}", err)
	}
	if err := sendNotification(t, "http://169.254.169.254/latest", brokeNotification()); !errors.Is(err, domain.ErrURLNotAllowed) {
		t.Errorf("a link-local address: error = %v, want ErrURLNotAllowed", err)
	}
}
