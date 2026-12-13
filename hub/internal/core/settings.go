package core

import (
	"context"
	"io"
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Settings is the hub-wide settings: its name and how long it keeps events
// (ADR-0038 §5). It loads them once at start and replaces its copy after
// each committed change, so hot paths, such as pruning on every event, read
// memory and not the store. The hub is the only process that writes them.
// It is safe for concurrent use.
type Settings struct {
	store    Store
	feed     *Feed
	now      func() time.Time
	random   randomSource
	defaults SettingsDefaults

	mu      sync.RWMutex
	current domain.HubSettings
}

// SettingsDefaults is what the hub's start knows and Settings reports: the
// name of the --name flag, which is the hub's name until an owner sets one,
// the address browsers reach it at, whether it has no members, and the SMTP
// setup of its environment.
type SettingsDefaults struct {
	Name       string
	PublicURL  string
	SingleUser bool
	Email      EmailSetup
}

// EmailSetup is the SMTP setup of the hub's environment.
type EmailSetup struct {
	Configured bool
	// From is the address its messages come from; empty when not configured.
	From string
}

// SettingsView is GET /api/v1/settings.
type SettingsView struct {
	// Name is the name the hub shows: the stored one, or its flag's.
	Name               string
	EventRetentionDays int
	PublicURL          string
	SingleUser         bool
	Email              EmailSetup
}

// NewSettings loads the settings from store. It publishes TopicSettings,
// TopicHub and TopicAudit on feed after a change. now and random are as for
// NewAccess.
func NewSettings(ctx context.Context, store Store, feed *Feed, now func() time.Time, random io.Reader, defaults SettingsDefaults) (*Settings, error) {
	s := &Settings{store: store, feed: feed, now: now, random: randomSource{random: random}, defaults: defaults}
	err := store.View(ctx, func(tx ReadTx) error {
		var err error
		s.current, err = tx.HubSettings(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	return s, nil
}

// Name is the hub's name: the one an owner set in Settings, or else the
// hub's --name.
func (s *Settings) Name() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.shownName()
}

func (s *Settings) shownName() string {
	if s.current.Name != "" {
		return s.current.Name
	}
	return s.defaults.Name
}

// Retention is how long the hub keeps events and call records.
func (s *Settings) Retention() time.Duration {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.current.Retention()
}

func (s *Settings) view() SettingsView {
	return SettingsView{
		Name: s.shownName(), EventRetentionDays: s.current.EventRetentionDays, PublicURL: s.defaults.PublicURL,
		SingleUser: s.defaults.SingleUser, Email: s.defaults.Email,
	}
}

// Read returns the settings.
func (s *Settings) Read(_ context.Context, who domain.Principal) (SettingsView, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return SettingsView{}, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.view(), nil
}

// Update changes the settings the request names, and writes one
// settings.changed entry for each that changed, in the same Update. A name
// change publishes the hub too, so the sidebar updates.
func (s *Settings) Update(ctx context.Context, who domain.Principal, req domain.SettingsRequest) (SettingsView, error) {
	if err := who.RequireRole(domain.RoleOwner); err != nil {
		return SettingsView{}, err
	}
	now := s.now()
	ids := make([]domain.AuditID, 2)
	for i := range ids {
		id, err := s.random.auditID(now)
		if err != nil {
			return SettingsView{}, err
		}
		ids[i] = id
	}
	var (
		next    domain.HubSettings
		changes []domain.SettingChange
	)
	err := s.store.Update(ctx, func(tx Tx) error {
		stored, err := tx.HubSettings(ctx)
		if err != nil {
			return err
		}
		next, changes = stored.Apply(req, s.defaults.Name)
		if len(changes) == 0 {
			return nil
		}
		if err := tx.PutHubSettings(ctx, next); err != nil {
			return err
		}
		for i, change := range changes {
			entry, err := domain.NewSettingChangedAuditEntry(ids[i], now, who, change)
			if err != nil {
				return err
			}
			if err := appendAudit(ctx, tx, entry); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return SettingsView{}, err
	}
	if len(changes) == 0 {
		return s.Read(ctx, who)
	}
	s.mu.Lock()
	s.current = next
	view := s.view()
	s.mu.Unlock()
	s.feed.Publish(TopicSettings)
	s.feed.Publish(TopicAudit)
	for _, c := range changes {
		if c.Setting == domain.AuditHubNameSetting {
			s.feed.Publish(TopicHub)
		}
	}
	return view, nil
}
