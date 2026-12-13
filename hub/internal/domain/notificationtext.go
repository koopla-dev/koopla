package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

// The words of every message the hub sends (design/specs/dashboard-settings.md
// §8): what happened, what the hub already did, and where to look. They are
// plain text, since the adapters put them in an email, a Slack message and an
// invite email. Links start with the hub's public URL; without one they are
// left out and the message still reads.

// emailWidth is where an email's paragraphs wrap.
const emailWidth = 70

// maxListedRules is how many paused rules an email names before "and N more".
const maxListedRules = 10

func plural(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

// percentEncode escapes s for a URL's path or query: everything but the
// unreserved characters of RFC 3986 becomes %XX.
func percentEncode(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	for i := range len(s) {
		c := s[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("-._~", c) >= 0 {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hex[c>>4])
		b.WriteByte(hex[c&15])
	}
	return b.String()
}

// OutcomeWords is a failed attempt's outcome as the Events page says it.
func OutcomeWords(o CallOutcome) string {
	switch o {
	case CallOutputInvalid:
		return "schema mismatch"
	case CallInputInvalid:
		return "input invalid"
	case CallAppError:
		return "app error"
	case CallBadResponse:
		return "bad response"
	case CallTimeout:
		return "timeout"
	case CallUnreachable:
		return "unreachable"
	case CallRefused:
		return "refused"
	case CallInterrupted:
		return "interrupted"
	case CallOK:
		return "ok"
	default:
		return string(o)
	}
}

// wrap breaks text at word boundaries into lines of at most emailWidth
// characters.
func wrap(text string) string {
	var lines []string
	var line string
	for _, word := range strings.Fields(text) {
		switch {
		case line == "":
			line = word
		case len(line)+1+len(word) > emailWidth:
			lines = append(lines, line)
			line = word
		default:
			line += " " + word
		}
	}
	return strings.Join(append(lines, line), "\n")
}

// Link returns the notification's link into the dashboard, or "" without a
// public URL.
func (n Notification) Link(public string) string {
	if public == "" {
		return ""
	}
	switch {
	case n.Broke != nil:
		link := public + "/contracts/" + percentEncode(string(n.Broke.App))
		if n.Broke.Previous != nil {
			link += "?from=" + percentEncode(*n.Broke.Previous) + "&only=breaking"
		}
		return link
	case n.Failing != nil:
		return public + "/events?rule=" + percentEncode(string(n.Failing.Rule)) + "&status=problems"
	default:
		return ""
	}
}

// LinkText is what a link says in Slack.
func (n Notification) LinkText() string {
	if n.Broke != nil {
		return plural(n.Broke.Findings, "breaking change", "breaking changes")
	}
	return "See the failed calls"
}

// Subject is the email's subject.
func (n Notification) Subject(hub string) string {
	switch {
	case n.Broke != nil:
		return fmt.Sprintf("[%s] %s v%s breaks %s", hub, n.Broke.App, n.Broke.Version, plural(len(n.Broke.Paused), "rule", "rules"))
	case n.Failing != nil:
		return fmt.Sprintf("[%s] %s keeps failing: %s in 10 minutes", hub, n.Failing.Rule, plural(n.Failing.Failures, "failed call", "failed calls"))
	default:
		return "[" + hub + "] a notification"
	}
}

// Short is Slack's text, which is also its notification preview.
func (n Notification) Short() string {
	switch {
	case n.Broke != nil:
		them := "them"
		if len(n.Broke.Paused) == 1 {
			them = "it"
		}
		return fmt.Sprintf("%s v%s breaks %s. The hub paused %s.", n.Broke.App, n.Broke.Version, plural(len(n.Broke.Paused), "rule", "rules"), them)
	case n.Failing != nil:
		return fmt.Sprintf("%s keeps failing: %s in 10 minutes.", n.Failing.Rule, plural(n.Failing.Failures, "failed call", "failed calls"))
	default:
		return "A notification"
	}
}

// SlackSection is the one section of a Slack message, in Slack's mrkdwn.
func (n Notification) SlackSection() string {
	switch {
	case n.Broke != nil:
		b := n.Broke
		was := ""
		if b.Previous != nil {
			was = " (it was v" + *b.Previous + ")"
		}
		them := "them"
		if len(b.Paused) == 1 {
			them = "it"
		}
		rules := make([]string, len(b.Paused))
		for i, r := range b.Paused {
			rules[i] = "`" + string(r) + "`"
		}
		return fmt.Sprintf("*%s* published contract *v%s*%s. It breaks %s, so the hub paused %s: %s.",
			b.App, b.Version, was, plural(len(b.Paused), "rule", "rules"), them, strings.Join(rules, ", "))
	case n.Failing != nil:
		f := n.Failing
		return fmt.Sprintf("*%s* failed %d calls to `%s.%s` in the last 10 minutes. The last one: %s.",
			f.Rule, f.Failures, f.App, f.Action, OutcomeWords(f.Outcome))
	default:
		return ""
	}
}

// EmailBody is the email's plain text.
func (n Notification) EmailBody(hub, public string) string {
	var b strings.Builder
	switch {
	case n.Broke != nil:
		n.brokeBody(&b, public)
	case n.Failing != nil:
		f := n.Failing
		b.WriteString(wrap(fmt.Sprintf("The rule %s failed %d calls to %s.%s in the last 10 minutes. The last one: %s.",
			f.Rule, f.Failures, f.App, f.Action, OutcomeWords(f.Outcome))))
		b.WriteString("\n\n")
		b.WriteString(wrap("The hub keeps retrying each call as its rule says. You won't get another alert for this rule for an hour."))
		b.WriteString("\n")
		if link := n.Link(public); link != "" {
			b.WriteString("\nSee the failed calls:\n" + link + "\n")
		}
	}
	b.WriteString("\n--\n")
	b.WriteString(wrap(fmt.Sprintf("Koopla on %s. You get this because you're an owner or editor.", hub)))
	b.WriteString("\n")
	if public != "" {
		b.WriteString("Owners choose what's sent in Settings › Notifications:\n" + public + "/settings/notifications\n")
	}
	return b.String()
}

func (n Notification) brokeBody(b *strings.Builder, public string) {
	d := n.Broke
	was := ""
	if d.Previous != nil {
		was = " (it was v" + *d.Previous + ")"
	}
	one := len(d.Paused) == 1
	them, they := "them", "these rules"
	if one {
		them, they = "it", "this rule"
	}
	b.WriteString(wrap(fmt.Sprintf("%s published contract v%s%s. It breaks %s, so the hub paused %s:",
		d.App, d.Version, was, plural(len(d.Paused), "rule", "rules"), them)))
	b.WriteString("\n\n")
	for i, rule := range d.Paused {
		if i == maxListedRules {
			fmt.Fprintf(b, "  and %d more\n", len(d.Paused)-maxListedRules)
			break
		}
		b.WriteString("  " + string(rule) + "\n")
	}
	b.WriteString("\n")
	pin := ""
	if d.Previous != nil {
		pin = fmt.Sprintf(", or someone pins %s to v%s", them, *d.Previous)
	}
	works := "with them"
	if one {
		works = "with it"
	}
	b.WriteString(wrap(fmt.Sprintf("Calls to %s wait until %s's contract works %s again%s. Nothing is lost.", they, d.App, works, pin)))
	b.WriteString("\n\n")
	count := plural(d.Findings, "breaking change", "breaking changes")
	if link := n.Link(public); link != "" {
		b.WriteString(count + ":\n" + link + "\n")
	} else {
		b.WriteString(count + ".\n")
	}
}

// WebhookData is a webhook's data: the notification's own, and the hub's
// name and the dashboard link (null without a public URL).
func (n Notification) WebhookData(hub, public string) ([]byte, error) {
	data, err := n.Data()
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	fields["hub"] = jsonString(hub)
	fields["url"] = json.RawMessage("null")
	if l := n.Link(public); l != "" {
		fields["url"] = jsonString(l)
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(fields); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

// jsonString encodes s as a JSON string, leaving & < and > as they are.
func jsonString(s string) json.RawMessage {
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s) // a string always encodes
	return bytes.TrimSuffix(out.Bytes(), []byte("\n"))
}

// InviteSubject is the invite email's subject.
func InviteSubject(m InviteMail) string {
	if m.Reset {
		return "Your new sign-in link for " + m.Hub
	}
	return "You're invited to " + m.Hub + " on Koopla"
}

// InviteBody is the invite email's plain text.
func InviteBody(m InviteMail) string {
	until := m.ExpiresAt.UTC().Format("Jan 2")
	var b strings.Builder
	if m.Reset {
		b.WriteString(wrap(fmt.Sprintf("%s reset your sign-in to %s. Your old token has stopped working. Open this link to get a new one. It works once, until %s:", m.InvitedBy, m.Hub, until)))
		b.WriteString("\n\n" + m.Link + "\n\nIf you didn't expect this, tell an owner of the hub.\n")
	} else {
		b.WriteString(wrap(fmt.Sprintf("%s invited you to %s as %s %s.", m.InvitedBy, m.Hub, article(m.Role), m.Role)))
		b.WriteString("\n\n")
		b.WriteString(wrap("Koopla connects apps by rules kept in git. Open this link to join. It works once, until " + until + ":"))
		b.WriteString("\n\n" + m.Link + "\n\nIf you didn't expect this, you can ignore it.\n")
	}
	b.WriteString("\n--\nKoopla on " + m.Hub + "\n")
	return b.String()
}

func article(r Role) string {
	if r == RoleEditor || r == RoleOwner {
		return "an"
	}
	return "a"
}
