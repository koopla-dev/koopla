package slack_test

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/slack"
)

func notification() domain.Notification {
	previous := "3.0.2"
	return domain.NewContractBroke("ntf_x", time.Time{}, domain.ContractBrokeData{
		App: "budget", Version: "3.1.0", Previous: &previous, Paused: []domain.RuleID{"invoice-to-budget", "sync-rows"}, Findings: 4,
	})
}

func receiver(t *testing.T, status int) (url string, body *string) {
	t.Helper()
	var got string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = string(b)
		if r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("Content-Type = %q", r.Header.Get("Content-Type"))
		}
		w.WriteHeader(status)
	}))
	t.Cleanup(s.Close)
	return s.URL, &got
}

// TestBody pins the message of design/specs/dashboard-settings.md §8.1.
func TestBody(t *testing.T) {
	t.Parallel()
	url, body := receiver(t, http.StatusOK)
	to := domain.NotificationTarget{Channel: domain.ChannelSlack, URL: domain.Secret(url), Hub: "hub.local", PublicURL: "https://hub.acme.internal"}
	if err := slack.New(slack.Options{Version: "0.1.0"}).Send(t.Context(), to, notification()); err != nil {
		t.Fatal(err)
	}
	want := `{"text":"budget v3.1.0 breaks 2 rules. The hub paused them.","blocks":[` +
		`{"type":"section","text":{"type":"mrkdwn","text":"*budget* published contract *v3.1.0* (it was v3.0.2). It breaks 2 rules, so the hub paused them: ` + "`invoice-to-budget`, `sync-rows`" + `."}},` +
		`{"type":"context","elements":[{"type":"mrkdwn","text":"hub.local · <https://hub.acme.internal/contracts/budget?from=3.0.2&only=breaking|4 breaking changes>"}]}]}`
	// The body is JSON: compare it as the text it encodes, whichever way
	// < and > are escaped.
	if diff := cmp.Diff(unescape(t, want), unescape(t, *body)); diff != "" {
		t.Errorf("body (-want +got):\n%s", diff)
	}

	// Without a public URL the context line is the hub's name alone.
	to.PublicURL = ""
	if err := slack.New(slack.Options{}).Send(t.Context(), to, notification()); err != nil {
		t.Fatal(err)
	}
	if got := unescape(t, *body); !strings.Contains(string(mustJSON(t, got)), `"text":"hub.local"`) {
		t.Errorf("without a public URL: %s", got)
	}
}

func unescape(t *testing.T, doc string) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal([]byte(doc), &v); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, doc)
	}
	return v
}

func TestFailures(t *testing.T) {
	t.Parallel()
	url, _ := receiver(t, http.StatusNotFound)
	to := domain.NotificationTarget{Channel: domain.ChannelSlack, URL: domain.Secret(url), Hub: "hub.local"}
	err := slack.New(slack.Options{}).Send(t.Context(), to, notification())
	var failed *domain.WebhookError
	if !errors.As(err, &failed) || failed.Code != domain.WebhookHTTPStatus || failed.HTTPStatus != 404 {
		t.Errorf("error = %v, want WebhookError{http_status, 404}", err)
	}
	to.URL = "http://10.0.0.1/hook"
	if err := slack.New(slack.Options{}).Send(t.Context(), to, notification()); !errors.Is(err, domain.ErrURLNotAllowed) {
		t.Errorf("a private address: error = %v, want ErrURLNotAllowed", err)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
