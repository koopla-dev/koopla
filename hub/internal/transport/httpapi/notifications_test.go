package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestGoldenNotifications(t *testing.T) {
	t.Parallel()

	put := func(channel, body string) request {
		r := post("/api/v1/notifications/"+channel, body)
		r.method = http.MethodPut
		return r
	}
	const slack = `{"enabled":true,"kinds":["contract_broke","rule_failing"],"url":"https://hooks.slack.com/services/T0/B0/secret"}`
	tests := []struct {
		name string
		def  string
		req  func(t *testing.T, e *env) request
	}{
		{"notifications", "Notifications", func(_ *testing.T, e *env) request { return get("/api/v1/notifications").as(e.operator) }},
		{"notifications-set", "NotificationChannel", func(_ *testing.T, e *env) request { return put("slack", slack).as(e.operator) }},
		{"notifications-set-webhook", "NotificationChannel", func(_ *testing.T, e *env) request {
			return put("webhook", `{"enabled":true,"kinds":["rule_failing"],"url":"http://127.0.0.1:9000/in?key=secret"}`).as(e.operator)
		}},
		{"notifications-set-kinds-sorted", "NotificationChannel", func(_ *testing.T, e *env) request {
			return put("webhook", `{"enabled":false,"kinds":["rule_failing","contract_broke","rule_failing"]}`).as(e.operator)
		}},
		{"notifications-listed", "Notifications", func(t *testing.T, e *env) request {
			e.do(put("slack", slack).as(e.operator))
			return get("/api/v1/notifications").as(e.member(t, "viewer").Secret)
		}},
		{"notifications-url-missing", "Problem", func(_ *testing.T, e *env) request {
			return put("slack", `{"enabled":true,"kinds":["contract_broke"]}`).as(e.operator)
		}},
		{"notifications-slack-http", "Problem", func(_ *testing.T, e *env) request {
			return put("slack", `{"enabled":true,"kinds":[],"url":"http://hooks.slack.com/x"}`).as(e.operator)
		}},
		{"notifications-url-for-email", "Problem", func(_ *testing.T, e *env) request {
			return put("email", `{"enabled":false,"kinds":[],"url":"https://example.com"}`).as(e.operator)
		}},
		{"notifications-kind-invalid", "Problem", func(_ *testing.T, e *env) request {
			return put("slack", `{"enabled":true,"kinds":["app_offline"],"url":"https://hooks.slack.com/x"}`).as(e.operator)
		}},
		{"notifications-email-not-configured", "Problem", func(_ *testing.T, e *env) request {
			return put("email", `{"enabled":true,"kinds":["contract_broke"]}`).as(e.operator)
		}},
		{"notifications-channel-unknown", "Problem", func(_ *testing.T, e *env) request {
			return put("pager", `{"enabled":false,"kinds":[]}`).as(e.operator)
		}},
		{"notifications-forbidden", "Problem", func(t *testing.T, e *env) request {
			return put("slack", slack).as(e.member(t, "editor").Secret)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			checkGolden(t, tt.name, tt.def, e.do(tt.req(t, e)))
		})
	}
}

// TestNotificationURLsAreNeverShown: the API shows a URL by its origin only,
// and neither the audit log nor the hub's log holds it.
func TestNotificationURLsAreNeverShown(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	const url = "https://hooks.slack.com/services/T0/B0/very-secret-key"
	r := post("/api/v1/notifications/slack", `{"enabled":true,"kinds":["contract_broke"],"url":"`+url+`"}`).as(e.operator)
	r.method = http.MethodPut
	if rec := e.do(r); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "very-secret-key") {
		t.Fatalf("set: %d %s", rec.Code, rec.Body)
	}
	for _, path := range []string{"/api/v1/notifications", "/api/v1/audit", "/api/v1/audit/export"} {
		if body := e.do(get(path).as(e.operator)).Body.String(); strings.Contains(body, "very-secret-key") || strings.Contains(body, "T0/B0") {
			t.Errorf("%s shows the URL: %s", path, body)
		}
	}
	if strings.Contains(e.logs.String(), "very-secret-key") {
		t.Errorf("the log holds the URL:\n%s", e.logs)
	}
}
