package core_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// fakeNotifier records what it sends on one channel, and fails with err while
// err is set.
type fakeNotifier struct {
	mu   sync.Mutex
	err  error
	sent []sentOne
}

type sentOne struct {
	to domain.NotificationTarget
	n  domain.Notification
}

func (s *fakeNotifier) Send(_ context.Context, to domain.NotificationTarget, n domain.Notification) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return s.err
	}
	s.sent = append(s.sent, sentOne{to, n})
	return nil
}

func (s *fakeNotifier) fail(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.err = err
}

func (s *fakeNotifier) all() []sentOne {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.sent)
}

// notifyHub is a ruleHub with Notifications and a sender for each channel.
type notifyHub struct {
	*ruleHub
	notifications *core.Notifications
	senders       map[domain.Channel]*fakeNotifier
	owner         domain.Principal
}

func newNotifyHub(t *testing.T) *notifyHub {
	t.Helper()
	h := &notifyHub{ruleHub: newRuleHub(t), senders: map[domain.Channel]*fakeNotifier{}}
	senders := map[domain.Channel]core.NotificationSender{}
	for _, c := range domain.Channels() {
		h.senders[c] = &fakeNotifier{}
		senders[c] = h.senders[c]
	}
	h.notifications = core.NewNotifications(h.store, h.feed, h.clock.Now, streamRandom(11), testSealingKey, senders,
		core.EmailSetup{Configured: true, From: "koopla@acme.io"}, func() string { return "hub.local" }, "https://hub.example.com", h.logger())
	h.owner = h.operator
	return h
}

func (h *notifyHub) set(t *testing.T, channel domain.Channel, req domain.ChannelRequest) core.ChannelStatus {
	t.Helper()
	status, err := h.notifications.SetChannel(t.Context(), h.owner, channel, req)
	if err != nil {
		t.Fatalf("SetChannel %s: %v", channel, err)
	}
	return status
}

// drain runs the worker until nothing is left to send, the way Run does when
// woken: it runs, then stops.
func (h *notifyHub) drain(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { h.notifications.Run(ctx); close(done) }()
	// Run drains each channel once before it waits.
	time.Sleep(150 * time.Millisecond)
	cancel()
	<-done
}

func kinds(k ...domain.NotificationKind) []domain.NotificationKind { return k }

// TestContractBrokeIsStoredWithTheChange: the publish that pauses a rule
// stores one notification, with a delivery on each channel enabled for the
// kind at that moment, and the worker sends it (ADR-0038 §6).
func TestContractBrokeIsStoredWithTheChange(t *testing.T) {
	t.Parallel()
	h := newNotifyHub(t)
	h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke), URL: "https://hooks.slack.com/services/T0/B0/secret"})
	h.set(t, domain.ChannelWebhook, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyRuleFailing), URL: "https://hooks.example.com/k"})
	h.set(t, domain.ChannelEmail, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke, domain.NotifyRuleFailing)})
	h.apply(t, quickstartRule)
	h.publish(t, invoicerNoCurrency("2.0.0"))
	h.drain(t)

	slack := h.senders[domain.ChannelSlack].all()
	if len(slack) != 1 || slack[0].n.Kind != domain.NotifyContractBroke {
		t.Fatalf("slack got %+v, want one contract_broke", slack)
	}
	broke := slack[0].n.Broke
	if broke.App != "invoicer" || broke.Version != "2.0.0" || *broke.Previous != "1.2.0" || !slices.Equal(broke.Paused, []domain.RuleID{"invoice-on-order"}) || broke.Findings < 1 {
		t.Errorf("data = %+v", broke)
	}
	if got := slack[0].to; got.URL.Reveal() != "https://hooks.slack.com/services/T0/B0/secret" || got.Hub != "hub.local" || got.PublicURL != "https://hub.example.com" {
		t.Errorf("target = %+v, want the opened URL, the hub's name and its public URL", got)
	}
	if got := h.senders[domain.ChannelWebhook].all(); len(got) != 0 {
		t.Errorf("the webhook is on for rule_failing only, and got %+v", got)
	}
	// Email goes to owners and editors: nobody is a member here, so there is
	// no one to send it to, and the delivery is done.
	if got := h.senders[domain.ChannelEmail].all(); len(got) != 0 {
		t.Errorf("email with no members was sent: %+v", got)
	}

	// A channel turned on afterwards is not told about what already happened.
	h.set(t, domain.ChannelWebhook, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke, domain.NotifyRuleFailing)})
	h.drain(t)
	if got := h.senders[domain.ChannelWebhook].all(); len(got) != 0 {
		t.Errorf("a channel enabled later sent an old notification: %+v", got)
	}
}

// TestRuleFailingAtTheSixthFailure: the sixth failed call in 10 minutes
// stores a notification, a seventh doesn't, and an hour later the rule can
// be reported again.
func TestRuleFailingAtTheSixthFailure(t *testing.T) {
	t.Parallel()
	h := newNotifyHub(t)
	h.set(t, domain.ChannelWebhook, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyRuleFailing), URL: "https://hooks.example.com/k"})
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		a := answer(req.ID, `"error":{"code":-32603,"message":"boom"}`)
		a.Error = &domain.AppError{Code: -32603, Message: "boom"}
		return a, nil
	})
	fail := func() {
		t.Helper()
		h.call(t, createInvoice(domain.CallMeta{Rule: "invoice-on-order", Event: "evt_1"}))
		h.clock.Advance(time.Second)
	}
	for range 5 {
		fail()
	}
	h.drain(t)
	if got := h.senders[domain.ChannelWebhook].all(); len(got) != 0 {
		t.Fatalf("5 failures sent %+v, want nothing: the threshold is above 5", got)
	}
	fail()
	h.drain(t)
	got := h.senders[domain.ChannelWebhook].all()
	if len(got) != 1 {
		t.Fatalf("the 6th failure sent %d notifications, want 1", len(got))
	}
	failing := got[0].n.Failing
	if failing.Rule != "invoice-on-order" || failing.Failures != 6 || failing.Window != "10m" || failing.App != "invoicer" ||
		failing.Action != "create_invoice" || failing.Outcome != domain.CallAppError {
		t.Errorf("data = %+v", failing)
	}
	fail()
	fail()
	h.drain(t)
	if n := len(h.senders[domain.ChannelWebhook].all()); n != 1 {
		t.Errorf("more failures within the hour sent %d notifications, want still 1", n)
	}

	h.clock.Advance(domain.FailingQuiet)
	for range 6 {
		fail()
	}
	h.drain(t)
	if n := len(h.senders[domain.ChannelWebhook].all()); n != 2 {
		t.Errorf("after the quiet hour, %d notifications, want 2", n)
	}
	// Calls that no rule made, and failures outside the window, count for nothing.
	for range 8 {
		h.call(t, createInvoice(domain.CallMeta{}))
	}
	h.drain(t)
	if n := len(h.senders[domain.ChannelWebhook].all()); n != 2 {
		t.Errorf("calls with no rule changed the count: %d", n)
	}
}

// TestDeliveryRetriesAndGivesUp: a failure is retried after the backoff, a
// notification that is 24 hours old is given up, and the channel says
// failing, with why, until a delivery goes through.
func TestDeliveryRetriesAndGivesUp(t *testing.T) {
	t.Parallel()
	h := newNotifyHub(t)
	h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke), URL: "https://hooks.slack.com/services/T0/B0/secret"})
	slack := h.senders[domain.ChannelSlack]
	slack.fail(&domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: 503})
	h.apply(t, quickstartRule)
	h.publish(t, invoicerNoCurrency("2.0.0"))

	status := func() core.ChannelStatus {
		t.Helper()
		all, err := h.notifications.Read(t.Context(), h.operator)
		if err != nil {
			t.Fatal(err)
		}
		return all[1]
	}
	h.drain(t)
	if s := status(); s.State != domain.ChannelFailing || s.LastError != "http_status 503" || s.Origin != "https://hooks.slack.com" {
		t.Errorf("after a failed send: %+v, want failing with http_status 503", s)
	}
	// It isn't due again before the backoff.
	slack.fail(nil)
	h.drain(t)
	if got := slack.all(); len(got) != 0 {
		t.Errorf("a retry went out before its backoff: %+v", got)
	}
	h.clock.Advance(domain.Backoff(1, 0))
	h.drain(t)
	if got := slack.all(); len(got) != 1 {
		t.Errorf("after the backoff, sent %d, want 1", len(got))
	}
	if s := status(); s.State != domain.ChannelLive || s.LastError != "" {
		t.Errorf("after it went through: %+v, want live", s)
	}

	// A second notification that never goes through is given up after 24 h.
	slack.fail(errors.New("connection refused"))
	h.publish(t, invoicerNoCurrency("3.0.0"))
	h.apply(t, quickstartRule)
	h.publish(t, invoicerManifest("4.0.0", "http"))
	h.publish(t, invoicerNoCurrency("5.0.0"))
	for range 12 {
		h.clock.Advance(domain.NotificationGiveUp / 10)
		h.drain(t)
	}
	if s := status(); s.State != domain.ChannelFailing || s.LastError != "unreachable" {
		t.Errorf("after giving up: %+v, want failing with unreachable", s)
	}
	slack.fail(nil)
	h.clock.Advance(time.Hour)
	h.drain(t)
	for _, s := range slack.all() {
		if s.n.Broke != nil && s.n.Broke.Version == "5.0.0" {
			t.Errorf("a notification given up after 24 hours was sent later: %+v", s.n.Broke)
		}
	}
}

func TestSetChannel(t *testing.T) {
	t.Parallel()
	h := newNotifyHub(t)
	ctx := t.Context()

	// Slack and the webhook need a URL to be enabled.
	_, err := h.notifications.SetChannel(ctx, h.owner, domain.ChannelSlack, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke)})
	var invalid *domain.InvalidRequestError
	if !errors.As(err, &invalid) || invalid.Area != domain.AreaNotifications {
		t.Errorf("enabling slack with no URL: error = %v, want *InvalidRequestError for notifications", err)
	}
	// A URL is shown by its origin, and audit entries never hold it.
	s := h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke), URL: "https://hooks.slack.com/services/T0/B0/secret"})
	if s.Origin != "https://hooks.slack.com" || !s.Configured || s.State != domain.ChannelLive || !s.Enabled {
		t.Errorf("slack = %+v", s)
	}
	// Without a URL the stored one stays.
	s = h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke, domain.NotifyRuleFailing)})
	if s.Origin != "https://hooks.slack.com" || len(s.Kinds) != 2 {
		t.Errorf("slack after a change of kinds = %+v", s)
	}
	h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: false, Kinds: kinds()})
	entries := h.entriesFrom(t)
	var detail []string
	for _, e := range entries {
		if e.Action == domain.AuditSettingsChanged {
			detail = append(detail, string(e.Detail))
		}
	}
	want := []string{
		`{"setting":"notifications.slack","before":{"enabled":false,"kinds":[],"origin":null},"after":{"enabled":true,"kinds":["contract_broke"],"origin":"https://hooks.slack.com"}}`,
		`{"setting":"notifications.slack","before":{"enabled":true,"kinds":["contract_broke"],"origin":"https://hooks.slack.com"},"after":{"enabled":true,"kinds":["contract_broke","rule_failing"],"origin":"https://hooks.slack.com"}}`,
		`{"setting":"notifications.slack","before":{"enabled":true,"kinds":["contract_broke","rule_failing"],"origin":"https://hooks.slack.com"},"after":{"enabled":false,"kinds":[],"origin":"https://hooks.slack.com"}}`,
	}
	if diff := cmp.Diff(want, detail); diff != "" {
		t.Errorf("settings.changed entries (-want +got):\n%s", diff)
	}
	// Setting what is already set writes nothing.
	before := len(h.entriesFrom(t))
	h.set(t, domain.ChannelSlack, domain.ChannelRequest{Enabled: false, Kinds: kinds()})
	if got := len(h.entriesFrom(t)); got != before {
		t.Errorf("setting a channel as it is wrote %d entries", got-before)
	}

	// Email needs the hub's SMTP setup.
	noMail := core.NewNotifications(h.store, h.feed, h.clock.Now, streamRandom(12), testSealingKey, nil, core.EmailSetup{}, func() string { return "h" }, "", h.logger())
	if _, err := noMail.SetChannel(ctx, h.owner, domain.ChannelEmail, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke)}); !errors.Is(err, domain.ErrEmailNotConfigured) {
		t.Errorf("enabling email without SMTP: error = %v, want ErrEmailNotConfigured", err)
	}
	all, err := noMail.Read(ctx, h.owner)
	if err != nil || len(all) != 3 || all[0].Channel != domain.ChannelEmail || all[0].Configured {
		t.Errorf("Read without SMTP = %+v, %v, want email not configured, first of three", all, err)
	}
	if _, err := h.notifications.SetChannel(ctx, domain.Principal{Kind: domain.PrincipalMember, Role: domain.RoleEditor, Member: "mem_1", Token: "tok_1"}, domain.ChannelSlack, domain.ChannelRequest{}); !isForbidden(err) {
		t.Errorf("an editor set a channel: %v", err)
	}
}

// entriesFrom reads the whole audit log.
func (h *notifyHub) entriesFrom(t *testing.T) []domain.AuditEntry {
	t.Helper()
	var out []domain.AuditEntry
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		out, err = tx.AuditEntriesAfter(t.Context(), 0, 10_000)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// TestEmailGoesToOwnersAndEditors: the recipients are read when the message
// is sent, as the artboard says.
func TestEmailGoesToOwnersAndEditors(t *testing.T) {
	t.Parallel()
	h := newNotifyHub(t)
	members := core.NewMembers(h.store, h.feed, h.clock.Now, streamRandom(13), nil, "https://hub.example.com", false, func() string { return "hub.local" })
	for _, m := range []struct {
		email string
		role  domain.Role
	}{{"viewer@acme.io", domain.RoleViewer}, {"bo@acme.io", domain.RoleEditor}, {"ana@acme.io", domain.RoleOwner}} {
		created, err := members.Invite(t.Context(), h.operator, domain.InviteRequest{Email: m.email, Role: m.role})
		if err != nil {
			t.Fatal(err)
		}
		_, secret, _ := cutLink(created.Link)
		if _, err := members.Accept(t.Context(), secret, ""); err != nil {
			t.Fatal(err)
		}
	}
	h.set(t, domain.ChannelEmail, domain.ChannelRequest{Enabled: true, Kinds: kinds(domain.NotifyContractBroke)})
	h.apply(t, quickstartRule)
	h.publish(t, invoicerNoCurrency("2.0.0"))
	h.drain(t)
	got := h.senders[domain.ChannelEmail].all()
	if len(got) != 1 || !slices.Equal(got[0].to.Recipients, []string{"ana@acme.io", "bo@acme.io"}) {
		t.Errorf("email sent = %+v, want one to ana and bo, and not the viewer", got)
	}
}

func cutLink(link string) (string, string, bool) {
	for i := len(link) - 1; i >= 0; i-- {
		if link[i] == '#' {
			return link[:i], link[i+1:], true
		}
	}
	return link, "", false
}
