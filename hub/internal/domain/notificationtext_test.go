package domain_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

func broke(paused ...domain.RuleID) domain.Notification {
	previous := "3.0.2"
	return domain.NewContractBroke("ntf_x", time.Time{}, domain.ContractBrokeData{
		App: "budget", Version: "3.1.0", Previous: &previous, Paused: paused, Findings: 4,
	})
}

func failing() domain.Notification {
	return domain.NewRuleFailing("ntf_y", time.Time{}, domain.RuleFailingData{
		Rule: "invoice-to-budget", Failures: 6, App: "budget", Action: "add_row", Outcome: domain.CallOutputInvalid,
	})
}

const public = "https://hub.acme.internal"

// TestNotificationEmail pins the messages of design/specs/dashboard-settings.md §8.
func TestNotificationEmail(t *testing.T) {
	t.Parallel()

	wantBroke := `budget published contract v3.1.0 (it was v3.0.2). It breaks 2 rules,
so the hub paused them:

  invoice-to-budget
  sync-rows

Calls to these rules wait until budget's contract works with them
again, or someone pins them to v3.0.2. Nothing is lost.

4 breaking changes:
https://hub.acme.internal/contracts/budget?from=3.0.2&only=breaking

--
Koopla on hub.local. You get this because you're an owner or editor.
Owners choose what's sent in Settings › Notifications:
https://hub.acme.internal/settings/notifications
`
	n := broke("sync-rows", "invoice-to-budget")
	if got := n.EmailBody("hub.local", public); got != wantBroke {
		t.Errorf("contract_broke body (-want +got):\n%s", cmp.Diff(wantBroke, got))
	}
	if got, want := n.Subject("hub.local"), "[hub.local] budget v3.1.0 breaks 2 rules"; got != want {
		t.Errorf("subject = %q, want %q", got, want)
	}

	wantFailing := `The rule invoice-to-budget failed 6 calls to budget.add_row in the
last 10 minutes. The last one: schema mismatch.

The hub keeps retrying each call as its rule says. You won't get
another alert for this rule for an hour.

See the failed calls:
https://hub.acme.internal/events?rule=invoice-to-budget&status=problems

--
Koopla on hub.local. You get this because you're an owner or editor.
Owners choose what's sent in Settings › Notifications:
https://hub.acme.internal/settings/notifications
`
	if got := failing().EmailBody("hub.local", public); got != wantFailing {
		t.Errorf("rule_failing body (-want +got):\n%s", cmp.Diff(wantFailing, got))
	}
	if got, want := failing().Subject("hub.local"), "[hub.local] invoice-to-budget keeps failing: 6 failed calls in 10 minutes"; got != want {
		t.Errorf("subject = %q, want %q", got, want)
	}
}

func TestNotificationEmailVariants(t *testing.T) {
	t.Parallel()

	one := broke("sync-rows").EmailBody("hub.local", "")
	flat := strings.Join(strings.Fields(one), " ")
	for _, want := range []string{"It breaks 1 rule, so the hub paused it:", "Calls to this rule wait until", "works with it again, or someone pins it to v3.0.2", "4 breaking changes.\n"} {
		if !strings.Contains(flat, strings.Join(strings.Fields(want), " ")) {
			t.Errorf("a single rule, no public URL: body lacks %q:\n%s", want, one)
		}
	}
	if strings.Contains(one, "http") || strings.Contains(one, "Settings ›") {
		t.Errorf("without a public URL the message has links:\n%s", one)
	}

	var many []domain.RuleID
	for i := range 13 {
		many = append(many, domain.RuleID("rule-"+string(rune('a'+i))))
	}
	body := broke(many...).EmailBody("hub.local", public)
	if !strings.Contains(body, "  rule-j\n  and 3 more\n") || strings.Contains(body, "rule-k") {
		t.Errorf("13 paused rules: want ten, then \"and 3 more\":\n%s", body)
	}

	first := domain.NewContractBroke("ntf_z", time.Time{}, domain.ContractBrokeData{App: "budget", Version: "1.0.0", Paused: []domain.RuleID{"r"}, Findings: 1})
	if body := first.EmailBody("h", ""); strings.Contains(body, "it was") || strings.Contains(body, "pins") || !strings.Contains(body, "1 breaking change.") {
		t.Errorf("a first contract has no previous version and no pin sentence:\n%s", body)
	}
}

func TestSlackWords(t *testing.T) {
	t.Parallel()

	n := broke("invoice-to-budget", "sync-rows")
	if got, want := n.Short(), "budget v3.1.0 breaks 2 rules. The hub paused them."; got != want {
		t.Errorf("Short = %q, want %q", got, want)
	}
	if got, want := n.SlackSection(), "*budget* published contract *v3.1.0* (it was v3.0.2). It breaks 2 rules, so the hub paused them: `invoice-to-budget`, `sync-rows`."; got != want {
		t.Errorf("SlackSection = %q, want %q", got, want)
	}
	f := failing()
	if got, want := f.Short(), "invoice-to-budget keeps failing: 6 failed calls in 10 minutes."; got != want {
		t.Errorf("Short = %q, want %q", got, want)
	}
	if got, want := f.SlackSection(), "*invoice-to-budget* failed 6 calls to `budget.add_row` in the last 10 minutes. The last one: schema mismatch."; got != want {
		t.Errorf("SlackSection = %q, want %q", got, want)
	}
	if got := n.LinkText(); got != "4 breaking changes" {
		t.Errorf("LinkText = %q", got)
	}
}

func TestInviteEmail(t *testing.T) {
	t.Parallel()

	m := domain.InviteMail{
		Hub: "hub.local", Link: "https://hub.acme.internal/invite#kpl_inv_…", Role: domain.RoleViewer, InvitedBy: "Alex N.",
		ExpiresAt: time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC),
	}
	want := `Alex N. invited you to hub.local as a viewer.

Koopla connects apps by rules kept in git. Open this link to join. It
works once, until Dec 20:

https://hub.acme.internal/invite#kpl_inv_…

If you didn't expect this, you can ignore it.

--
Koopla on hub.local
`
	if got := domain.InviteBody(m); got != want {
		t.Errorf("invite body (-want +got):\n%s", cmp.Diff(want, got))
	}
	if got, want := domain.InviteSubject(m), "You're invited to hub.local on Koopla"; got != want {
		t.Errorf("subject = %q, want %q", got, want)
	}
	m.Reset = true
	if got, want := domain.InviteSubject(m), "Your new sign-in link for hub.local"; got != want {
		t.Errorf("reset subject = %q, want %q", got, want)
	}
	if body := strings.Join(strings.Fields(domain.InviteBody(m)), " "); !strings.Contains(body, "reset your sign-in to hub.local. Your old token has stopped working.") {
		t.Errorf("reset body:\n%s", body)
	}
}

func TestIsFailing(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	for _, tt := range []struct {
		name     string
		failures int
		last     time.Time
		want     bool
	}{
		{"5 failures is not above the threshold", 5, time.Time{}, false},
		{"the 6th failure", 6, time.Time{}, true},
		{"reported 59 minutes ago", 9, now.Add(-59 * time.Minute), false},
		{"reported an hour ago", 9, now.Add(-time.Hour), true},
	} {
		if got := domain.IsFailing(tt.failures, tt.last, now); got != tt.want {
			t.Errorf("%s: IsFailing = %t, want %t", tt.name, got, tt.want)
		}
	}
}
