package domain

import (
	"errors"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The hub-wide settings (ADR-0037 §5).

// MaxHubNameLength is the longest hub name, in characters.
const MaxHubNameLength = 64

// RetentionDays are the choices for how long the hub keeps events and call
// records: the Settings artboard's.
var RetentionDays = []int{7, 30, 90}

// DefaultRetentionDays is how long the hub keeps events until an owner
// says otherwise: CallRetention, in days.
const DefaultRetentionDays = 7

// HubSettings are what an owner changes in Settings. The zero value is not
// valid: use DefaultHubSettings.
type HubSettings struct {
	// Name is the hub's name. It is empty while no one named the hub in
	// Settings, and the hub's --name is its name then.
	Name string
	// EventRetentionDays is one of RetentionDays.
	EventRetentionDays int
}

// DefaultHubSettings are the settings of a hub no one has changed.
func DefaultHubSettings() HubSettings {
	return HubSettings{EventRetentionDays: DefaultRetentionDays}
}

// Retention is how long events and call records are kept.
func (s HubSettings) Retention() time.Duration {
	return time.Duration(s.EventRetentionDays) * 24 * time.Hour
}

// SettingsRequest is the body of PUT /api/v1/settings. A nil member is left
// as it is.
type SettingsRequest struct {
	Name               *string
	EventRetentionDays *int
}

// ParseSettingsRequest checks the body of PUT /api/v1/settings and decodes
// it. It returns an *InvalidRequestError, or an error matching
// ErrRequestNotJSON.
func ParseSettingsRequest(doc []byte) (SettingsRequest, error) {
	var d struct {
		Name               *string `json:"name"`
		EventRetentionDays *int    `json:"eventRetentionDays"`
	}
	if err := parseRequest(AreaSettings, "SettingsRequest", doc, &d); err != nil {
		return SettingsRequest{}, err
	}
	if d.Name != nil {
		if err := CheckHubName(*d.Name); err != nil {
			return SettingsRequest{}, &InvalidRequestError{Area: AreaSettings, Problems: []validate.Problem{problem("/name", err.Error())}}
		}
	}
	return SettingsRequest(d), nil
}

// CheckHubName fails when name isn't 1 to 64 characters with no control
// characters.
func CheckHubName(name string) error {
	if n := utf8.RuneCountInString(name); n < 1 || n > MaxHubNameLength {
		return errors.New("a hub name has 1 to 64 characters")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return errors.New("a hub name has no control characters")
		}
	}
	return nil
}

// Apply returns the settings with the request's changes, and the audit
// entries' parts of each: the setting changed, then the value before and
// after. A request that changes nothing returns none.
func (s HubSettings) Apply(req SettingsRequest, hubName string) (HubSettings, []SettingChange) {
	next := s
	var changes []SettingChange
	if req.Name != nil && *req.Name != shownName(s, hubName) {
		changes = append(changes, SettingChange{Setting: AuditHubNameSetting, Before: shownName(s, hubName), After: *req.Name})
		next.Name = *req.Name
	}
	if req.EventRetentionDays != nil && *req.EventRetentionDays != s.EventRetentionDays {
		changes = append(changes, SettingChange{Setting: AuditRetentionSetting, Before: s.EventRetentionDays, After: *req.EventRetentionDays})
		next.EventRetentionDays = *req.EventRetentionDays
	}
	return next, changes
}

// shownName is the name the hub shows: the stored one, or the hub's --name.
func shownName(s HubSettings, hubName string) string {
	if s.Name != "" {
		return s.Name
	}
	return hubName
}

// SettingChange is one setting an update changed, as its audit entry
// records it.
type SettingChange struct {
	Setting       string
	Before, After any
}
