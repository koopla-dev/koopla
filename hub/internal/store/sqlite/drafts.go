package sqlite

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Rule drafts and one rule's revisions (ADR-0023 §9,
// migrations/0013_rule_drafts.sql).

func (r readTx) RuleDrafts(ctx context.Context) ([]domain.RuleDraft, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT rule, source, base, digest, document, saved_at, saved_by FROM rule_drafts ORDER BY rule`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: rule drafts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.RuleDraft
	for rows.Next() {
		var (
			d                       domain.RuleDraft
			rule, document, savedBy string
			base                    sql.NullString
			savedAt                 int64
		)
		if err := rows.Scan(&rule, &d.Source, &base, &d.Digest, &document, &savedAt, &savedBy); err != nil {
			return nil, fmt.Errorf("sqlite: rule drafts: %w", err)
		}
		d.Rule, d.Base, d.Document = domain.RuleID(rule), base.String, []byte(document)
		d.SavedAt, d.SavedBy = fromMillis(savedAt), domain.TokenID(savedBy)
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: rule drafts: %w", err)
	}
	return out, nil
}

func (w writeTx) PutRuleDraft(ctx context.Context, d domain.RuleDraft) error {
	_, err := w.tx.ExecContext(ctx, `
INSERT INTO rule_drafts (rule, source, base, digest, document, saved_at, saved_by) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (rule) DO UPDATE SET source = excluded.source, base = excluded.base, digest = excluded.digest,
  document = excluded.document, saved_at = excluded.saved_at, saved_by = excluded.saved_by`,
		string(d.Rule), d.Source, nullString(d.Base), d.Digest, string(d.Document), d.SavedAt.UnixMilli(), string(d.SavedBy))
	if err != nil {
		return fmt.Errorf("sqlite: put the draft of %s: %w", d.Rule, err)
	}
	return nil
}

func (w writeTx) DeleteRuleDraft(ctx context.Context, rule domain.RuleID) (bool, error) {
	res, err := w.tx.ExecContext(ctx, `DELETE FROM rule_drafts WHERE rule = ?`, string(rule))
	if err != nil {
		return false, fmt.Errorf("sqlite: delete the draft of %s: %w", rule, err)
	}
	return changed(res)
}

func (w writeTx) DeleteLandedDrafts(ctx context.Context, rules map[domain.RuleID]string) (int, error) {
	n := 0
	for rule, digest := range rules {
		res, err := w.tx.ExecContext(ctx, `DELETE FROM rule_drafts WHERE rule = ? AND digest = ?`, string(rule), digest)
		if err != nil {
			return 0, fmt.Errorf("sqlite: delete the landed draft of %s: %w", rule, err)
		}
		deleted, err := res.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("sqlite: delete the landed draft of %s: %w", rule, err)
		}
		n += int(deleted)
	}
	return n, nil
}

// ruleRevisionsQuery reads, newest first, the revisions where the rule's
// source or digest differs from the revision before, comparing each with
// LAG over every revision. Revisions are one per apply, so the scan is
// small, and rules is read by its primary key.
const ruleRevisionsQuery = `
SELECT revision, applied_at, commit_ref, source, digest, prev_source, prev_digest FROM (
  SELECT s.revision, s.applied_at, s.commit_ref, r.source, r.digest,
    lag(r.source) OVER w AS prev_source, lag(r.digest) OVER w AS prev_digest
  FROM rule_sets s LEFT JOIN rules r ON r.revision = s.revision AND r.id = ?
  WINDOW w AS (ORDER BY s.revision)
) WHERE source IS NOT prev_source OR digest IS NOT prev_digest
ORDER BY revision DESC LIMIT ?`

func (r readTx) RuleRevisions(ctx context.Context, rule domain.RuleID, limit int) ([]domain.RuleRevision, error) {
	rows, err := r.tx.QueryContext(ctx, ruleRevisionsQuery, string(rule), limit)
	if err != nil {
		return nil, fmt.Errorf("sqlite: revisions of %s: %w", rule, err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.RuleRevision
	for rows.Next() {
		var (
			rev                          domain.RuleRevision
			appliedAt                    int64
			source, digest, prevS, prevD sql.NullString
		)
		if err := rows.Scan(&rev.Revision, &appliedAt, &rev.Commit, &source, &digest, &prevS, &prevD); err != nil {
			return nil, fmt.Errorf("sqlite: revisions of %s: %w", rule, err)
		}
		cur, prev := ruleAt(source, digest), ruleAt(prevS, prevD)
		change, ok := domain.RuleChangeBetween(prev, cur)
		if !ok {
			return nil, fmt.Errorf("sqlite: revisions of %s: revision %d changes nothing", rule, rev.Revision)
		}
		rev.AppliedAt, rev.Change = fromMillis(appliedAt), change
		if cur != nil {
			rev.RuleAt = *cur
		}
		out = append(out, rev)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: revisions of %s: %w", rule, err)
	}
	return out, nil
}

// ruleAt is a revision's rule, or nil when the revision doesn't hold it.
func ruleAt(source, digest sql.NullString) *domain.RuleAt {
	if !digest.Valid {
		return nil
	}
	return &domain.RuleAt{Source: source.String, Digest: digest.String}
}

// textBytes is a nullable TEXT column as bytes: nil for NULL.
func textBytes(s sql.NullString) []byte {
	if !s.Valid {
		return nil
	}
	return []byte(s.String)
}
