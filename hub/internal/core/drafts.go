package core

import (
	"context"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Drafts lists, saves and discards the rules the operator edits in the
// dashboard (ADR-0026 §2). A draft never changes the active set: only
// Rules.Apply does, and it deletes the drafts it lands. Drafts aren't
// audited, since they change nothing the hub does. It is safe for
// concurrent use.
type Drafts struct {
	store Store
	feed  *Feed
	now   func() time.Time
}

// NewDrafts returns Drafts on store that publish TopicRuleDrafts on feed
// after each save or discard.
func NewDrafts(store Store, feed *Feed, now func() time.Time) *Drafts {
	return &Drafts{store: store, feed: feed, now: now}
}

// Draft is a draft as it reads now: Stale when the active rule's digest is
// no longer its base.
type Draft struct {
	domain.RuleDraft
	Stale bool
}

// List returns every draft, by rule id. Only the operator reads them.
func (d *Drafts) List(ctx context.Context, who domain.Principal) ([]Draft, error) {
	if err := who.RequireRole(domain.RoleViewer); err != nil {
		return nil, err
	}
	var out []Draft
	err := d.store.View(ctx, func(tx ReadTx) error {
		active, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		drafts, err := tx.RuleDrafts(ctx)
		if err != nil {
			return err
		}
		digests := recordDigests(active.Rules)
		out = make([]Draft, len(drafts))
		for i, draft := range drafts {
			out[i] = Draft{RuleDraft: draft, Stale: draft.StaleAgainst(digests[draft.Rule])}
		}
		return nil
	})
	return out, err
}

// Save stores body, a RuleDraftRequest, as the draft of rule id, in place
// of any draft it has. Only the operator saves.
//
// It fails with a *domain.InvalidRulesError for a body that breaks its
// definition, a rule with problems of its own or another id
// (rule_mismatch), or a rule equal to the active one (draft_unchanged); an
// error matching domain.ErrRulesNotJSON; a *domain.DraftStaleError when the
// body's base is no longer the active rule's digest; and
// domain.ErrTooManyDrafts for a new draft past domain.MaxRuleDrafts. A rule
// that fails its check against the apps is saved: the preview shows why.
func (d *Drafts) Save(ctx context.Context, who domain.Principal, id domain.RuleID, body []byte) (Draft, error) {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return Draft{}, err
	}
	draft, err := domain.ParseRuleDraft(id, body, d.now(), who.Token)
	if err != nil {
		return Draft{}, err
	}
	err = d.store.Update(ctx, func(tx Tx) error {
		active, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		current := recordDigests(active.Rules)[id]
		if current != "" && draft.Lands(current) {
			return domain.DraftUnchanged(id)
		}
		if draft.StaleAgainst(current) {
			return &domain.DraftStaleError{Rule: id, Digest: current}
		}
		drafts, err := tx.RuleDrafts(ctx)
		if err != nil {
			return err
		}
		exists := slices.ContainsFunc(drafts, func(o domain.RuleDraft) bool { return o.Rule == id })
		if !exists && len(drafts) >= domain.MaxRuleDrafts {
			return domain.ErrTooManyDrafts
		}
		return tx.PutRuleDraft(ctx, draft)
	})
	if err != nil {
		return Draft{}, err
	}
	d.feed.Publish(TopicRuleDrafts)
	return Draft{RuleDraft: draft}, nil
}

// Discard deletes the draft of rule id. It fails with a
// *domain.DraftNotFoundError when there is none. Only the operator
// discards.
func (d *Drafts) Discard(ctx context.Context, who domain.Principal, id domain.RuleID) error {
	if err := who.RequireRole(domain.RoleEditor); err != nil {
		return err
	}
	err := d.store.Update(ctx, func(tx Tx) error {
		deleted, err := tx.DeleteRuleDraft(ctx, id)
		if err != nil {
			return err
		}
		if !deleted {
			return &domain.DraftNotFoundError{Rule: id}
		}
		return nil
	})
	if err != nil {
		return err
	}
	d.feed.Publish(TopicRuleDrafts)
	return nil
}
