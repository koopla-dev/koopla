package core

import (
	"sync"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// maxConsentsPerCode is how many sign-ins one pairing code may start, so a
// public request can't make the hub register clients without end
// (ADR-0034 §5).
const maxConsentsPerCode = 5

// consentTable holds the hub's sign-ins in memory, never in the store
// (ADR-0034 §5): a restart drops them, and their callbacks then answer
// expired. Each is kept until it expires, finished or not, so a client
// that lost an answer can ask again. Access holds the one table, which
// Consents fills and RevokeToken and superseding empty of their tokens'.
type consentTable struct {
	mu      sync.Mutex
	entries map[domain.ConsentID]*consentEntry
	// byState finds an entry by its OAuth state.
	byState map[string]*consentEntry
}

// consentEntry is one sign-in, with what finishing it needs and gave.
type consentEntry struct {
	consent domain.Consent
	// who started it: the operator for a sign-in from Settings, and the
	// zero principal for a pairing's, whose token acts.
	who domain.Principal
	// running is closed when the callback that claimed the sign-in has
	// finished it, and nil before any did.
	running chan struct{}
	// paired is what a pairing's sign-in paired, for each repeat of the
	// pairing request.
	paired *Paired
	// keepUntil is when prune may forget the sign-in: its expiry, or a
	// minute after its callback finished when that was later.
	keepUntil time.Time
}

// finishedGrace is how long a sign-in whose callback finished after it
// expired is kept, so the pairing's next poll, 2 seconds later, reads what
// the callback did rather than expired.
const finishedGrace = time.Minute

func newConsentTable() *consentTable {
	return &consentTable{entries: map[domain.ConsentID]*consentEntry{}, byState: map[string]*consentEntry{}}
}

// prune forgets every sign-in that has expired at now, unless its callback
// is still running or finished less than finishedGrace ago. The caller
// holds mu.
func (t *consentTable) prune(now time.Time) {
	for id, e := range t.entries {
		if e.inCallback() || now.Before(e.consent.ExpiresAt) || now.Before(e.keepUntil) {
			continue
		}
		delete(t.entries, id)
		delete(t.byState, e.consent.State.Reveal())
	}
}

// pending returns the sign-in pending for target at now: for a pairing,
// started with the same code for the same app and url; for a token, for
// that token.
func (t *consentTable) pending(target domain.ConsentTarget, now time.Time) (domain.Consent, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune(now)
	for _, e := range t.entries {
		if e.consent.For == target && e.consent.Outcome.State == domain.ConsentPending && e.running == nil {
			return e.consent, true
		}
	}
	return domain.Consent{}, false
}

// full reports whether the pairing code whose hash is codeHash has started
// maxConsentsPerCode sign-ins that the hub still has at now, with how long
// until the first of them expires.
func (t *consentTable) full(codeHash string, now time.Time) (retryAfter time.Duration, full bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune(now)
	return t.fullLocked(codeHash, now)
}

func (t *consentTable) fullLocked(codeHash string, now time.Time) (time.Duration, bool) {
	var (
		started int
		first   time.Time
	)
	for _, e := range t.entries {
		if e.consent.For.CodeHash != codeHash {
			continue
		}
		started++
		if first.IsZero() || e.consent.ExpiresAt.Before(first) {
			first = e.consent.ExpiresAt
		}
	}
	return first.Sub(now), started >= maxConsentsPerCode
}

// add keeps a new sign-in, unless its pairing code has started
// maxConsentsPerCode already: ok is false then, with how long until the
// first of those expires.
func (t *consentTable) add(c domain.Consent, who domain.Principal, now time.Time) (retryAfter time.Duration, ok bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune(now)
	if c.For.CodeHash != "" {
		if retryAfter, full := t.fullLocked(c.For.CodeHash, now); full {
			return retryAfter, false
		}
	}
	e := &consentEntry{consent: c, who: who}
	t.entries[c.ID] = e
	t.byState[c.State.Reveal()] = e
	return 0, true
}

// get returns the sign-in id at now, with what it paired.
func (t *consentTable) get(id domain.ConsentID, now time.Time) (domain.Consent, *Paired, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune(now)
	e, ok := t.entries[id]
	if !ok {
		return domain.Consent{}, nil, false
	}
	return e.consent, e.paired, true
}

// claim finds the sign-in whose state is state at now, for its callback.
// A pending one is claimed: claimed is true, and the caller must finish
// it. Otherwise wait is closed once the callback that claimed it has
// finished, or nil when it already had; then read it again with byState.
// ok is false for a state the hub doesn't know.
func (t *consentTable) claim(state domain.Secret, now time.Time) (e consentEntry, claimed bool, wait <-chan struct{}, ok bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.prune(now)
	found, ok := t.byState[state.Reveal()]
	switch {
	case !ok:
		return consentEntry{}, false, nil, false
	case found.consent.Outcome.State != domain.ConsentPending:
		return *found, false, nil, true
	case found.running != nil:
		return *found, false, found.running, true
	}
	found.running = make(chan struct{})
	return *found, true, nil, true
}

// inCallback reports whether a callback has claimed the sign-in and not
// finished it yet.
func (e *consentEntry) inCallback() bool {
	if e.running == nil {
		return false
	}
	select {
	case <-e.running:
		return false
	default:
		return true
	}
}

// finish ends a claimed sign-in at now with outcome, and what it paired,
// and releases callbacks that wait for it. It returns the sign-in as it
// ended.
func (t *consentTable) finish(id domain.ConsentID, outcome domain.ConsentOutcome, paired *Paired, now time.Time) domain.Consent {
	t.mu.Lock()
	defer t.mu.Unlock()
	e, ok := t.entries[id]
	if !ok {
		return domain.Consent{ID: id, Outcome: outcome}
	}
	e.consent.Outcome, e.paired = outcome, paired
	e.keepUntil = now.Add(finishedGrace)
	if e.running != nil {
		close(e.running)
	}
	return e.consent
}

// dropTokens forgets the pending sign-ins for tokens, which were revoked:
// their callbacks answer expired (ADR-0034 §10).
func (t *consentTable) dropTokens(tokens []domain.TokenID) {
	if len(tokens) == 0 {
		return
	}
	drop := map[domain.TokenID]bool{}
	for _, id := range tokens {
		drop[id] = true
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for id, e := range t.entries {
		if drop[e.consent.For.Token] && e.consent.Outcome.State == domain.ConsentPending && e.running == nil {
			delete(t.entries, id)
			delete(t.byState, e.consent.State.Reveal())
		}
	}
}
