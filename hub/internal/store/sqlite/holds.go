package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/compat"
)

// Pauses, pins, the paused queue and each app's check (ADR-0022 §11,
// migrations/0012_rule_pauses_and_pins.sql).

// The state a delivery about to take :state takes instead: paused, when
// that is pending and its rule has a pause. So no delivery is pending while
// its rule is paused (ADR-0022 §6). pausedNew is for a row being inserted,
// whose rule is :rule, and pausedRow for a row of deliveries being updated.
const (
	pausedNew = `CASE WHEN :state = 'pending' AND EXISTS (SELECT 1 FROM rule_pauses p WHERE p.rule = :rule)
  THEN 'paused' ELSE :state END`
	pausedRow = `CASE WHEN :state = 'pending' AND EXISTS (SELECT 1 FROM rule_pauses p WHERE p.rule = deliveries.rule)
  THEN 'paused' ELSE :state END`
)

func (r readTx) RulePauses(ctx context.Context) ([]domain.RulePause, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT rule, app, cause, good, broken, findings, paused_at, paused_by FROM rule_pauses ORDER BY rule, app`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: rule pauses: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.RulePause
	for rows.Next() {
		var (
			p                      domain.RulePause
			rule, app, cause       string
			good, broken, findings sql.NullString
			pausedBy               sql.NullString
			pausedAt               int64
		)
		if err := rows.Scan(&rule, &app, &cause, &good, &broken, &findings, &pausedAt, &pausedBy); err != nil {
			return nil, fmt.Errorf("sqlite: rule pauses: %w", err)
		}
		p.Rule, p.App, p.Cause = domain.RuleID(rule), domain.AppID(app), domain.PauseCause(cause)
		p.At, p.By = fromMillis(pausedAt), domain.TokenID(pausedBy.String)
		if p.Cause == domain.PauseContract {
			if p.Good, err = domain.ParseVersion(good.String); err != nil {
				return nil, fmt.Errorf("sqlite: pause of %s: good: %w", rule, err)
			}
			if p.Broken, err = domain.ParseVersion(broken.String); err != nil {
				return nil, fmt.Errorf("sqlite: pause of %s: broken: %w", rule, err)
			}
			if p.Findings, err = decodeFindings(findings.String); err != nil {
				return nil, fmt.Errorf("sqlite: pause of %s: %w", rule, err)
			}
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: rule pauses: %w", err)
	}
	return out, nil
}

func (r readTx) RulePins(ctx context.Context) ([]domain.RulePin, error) {
	rows, err := r.tx.QueryContext(ctx,
		`SELECT rule, app, version, pinned_at, pinned_by FROM rule_pins ORDER BY rule, app`)
	if err != nil {
		return nil, fmt.Errorf("sqlite: rule pins: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.RulePin
	for rows.Next() {
		var (
			rule, app, version, by string
			at                     int64
		)
		if err := rows.Scan(&rule, &app, &version, &at, &by); err != nil {
			return nil, fmt.Errorf("sqlite: rule pins: %w", err)
		}
		v, err := domain.ParseVersion(version)
		if err != nil {
			return nil, fmt.Errorf("sqlite: pin of %s: %w", rule, err)
		}
		out = append(out, domain.RulePin{
			Rule: domain.RuleID(rule), App: domain.AppID(app), Version: v, At: fromMillis(at), By: domain.TokenID(by),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: rule pins: %w", err)
	}
	return out, nil
}

func (r readTx) AppCheck(ctx context.Context, app domain.AppID) (domain.ContractCheck, error) {
	var (
		current         string
		against, report sql.NullString
	)
	err := r.tx.QueryRowContext(ctx,
		`SELECT current_version, check_against, check_report FROM apps WHERE app = ?`, string(app),
	).Scan(&current, &against, &report)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ContractCheck{}, &domain.NotFoundError{App: app}
	}
	if err != nil {
		return domain.ContractCheck{}, fmt.Errorf("sqlite: check of %s: %w", app, err)
	}
	out := domain.ContractCheck{App: app}
	if out.Version, err = domain.ParseVersion(current); err != nil {
		return domain.ContractCheck{}, fmt.Errorf("sqlite: check of %s: %w", app, err)
	}
	if !against.Valid {
		return out, nil
	}
	if out.Against, err = domain.ParseVersion(against.String); err != nil {
		return domain.ContractCheck{}, fmt.Errorf("sqlite: check of %s: %w", app, err)
	}
	if out.Report.Findings, err = decodeFindings(report.String); err != nil {
		return domain.ContractCheck{}, fmt.Errorf("sqlite: check of %s: %w", app, err)
	}
	return out, nil
}

func (w writeTx) PutAppCheck(ctx context.Context, check domain.ContractCheck) error {
	var against, report sql.NullString
	if check.Checked() {
		text, err := encodeFindings(check.Report.Findings)
		if err != nil {
			return fmt.Errorf("sqlite: put the check of %s: %w", check.App, err)
		}
		against, report = sql.NullString{String: check.Against.String(), Valid: true}, sql.NullString{String: text, Valid: true}
	}
	res, err := w.tx.ExecContext(ctx,
		`UPDATE apps SET check_against = ?, check_report = ? WHERE app = ? AND current_version = ?`,
		against, report, string(check.App), check.Version.String())
	if err != nil {
		return fmt.Errorf("sqlite: put the check of %s: %w", check.App, err)
	}
	if ok, err := changed(res); err != nil || !ok {
		return errors.Join(err, fmt.Errorf("sqlite: put the check of %s: %s isn't its current version", check.App, check.Version))
	}
	return nil
}

func (w writeTx) PutRulePause(ctx context.Context, p domain.RulePause) error {
	var good, broken, findings sql.NullString
	if p.Cause == domain.PauseContract {
		text, err := encodeFindings(p.Findings)
		if err != nil {
			return fmt.Errorf("sqlite: pause %s: %w", p.Rule, err)
		}
		good = sql.NullString{String: p.Good.String(), Valid: true}
		broken = sql.NullString{String: p.Broken.String(), Valid: true}
		findings = sql.NullString{String: text, Valid: true}
	}
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO rule_pauses (rule, app, cause, good, broken, findings, paused_at, paused_by)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (rule, app) DO UPDATE SET cause = excluded.cause, good = excluded.good, broken = excluded.broken,
		   findings = excluded.findings, paused_at = excluded.paused_at, paused_by = excluded.paused_by`,
		string(p.Rule), string(p.App), string(p.Cause), good, broken, findings, p.At.UnixMilli(), nullString(string(p.By)))
	if err != nil {
		return fmt.Errorf("sqlite: pause %s: %w", p.Rule, err)
	}
	return nil
}

func (w writeTx) DeleteRulePause(ctx context.Context, rule domain.RuleID, app domain.AppID) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM rule_pauses WHERE rule = ? AND app = ?`, string(rule), string(app)); err != nil {
		return fmt.Errorf("sqlite: end a pause of %s: %w", rule, err)
	}
	return nil
}

func (w writeTx) PutRulePin(ctx context.Context, p domain.RulePin) error {
	_, err := w.tx.ExecContext(ctx,
		`INSERT INTO rule_pins (rule, app, version, pinned_at, pinned_by) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (rule, app) DO UPDATE SET version = excluded.version, pinned_at = excluded.pinned_at,
		   pinned_by = excluded.pinned_by`,
		string(p.Rule), string(p.App), p.Version.String(), p.At.UnixMilli(), string(p.By))
	if err != nil {
		return fmt.Errorf("sqlite: pin %s to %s %s: %w", p.Rule, p.App, p.Version, err)
	}
	return nil
}

func (w writeTx) DeleteRulePin(ctx context.Context, rule domain.RuleID, app domain.AppID) error {
	if _, err := w.tx.ExecContext(ctx, `DELETE FROM rule_pins WHERE rule = ? AND app = ?`, string(rule), string(app)); err != nil {
		return fmt.Errorf("sqlite: unpin %s from %s: %w", rule, app, err)
	}
	return nil
}

// moveDeliveries runs an UPDATE of a rule's deliveries and returns the
// events whose delivery it moved.
func (w writeTx) moveDeliveries(ctx context.Context, what, query string, args ...any) ([]domain.EventID, error) {
	rows, err := w.tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("sqlite: %s: %w", what, err)
	}
	defer func() { _ = rows.Close() }()
	var out []domain.EventID
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("sqlite: %s: %w", what, err)
		}
		out = append(out, domain.EventID(id))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("sqlite: %s: %w", what, err)
	}
	return out, nil
}

func (w writeTx) HoldDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error) {
	// deliveries_by_rule finds the rule's rows; only pending ones move.
	return w.moveDeliveries(ctx, "hold the deliveries of "+string(rule),
		`UPDATE deliveries SET state = 'paused', due_at = NULL, changes = changes + 1
		 WHERE rule = ? AND state = 'pending' RETURNING event`, string(rule))
}

func (w writeTx) ReleaseDeliveries(ctx context.Context, rule domain.RuleID, revision int, due time.Time) ([]domain.EventID, error) {
	return w.moveDeliveries(ctx, "release the deliveries of "+string(rule),
		`UPDATE deliveries SET state = 'pending', rule_set = ?, params = NULL, due_at = ?, changes = changes + 1
		 WHERE rule = ? AND state = 'paused' RETURNING event`, revision, due.UnixMilli(), string(rule))
}

func (w writeTx) DropDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error) {
	return w.moveDeliveries(ctx, "drop the deliveries of "+string(rule),
		`UPDATE deliveries SET state = 'failed', reason = 'rule_removed', changes = changes + 1
		 WHERE rule = ? AND state = 'paused' RETURNING event`, string(rule))
}

func (w writeTx) FailUnmapped(ctx context.Context, failed domain.Delivery) (bool, error) {
	call, attempts := failed.Call, failed.Attempts
	text, err := encodeProblems(failed.Problems)
	if err != nil {
		return false, fmt.Errorf("sqlite: fail the map of %s: %w", call, err)
	}
	res, err := w.tx.ExecContext(ctx,
		`UPDATE deliveries SET state = 'failed', reason = 'mapping_error', problems = ?, due_at = NULL, changes = changes + 1
		 WHERE call = ? AND state = 'pending' AND attempts = ? AND params IS NULL AND problems IS NULL`,
		text, string(call), attempts)
	if err != nil {
		return false, fmt.Errorf("sqlite: fail the map of %s: %w", call, err)
	}
	return changed(res)
}

// findingJSON is a CompatFinding as stored: CompatFinding's JSON form in
// hub-api.schema.json.
type findingJSON struct {
	Code   string    `json:"code"`
	Effect string    `json:"effect"`
	At     string    `json:"at"`
	Path   []string  `json:"path"`
	Reason string    `json:"reason"`
	Rules  []useJSON `json:"rules"`
}

type useJSON struct {
	Rule   string   `json:"rule"`
	Fields []string `json:"fields"`
}

func encodeFindings(findings []domain.CompatFinding) (string, error) {
	out := make([]findingJSON, 0, len(findings))
	for _, f := range findings {
		j := findingJSON{
			Code: string(f.Code), Effect: string(f.Effect), At: f.At, Path: append([]string{}, f.Path...),
			Reason: f.Reason, Rules: make([]useJSON, 0, len(f.Rules)),
		}
		for _, u := range f.Rules {
			j.Rules = append(j.Rules, useJSON{Rule: u.Rule, Fields: append([]string{}, u.Fields...)})
		}
		out = append(out, j)
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", fmt.Errorf("encode findings: %w", err)
	}
	return string(b), nil
}

func decodeFindings(text string) ([]domain.CompatFinding, error) {
	var in []findingJSON
	if err := json.Unmarshal([]byte(text), &in); err != nil {
		return nil, fmt.Errorf("decode findings: %w", err)
	}
	out := make([]domain.CompatFinding, 0, len(in))
	for _, j := range in {
		f := compat.Finding{
			Code: compat.Code(j.Code), Effect: compat.Effect(j.Effect), At: j.At, Path: j.Path,
			Reason: j.Reason, Rules: make([]compat.Use, 0, len(j.Rules)),
		}
		for _, u := range j.Rules {
			f.Rules = append(f.Rules, compat.Use{Rule: u.Rule, Fields: u.Fields})
		}
		out = append(out, f)
	}
	return out, nil
}
