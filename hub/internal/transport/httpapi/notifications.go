package httpapi

import (
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and bodies of notification channels (ADR-0037 §6, §8):
// Notifications, NotificationChannel and NotificationChannelRequest in
// hub-api.schema.json.

type channelBody struct {
	Channel    string   `json:"channel"`
	Enabled    bool     `json:"enabled"`
	Kinds      []string `json:"kinds"`
	Configured bool     `json:"configured"`
	Origin     *string  `json:"origin"`
	State      string   `json:"state"`
	LastError  *string  `json:"lastError"`
}

func channelOf(s core.ChannelStatus) channelBody {
	out := channelBody{
		Channel: string(s.Channel), Enabled: s.Enabled, Kinds: make([]string, len(s.Kinds)),
		Configured: s.Configured, State: string(s.State),
	}
	for i, k := range s.Kinds {
		out.Kinds[i] = string(k)
	}
	if s.Origin != "" {
		out.Origin = &s.Origin
	}
	if s.LastError != "" {
		out.LastError = &s.LastError
	}
	return out
}

// readNotifications answers GET /api/v1/notifications.
func (a *api) readNotifications(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	channels, err := a.notifications.Read(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := struct {
		Channels []channelBody `json:"channels"`
	}{Channels: make([]channelBody, len(channels))}
	for i, c := range channels {
		out.Channels[i] = channelOf(c)
	}
	writeJSON(w, http.StatusOK, out)
}

// setNotificationChannel answers PUT /api/v1/notifications/{channel}.
func (a *api) setNotificationChannel(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	channel, err := domain.ParseChannel(r.PathValue("channel"))
	if err != nil {
		writeProblem(w, problemNotFound(r.Method, r.URL.Path))
		return
	}
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseChannelRequest(channel, body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	status, err := a.notifications.SetChannel(r.Context(), who, channel, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, channelOf(status))
}
