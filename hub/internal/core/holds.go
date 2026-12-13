package core

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"slices"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Pauses, pins and the paused queue (ADR-0022): what the publish step and
// Rules share.

// Hooks tell the rest of the hub what a use case changed, after its commit.
// Wake, Changed and Unauthorized never block, and a nil one does nothing.
type Hooks struct {
	// Wake wakes the dispatcher, as after a resume releases deliveries;
	// cmd passes Dispatcher.Notify.
	Wake func()
	// Changed reports an event whose delivery moved, for the Events feed's
	// live rows (ADR-0015 §7); cmd passes Activity.Changed.
	Changed func(domain.EventID)
	// Unauthorized reports the serving token of an MCP app whose OAuth
	// grant's access token the server refused with 401, on a call or a
	// sync, so it is refreshed (ADR-0034 §9); cmd passes
	// Refresher.Trigger.
	Unauthorized func(domain.TokenID)
	// Revoke asks the authorization servers of the OAuth grants a commit
	// removed to revoke their tokens, best effort, and returns when they
	// answered or gave up, within 10 seconds (ADR-0034 §10); cmd passes
	// Revoker.Revoke.
	Revoke func(context.Context, []domain.OAuthGrant)
}

func (h Hooks) unauthorized(token domain.TokenID) {
	if h.Unauthorized != nil {
		h.Unauthorized(token)
	}
}

func (h Hooks) revoke(ctx context.Context, grants []domain.OAuthGrant) {
	if h.Revoke != nil && len(grants) > 0 {
		h.Revoke(ctx, grants)
	}
}

func (h Hooks) wake() {
	if h.Wake != nil {
		h.Wake()
	}
}

func (h Hooks) changed(ids []domain.EventID) {
	if h.Changed == nil {
		return
	}
	for _, id := range ids {
		h.Changed(id)
	}
}

// auditIDs makes the ids of a write's audit entries when it can't tell how
// many it needs before its Update: each is drawn from one seed and its
// number, so a retried Update makes the same ones.
type auditIDs struct {
	now  time.Time
	seed [sha256.Size]byte
	n    uint64
}

// newAuditIDs draws the seed of the ids of entries made at now.
func newAuditIDs(now time.Time, read func([]byte) error) (*auditIDs, error) {
	ids := &auditIDs{now: now}
	if err := read(ids.seed[:]); err != nil {
		return nil, err
	}
	return ids, nil
}

// reset starts the ids over, at the start of each run of an Update's
// function.
func (p *auditIDs) reset() { p.n = 0 }

// notification makes the id of a notification made at the same time, from
// the same seed, as the entries' ids.
func (p *auditIDs) notification() domain.NotificationID {
	p.n++
	h := sha256.New()
	h.Write(p.seed[:])
	_ = binary.Write(h, binary.BigEndian, p.n)
	var b [domain.EventRandomBytes]byte
	copy(b[:], h.Sum(nil))
	return domain.NewNotificationID(p.now, b)
}

func (p *auditIDs) next() domain.AuditID {
	p.n++
	h := sha256.New()
	h.Write(p.seed[:])
	_ = binary.Write(h, binary.BigEndian, p.n)
	var b [domain.AuditRandomBytes]byte
	copy(b[:], h.Sum(nil))
	return domain.NewAuditID(p.now, b)
}

// held is what a write did to pauses, pins and the paused queue, for the
// caller to publish after its commit.
type held struct {
	// events are those whose delivery moved: held, released or dropped.
	events []domain.EventID
	// changed reports whether a pause or a pin changed: TopicRules.
	changed bool
	// released reports whether a resume released deliveries: wake.
	released bool
	// notified reports whether a notification was stored: TopicNotifications
	// wakes the worker that sends it.
	notified bool
}

// notify publishes what h changed, after the commit.
func (h held) notify(feed *Feed, hooks Hooks) {
	if h.changed {
		feed.Publish(TopicRules)
	}
	hooks.changed(h.events)
	if h.released {
		hooks.wake()
	}
	if h.notified {
		feed.Publish(TopicNotifications)
	}
}

// holdWriter changes pauses and pins inside one Update, and keeps the
// paused queue's invariant as it does: a rule's first pause holds its
// pending deliveries, and its last one ending releases its paused ones,
// due now, under the active revision (ADR-0022 §4, §6).
type holdWriter struct {
	tx       Tx
	now      time.Time
	revision int
	pauses   []domain.RulePause
	pins     []domain.RulePin
	held
}

// newHoldWriter reads every pause and pin, and the active revision.
func newHoldWriter(ctx context.Context, tx Tx, now time.Time) (*holdWriter, error) {
	w := &holdWriter{tx: tx, now: now}
	var err error
	if w.pauses, err = tx.RulePauses(ctx); err != nil {
		return nil, err
	}
	if w.pins, err = tx.RulePins(ctx); err != nil {
		return nil, err
	}
	if w.revision, err = tx.RuleSetRevision(ctx); err != nil {
		return nil, err
	}
	return w, nil
}

// paused reports whether rule has a pause.
func (w *holdWriter) paused(rule domain.RuleID) bool {
	return slices.ContainsFunc(w.pauses, func(p domain.RulePause) bool { return p.Rule == rule })
}

// pauseAt returns rule's pause at app, "" for the manual one.
func (w *holdWriter) pauseAt(rule domain.RuleID, app domain.AppID) (domain.RulePause, bool) {
	i := slices.IndexFunc(w.pauses, func(p domain.RulePause) bool { return p.Rule == rule && p.App == app })
	if i < 0 {
		return domain.RulePause{}, false
	}
	return w.pauses[i], true
}

// pinAt returns rule's pin at app.
func (w *holdWriter) pinAt(rule domain.RuleID, app domain.AppID) (domain.RulePin, bool) {
	i := slices.IndexFunc(w.pins, func(p domain.RulePin) bool { return p.Rule == rule && p.App == app })
	if i < 0 {
		return domain.RulePin{}, false
	}
	return w.pins[i], true
}

// pinsOf returns rule's pins, by app.
func (w *holdWriter) pinsOf(rule domain.RuleID) []domain.RulePin {
	var out []domain.RulePin
	for _, p := range w.pins {
		if p.Rule == rule {
			out = append(out, p)
		}
	}
	return out
}

// pause stores p, replacing the rule's pause at its app. When that pauses
// a running rule, it holds the rule's pending deliveries.
func (w *holdWriter) pause(ctx context.Context, p domain.RulePause) error {
	running := !w.paused(p.Rule)
	if err := w.tx.PutRulePause(ctx, p); err != nil {
		return err
	}
	w.pauses = slices.DeleteFunc(w.pauses, func(q domain.RulePause) bool { return q.Rule == p.Rule && q.App == p.App })
	w.pauses = append(w.pauses, p)
	w.changed = true
	if !running {
		return nil
	}
	events, err := w.tx.HoldDeliveries(ctx, p.Rule)
	w.events = append(w.events, events...)
	return err
}

// endPause ends rule's pause at app, if it has one. It reports whether that
// resumed the rule, and how many deliveries it released.
func (w *holdWriter) endPause(ctx context.Context, rule domain.RuleID, app domain.AppID) (resumed bool, released int, err error) {
	if _, ok := w.pauseAt(rule, app); !ok {
		return false, 0, nil
	}
	if err := w.tx.DeleteRulePause(ctx, rule, app); err != nil {
		return false, 0, err
	}
	w.pauses = slices.DeleteFunc(w.pauses, func(p domain.RulePause) bool { return p.Rule == rule && p.App == app })
	w.changed = true
	if w.paused(rule) {
		return false, 0, nil
	}
	events, err := w.tx.ReleaseDeliveries(ctx, rule, w.revision, w.now)
	if err != nil {
		return false, 0, err
	}
	w.events = append(w.events, events...)
	w.released = w.released || len(events) > 0
	return true, len(events), nil
}

// pin stores p, replacing the rule's pin at its app.
func (w *holdWriter) pin(ctx context.Context, p domain.RulePin) error {
	if err := w.tx.PutRulePin(ctx, p); err != nil {
		return err
	}
	w.pins = slices.DeleteFunc(w.pins, func(q domain.RulePin) bool { return q.Rule == p.Rule && q.App == p.App })
	w.pins = append(w.pins, p)
	w.changed = true
	return nil
}

// unpin ends rule's pin at app.
func (w *holdWriter) unpin(ctx context.Context, rule domain.RuleID, app domain.AppID) error {
	if err := w.tx.DeleteRulePin(ctx, rule, app); err != nil {
		return err
	}
	w.pins = slices.DeleteFunc(w.pins, func(p domain.RulePin) bool { return p.Rule == rule && p.App == app })
	w.changed = true
	return nil
}

// drop ends every pause and pin of a removed rule and fails its paused
// deliveries as rule_removed. It returns the pins it ended.
func (w *holdWriter) drop(ctx context.Context, rule domain.RuleID) ([]domain.RulePin, error) {
	pins := w.pinsOf(rule)
	for _, p := range pins {
		if err := w.unpin(ctx, rule, p.App); err != nil {
			return nil, err
		}
	}
	if !w.paused(rule) {
		return pins, nil
	}
	for _, p := range slices.Clone(w.pauses) {
		if p.Rule != rule {
			continue
		}
		if err := w.tx.DeleteRulePause(ctx, rule, p.App); err != nil {
			return nil, err
		}
	}
	w.pauses = slices.DeleteFunc(w.pauses, func(p domain.RulePause) bool { return p.Rule == rule })
	w.changed = true
	events, err := w.tx.DropDeliveries(ctx, rule)
	w.events = append(w.events, events...)
	return pins, err
}

// ruleApps names each rule's apps, for the audit entries about them.
func ruleApps(rules []domain.Rule) domain.RuleApps {
	out := domain.RuleApps{}
	for _, r := range rules {
		out[r.ID] = []domain.AppID{r.On.App, r.Call.App}
	}
	return out
}

// activeSet returns the compiled active rule set, from cache when it holds
// the active revision, or nil when no set was ever applied.
func activeSet(ctx context.Context, tx ReadTx, cache *ruleSets) (*compiledSet, error) {
	revision, err := tx.RuleSetRevision(ctx)
	if err != nil || revision == 0 {
		return nil, err
	}
	if set := cache.lookup(revision); set != nil {
		return set, nil
	}
	stored, err := tx.ActiveRuleSet(ctx)
	if err != nil {
		return nil, err
	}
	return cache.compile(stored)
}

// publishHolds is the publish step's part of ADR-0022 §3. It runs after
// the app's new current version is stored: it compares that version with
// the previous one and every active rule that uses the app, stores the
// app's check and writes contract.published when the version is new, then
// pauses the rules a breaking change affects, and resumes and unpins those
// the app works for again, with the audit entries of each.
type publishHolds struct {
	contracts *contracts
	ruleSets  *ruleSets
}

// published is a publish publishHolds runs for.
type published struct {
	// prev is the app's version before, nil for its first, and next its
	// current one now.
	prev *domain.ManifestRecord
	next domain.ManifestRecord
	// created reports a new version, which gets contract.published by who,
	// or by the hub when who is nil.
	created bool
	who     *domain.Principal
	now     time.Time
}

// publishResult is what publishHolds did: the app's rules after it, for
// koopla pair, and what it held.
type publishResult struct {
	rules domain.AppRules
	held
}

func (h publishHolds) run(ctx context.Context, tx Tx, p published, ids *auditIDs) (publishResult, error) {
	set, err := activeSet(ctx, tx, h.ruleSets)
	if err != nil {
		return publishResult{}, err
	}
	var using []domain.Rule
	if set != nil {
		using = set.using(p.next.App)
	}
	out := publishResult{rules: domain.AppRules{Using: len(using), Paused: []domain.PausedRule{}}}
	moved := p.prev != nil && p.prev.Version.String() != p.next.Version.String()

	var report domain.CompatReport
	after, err := h.contracts.get(p.next.Manifest)
	if err != nil {
		return publishResult{}, err
	}
	if moved {
		before, err := h.contracts.get(p.prev.Manifest)
		if err != nil {
			return publishResult{}, err
		}
		if report, err = domain.CompareContracts(before, after, using); err != nil {
			return publishResult{}, err
		}
		check := domain.AppCheck{App: p.next.App, Version: p.next.Version, Against: p.prev.Version, Report: report}
		if err := tx.PutAppCheck(ctx, check); err != nil {
			return publishResult{}, err
		}
	}
	if p.created {
		var previous *domain.Version
		if p.prev != nil {
			previous = &p.prev.Version
		}
		entry, err := domain.NewContractPublishedAuditEntry(ids.next(), p.now, p.who, p.next.App, p.next.Version, previous, report)
		if err != nil {
			return publishResult{}, err
		}
		if err := appendAudit(ctx, tx, entry); err != nil {
			return publishResult{}, err
		}
	}

	w, err := newHoldWriter(ctx, tx, p.now)
	if err != nil {
		return publishResult{}, err
	}
	if moved {
		if err := h.hold(ctx, tx, w, p, after, report, using, ids); err != nil {
			return publishResult{}, err
		}
	}
	for _, r := range using {
		if pause, ok := w.pauseAt(r.ID, p.next.App); ok {
			out.rules.Paused = append(out.rules.Paused, domain.PausedRule{Rule: r.ID, On: r.On, Call: r.Call, Findings: pause.Findings})
		}
	}
	out.held = w.held
	return out, nil
}

// hold applies HoldChanges' outcome for the app's move from p.prev to
// p.next, and writes its audit entries: one rule.paused naming every rule
// it newly paused, one rule.resumed naming every rule it resumed, and one
// rule.unpinned per pin it ended.
func (h publishHolds) hold(ctx context.Context, tx Tx, w *holdWriter, p published, after *domain.Contract,
	report domain.CompatReport, using []domain.Rule, ids *auditIDs,
) error {
	version := func(v domain.Version) (*domain.Contract, error) {
		m, err := tx.Manifest(ctx, p.next.App, v.String())
		if err != nil {
			return nil, err
		}
		return h.contracts.get(m.Manifest)
	}
	outcome, err := domain.HoldChanges(p.prev.Version, after, using, w.pauses, w.pins, version, p.now)
	if err != nil {
		return err
	}
	apps := ruleApps(using)

	var paused, resumed []domain.RuleID
	for _, pause := range outcome.Pause {
		if _, had := w.pauseAt(pause.Rule, pause.App); !had {
			paused = append(paused, pause.Rule)
		}
		if err := w.pause(ctx, pause); err != nil {
			return err
		}
	}
	released := 0
	for _, pause := range outcome.Restore {
		ok, n, err := w.endPause(ctx, pause.Rule, pause.App)
		if err != nil {
			return err
		}
		if ok {
			resumed = append(resumed, pause.Rule)
			released += n
		}
	}
	for _, pin := range outcome.Unpin {
		if err := w.unpin(ctx, pin.Rule, pin.App); err != nil {
			return err
		}
	}

	var entries []domain.AuditEntry
	if len(paused) > 0 {
		e, err := domain.NewContractPausedAuditEntry(ids.next(), p.now, paused, p.next.App, p.next.Version, p.prev.Version, apps)
		if err != nil {
			return err
		}
		entries = append(entries, e)
	}
	if len(resumed) > 0 {
		e, err := domain.NewResumedAuditEntry(ids.next(), p.now, nil, resumed, domain.ResumeRestored, released, apps)
		if err != nil {
			return err
		}
		entries = append(entries, e)
	}
	for _, pin := range outcome.Unpin {
		e, err := domain.NewUnpinnedAuditEntry(ids.next(), p.now, nil, pin, domain.UnpinCompatible, apps)
		if err != nil {
			return err
		}
		entries = append(entries, e)
	}
	for _, e := range entries {
		if err := appendAudit(ctx, tx, e); err != nil {
			return err
		}
	}
	if len(paused) > 0 {
		// The same publish breaks the rules and pauses them, so one
		// notification says both (ADR-0038 §6).
		previous := p.prev.Version.String()
		broke := domain.NewContractBroke(ids.notification(), p.now, domain.ContractBrokeData{
			App: p.next.App, Version: p.next.Version.String(), Previous: &previous, Paused: paused,
			Findings: domain.BreakingFindings(report),
		})
		if err := recordNotification(ctx, tx, broke); err != nil {
			return err
		}
		w.notified = true
	}
	return nil
}
