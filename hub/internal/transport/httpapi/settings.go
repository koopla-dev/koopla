package httpapi

import (
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and bodies of the hub's settings (ADR-0038 §5, §8): Settings
// and SettingsRequest in hub-api.schema.json.

type settingsBody struct {
	Name               string        `json:"name"`
	EventRetentionDays int           `json:"eventRetentionDays"`
	PublicURL          string        `json:"publicUrl"`
	SingleUser         bool          `json:"singleUser"`
	Email              settingsEmail `json:"email"`
}

type settingsEmail struct {
	Configured bool    `json:"configured"`
	From       *string `json:"from"`
}

func settingsOf(v core.SettingsView) settingsBody {
	out := settingsBody{
		Name: v.Name, EventRetentionDays: v.EventRetentionDays, PublicURL: v.PublicURL, SingleUser: v.SingleUser,
		Email: settingsEmail{Configured: v.Email.Configured},
	}
	if v.Email.Configured {
		out.Email.From = &v.Email.From
	}
	return out
}

// readSettings answers GET /api/v1/settings.
func (a *api) readSettings(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	view, err := a.settings.Read(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, settingsOf(view))
}

// updateSettings answers PUT /api/v1/settings.
func (a *api) updateSettings(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseSettingsRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	view, err := a.settings.Update(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, settingsOf(view))
}
