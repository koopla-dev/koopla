package core

import (
	"context"
	"errors"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Contracts answers what publishing a manifest would do, without storing
// anything: the dry run of Registry.Publish that koopla test calls
// (ADR-0021 §1).
type Contracts struct {
	store Store
	// ruleSets caches the compiled active rule set, as Events and Access do.
	ruleSets *ruleSets
}

// NewContracts returns Contracts on store.
func NewContracts(store Store) *Contracts {
	return &Contracts{store: store, ruleSets: &ruleSets{}}
}

// Check decides what publishing doc would do with domain.CheckContract,
// against the app's current manifest, the stored manifest with doc's
// version and the active rules, read in one View. It changes nothing: no
// audit entry, nothing on the Feed.
//
// The principal needs contracts:check or contracts:publish before doc is
// parsed, and must be the operator, or a token of the manifest's app,
// after: a *domain.ForbiddenError otherwise. It fails with ParseManifest's
// errors for a manifest that breaks the spec.
func (c *Contracts) Check(ctx context.Context, who domain.Principal, doc []byte) (domain.ContractCheck, error) {
	if err := who.RequireCheck(); err != nil {
		return domain.ContractCheck{}, err
	}
	m, err := domain.ParseManifest(doc)
	if err != nil {
		return domain.ContractCheck{}, err
	}
	if err := who.AuthorizeCheck(m.App); err != nil {
		return domain.ContractCheck{}, err
	}

	var (
		live, same *domain.ManifestRecord
		set        *compiledSet
	)
	err = c.store.View(ctx, func(tx ReadTx) error {
		var err error
		if live, err = currentManifest(ctx, tx, m.App); err != nil {
			return err
		}
		stored, err := tx.Manifest(ctx, m.App, m.Version.String())
		var notFound *domain.NotFoundError
		switch {
		case errors.As(err, &notFound):
		case err != nil:
			return err
		default:
			same = &stored
		}
		revision, err := tx.RuleSetRevision(ctx)
		if err != nil || revision == 0 {
			return err
		}
		if set = c.ruleSets.lookup(revision); set != nil {
			return nil
		}
		active, err := tx.ActiveRuleSet(ctx)
		if err != nil {
			return err
		}
		set, err = c.ruleSets.compile(active)
		return err
	})
	if err != nil {
		return domain.ContractCheck{}, err
	}
	var rules []domain.Rule
	if set != nil {
		rules = set.using(m.App)
	}
	return domain.CheckContract(m, live, same, rules)
}
