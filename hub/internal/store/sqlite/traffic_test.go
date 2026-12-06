package sqlite_test

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
)

// attempt is a record of one attempt with no bodies but its params.
func attempt(id domain.CallID, n int, app domain.AppID, outcome domain.CallOutcome, started time.Time) domain.CallRecord {
	r := domain.CallRecord{
		ID: id, Attempt: n, App: app, Action: "add_row", StartedAt: started, Outcome: outcome,
		Params: []byte(`{}`), Duration: 12 * time.Millisecond, Detail: "a detail the summary drops",
	}
	if outcome == domain.CallRefused {
		r.Reason = domain.RefusedAppNotFound
	}
	if outcome == domain.CallAppError {
		r.ErrorCode, r.HTTPStatus = -32000, 200
	}
	return r
}

func addCalls(t *testing.T, store *sqlite.Store, records ...domain.CallRecord) {
	t.Helper()
	ctx := t.Context()
	err := store.Update(ctx, func(tx core.Tx) error {
		for _, r := range records {
			if err := tx.AddCallRecord(ctx, r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("AddCallRecord: %v", err)
	}
}

// reads is what the four traffic reads return in one View.
type reads struct {
	activity  []domain.CallMinute
	failing   []domain.CallSummary
	lastCalls map[domain.AppID]time.Time
	latest    time.Time
	hasLatest bool
}

func readTraffic(t *testing.T, store *sqlite.Store, since, failingSince time.Time) reads {
	t.Helper()
	ctx := t.Context()
	var out reads
	err := store.View(ctx, func(tx core.ReadTx) error {
		var err error
		if out.activity, err = tx.CallActivity(ctx, since); err != nil {
			return err
		}
		if out.failing, err = tx.FailingCalls(ctx, failingSince); err != nil {
			return err
		}
		if out.lastCalls, err = tx.LastCallTimes(ctx); err != nil {
			return err
		}
		out.latest, out.hasLatest, err = tx.LatestCallAt(ctx)
		return err
	})
	if err != nil {
		t.Fatalf("View: %v", err)
	}
	slices.SortFunc(out.activity, func(a, b domain.CallMinute) int {
		return cmp.Or(cmp.Compare(a.App, b.App), a.Start.Compare(b.Start))
	})
	slices.SortFunc(out.failing, func(a, b domain.CallSummary) int { return cmp.Compare(a.ID, b.ID) })
	return out
}

func TestTrafficReadsOnAnEmptyLog(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "budget", "1.0.0", t0))

	got := readTraffic(t, store, t0.Add(-time.Hour), t0.Add(-15*time.Minute))
	if len(got.activity) != 0 || len(got.failing) != 0 || len(got.lastCalls) != 0 {
		t.Errorf("reads on an empty log = %+v, want none", got)
	}
	if got.hasLatest || !got.latest.IsZero() {
		t.Errorf("LatestCallAt on an empty log = %s, %t; want the zero time and false", got.latest, got.hasLatest)
	}
}

func TestCallActivity(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	since := t0.Add(-time.Hour)

	addCalls(t, store,
		attempt("call_a", 1, "budget", domain.CallOK, since.Add(-time.Millisecond)), // before since: left out
		attempt("call_b", 1, "budget", domain.CallOK, since),                        // minute 0
		attempt("call_c", 1, "budget", domain.CallTimeout, since.Add(59*time.Second+999*time.Millisecond)),
		attempt("call_c", 2, "budget", domain.CallOK, since.Add(time.Minute)), // minute 1: a retry counts
		attempt("call_d", 1, "ghost", domain.CallRefused, since.Add(time.Minute+time.Second)),
		attempt("call_e", 1, "budget", domain.CallOK, since.Add(59*time.Minute+59*time.Second)),
	)
	got := readTraffic(t, store, since, since).activity
	at := func(k int) time.Time { return since.Add(time.Duration(k) * time.Minute) }
	want := []domain.CallMinute{
		{App: "budget", Start: at(0), Attempts: 2},
		{App: "budget", Start: at(1), Attempts: 1},
		{App: "budget", Start: at(59), Attempts: 1},
		{App: "ghost", Start: at(1), Attempts: 1},
	}
	if diff := gocmp.Diff(want, got); diff != "" {
		t.Errorf("CallActivity (-want +got):\n%s", diff)
	}
}

func TestFailingCalls(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	since := t0.Add(-15 * time.Minute)

	failed := attempt("call_failed", 1, "budget", domain.CallAppError, since)
	retried := attempt("call_retried", 2, "budget", domain.CallUnreachable, t0.Add(-time.Minute))
	addCalls(t, store,
		failed,
		attempt("call_early", 1, "budget", domain.CallTimeout, since.Add(-time.Millisecond)),
		attempt("call_ok", 1, "budget", domain.CallOK, t0),
		attempt("call_retried", 1, "budget", domain.CallTimeout, t0.Add(-2*time.Minute)),
		retried,
		attempt("call_healed", 1, "budget", domain.CallTimeout, t0.Add(-2*time.Minute)),
		attempt("call_healed", 2, "budget", domain.CallOK, t0.Add(-time.Minute)),
		// Its latest attempt is in the window, its first is not.
		attempt("call_late", 1, "ghost", domain.CallTimeout, since.Add(-time.Hour)),
		attempt("call_late", 2, "ghost", domain.CallRefused, t0),
	)
	got := readTraffic(t, store, since, since).failing
	summary := func(r domain.CallRecord) domain.CallSummary {
		return domain.CallSummary{
			ID: r.ID, Attempt: r.Attempt, App: r.App, Action: r.Action, StartedAt: r.StartedAt,
			Duration: r.Duration, Outcome: r.Outcome, Reason: r.Reason, HTTPStatus: r.HTTPStatus, ErrorCode: r.ErrorCode,
		}
	}
	late := attempt("call_late", 2, "ghost", domain.CallRefused, t0)
	late.Duration = 0 // a refused attempt has none
	want := []domain.CallSummary{summary(failed), summary(late), summary(retried)}
	if diff := gocmp.Diff(want, got, versionText); diff != "" {
		t.Errorf("FailingCalls (-want +got):\n%s", diff)
	}
}

func TestLastCallTimes(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "budget", "1.0.0", t0))
	put(t, store, record(t, "notes", "1.0.0", t0))

	newest := t0.Add(-time.Minute)
	addCalls(t, store,
		attempt("call_a", 1, "budget", domain.CallOK, t0.Add(-6*24*time.Hour)),
		attempt("call_b", 1, "budget", domain.CallOK, newest),
		attempt("call_c", 1, "budget", domain.CallOK, newest.Add(-time.Second)),
		attempt("call_d", 1, "ghost", domain.CallRefused, t0),
	)
	got := readTraffic(t, store, t0, t0)
	want := map[domain.AppID]time.Time{"budget": newest}
	if diff := gocmp.Diff(want, got.lastCalls); diff != "" {
		t.Errorf("LastCallTimes: only registered apps with calls (-want +got):\n%s", diff)
	}
	if !got.hasLatest || !got.latest.Equal(t0) {
		t.Errorf("LatestCallAt = %s, %t; want %s, true: the newest attempt of any app", got.latest, got.hasLatest, t0)
	}
}

// TestLastCallTimesSeeksCallsByApp checks the plan: one search of
// calls_by_app per app, never a scan of the log (ADR-0012 §1).
func TestLastCallTimesSeeksCallsByApp(t *testing.T) {
	t.Parallel()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	plan, err := sqlite.LastCallTimesPlanForTest(t.Context(), store)
	if err != nil {
		t.Fatal(err)
	}
	text := strings.Join(plan, "\n")
	if !strings.Contains(text, "SEARCH calls USING COVERING INDEX calls_by_app (app=?)") {
		t.Errorf("the plan doesn't search calls_by_app:\n%s", text)
	}
	if strings.Contains(text, "SCAN calls") {
		t.Errorf("the plan scans the call log:\n%s", text)
	}
}
