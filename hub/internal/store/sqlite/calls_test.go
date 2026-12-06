package sqlite_test

import (
	"cmp"
	"fmt"
	"path/filepath"
	"slices"
	"testing"
	"time"

	gocmp "github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestCallRecordRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	v, err := domain.ParseVersion("3.1.0+build.2")
	if err != nil {
		t.Fatal(err)
	}

	full := domain.CallRecord{
		ID: "call_8f2k1aaaaaaaaaaa", Attempt: 2, App: "invoicer", Action: "create_invoice", Version: v,
		Rule: "invoice-on-order", Event: "evt_01J8Z3", StartedAt: t0, Duration: 412 * time.Millisecond,
		Outcome: domain.CallOutputInvalid, HTTPStatus: 200,
		Params:   []byte(`{"amount":129.9}`),
		Response: []byte(`{"jsonrpc":"2.0","id":"call_8f2k1aaaaaaaaaaa","result":{"id":1}}`),
		Problems: []validate.Problem{
			{Code: validate.CodeSchema, At: "/id", Message: "got number, want string"},
			{Code: validate.CodeSchema, At: "", Message: "missing property 'status'"},
		},
		Detail: "output breaks contract v3.1.0",
	}
	// Every column that may be NULL is NULL here: no version, rule, event,
	// duration, reason's partner fields, status, response or problems.
	refused := domain.CallRecord{
		ID: "call_0000000000000001", Attempt: 1, App: "nope", Action: "create_invoice",
		StartedAt: t0.Add(time.Second), Outcome: domain.CallRefused, Reason: domain.RefusedAppNotFound,
		Params: []byte(`{}`),
	}
	appError := domain.CallRecord{
		ID: "call_0000000000000002", Attempt: 1, App: "invoicer", Action: "create_invoice", Version: v,
		StartedAt: t0, Outcome: domain.CallAppError, HTTPStatus: 200, ErrorCode: 0,
		Params: []byte(`{}`), Response: []byte(`{"jsonrpc":"2.0","id":"call_0000000000000002","error":{"code":0,"message":"x"}}`),
	}
	firstAttempt := full
	firstAttempt.Attempt, firstAttempt.Outcome, firstAttempt.Problems = 1, domain.CallTimeout, nil
	firstAttempt.HTTPStatus, firstAttempt.Response, firstAttempt.Detail = 0, nil, ""

	records := []domain.CallRecord{full, firstAttempt, refused, appError}
	err = store.Update(ctx, func(tx core.Tx) error {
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

	for _, want := range [][]domain.CallRecord{{firstAttempt, full}, {refused}, {appError}} {
		got := callRecords(t, store, want[0].ID)
		if diff := gocmp.Diff(want, got, versionText); diff != "" {
			t.Errorf("CallRecords(%s) mismatch (-want +got):\n%s", want[0].ID, diff)
		}
	}
	if got := callRecords(t, store, "call_ffffffffffffffff"); len(got) != 0 {
		t.Errorf("CallRecords of an unknown call = %v, want none", got)
	}
}

func TestCallRecordConstraints(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	ok := domain.CallRecord{
		ID: "call_1", Attempt: 1, App: "invoicer", Action: "a", StartedAt: t0,
		Outcome: domain.CallOK, Params: []byte(`{}`),
	}
	if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddCallRecord(ctx, ok) }); err != nil {
		t.Fatalf("AddCallRecord: %v", err)
	}

	tests := []struct {
		name   string
		change func(r *domain.CallRecord)
	}{
		{"the same id and attempt again", func(*domain.CallRecord) {}},
		{"attempt 0", func(r *domain.CallRecord) { r.ID, r.Attempt = "call_2", 0 }},
		{"an unknown outcome", func(r *domain.CallRecord) { r.ID, r.Outcome = "call_2", "lost" }},
		{"a refusal without a reason", func(r *domain.CallRecord) { r.ID, r.Outcome = "call_2", domain.CallRefused }},
		{"a reason without a refusal", func(r *domain.CallRecord) { r.ID, r.Reason = "call_2", domain.RefusedNotServing }},
		{"a negative duration", func(r *domain.CallRecord) { r.ID, r.Duration = "call_2", -time.Millisecond }},
	}
	for _, tt := range tests {
		r := ok
		tt.change(&r)
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddCallRecord(ctx, r) }); err == nil {
			t.Errorf("%s: stored, want a constraint error", tt.name)
		}
	}

	// The adapter writes error_code and duration_ms from the outcome, so the
	// table's own checks on them hold for any record. Check them directly.
	raw := []struct {
		name string
		sql  string
	}{
		{"app_error without an error code", `INSERT INTO calls (id, attempt, app, action, started_at, duration_ms, outcome, params)
			VALUES ('call_3', 1, 'a', 'a', 0, 1, 'app_error', '{}')`},
		{"an error code without app_error", `INSERT INTO calls (id, attempt, app, action, started_at, duration_ms, outcome, error_code, params)
			VALUES ('call_3', 1, 'a', 'a', 0, 1, 'ok', 1, '{}')`},
		{"a sent call without a duration", `INSERT INTO calls (id, attempt, app, action, started_at, outcome, params)
			VALUES ('call_3', 1, 'a', 'a', 0, 'timeout', '{}')`},
		{"input_invalid with a duration", `INSERT INTO calls (id, attempt, app, action, started_at, duration_ms, outcome, params)
			VALUES ('call_3', 1, 'a', 'a', 0, 1, 'input_invalid', '{}')`},
	}
	for _, tt := range raw {
		if err := sqlite.ExecForTest(ctx, store, tt.sql); err == nil {
			t.Errorf("%s: stored, want a constraint error", tt.name)
		}
	}
}

func TestDeleteCallRecordsKeepsToItsLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))

	// 15 old attempts, one a millisecond, and 3 that start at the cut-off.
	cutoff := t0.Add(time.Hour)
	var old []domain.CallID
	err := store.Update(ctx, func(tx core.Tx) error {
		for i := range 18 {
			started := t0.Add(time.Duration(i) * time.Millisecond)
			if i >= 15 {
				started = cutoff
			}
			id := domain.CallID(fmt.Sprintf("call_%016d", i))
			if i < 15 {
				old = append(old, id)
			}
			r := domain.CallRecord{
				ID: id, Attempt: 1, App: "a", Action: "a", StartedAt: started,
				Outcome: domain.CallOK, Params: []byte(`{}`),
			}
			if err := tx.AddCallRecord(ctx, r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	del := func() {
		t.Helper()
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.DeleteCallRecords(ctx, cutoff, 10) }); err != nil {
			t.Fatalf("DeleteCallRecords: %v", err)
		}
	}
	del()
	// The 10 oldest go first.
	for i, id := range old {
		if gone := len(callRecords(t, store, id)) == 0; gone != (i < 10) {
			t.Errorf("after one delete, %s gone = %t, want %t", id, gone, i < 10)
		}
	}
	del()
	for i := range 18 {
		id := domain.CallID(fmt.Sprintf("call_%016d", i))
		if gone := len(callRecords(t, store, id)) == 0; gone != (i < 15) {
			t.Errorf("after two deletes, %s gone = %t, want %t: only records before the cut-off go", id, gone, i < 15)
		}
	}
}

func TestAppTokens(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := open(t, filepath.Join(t.TempDir(), "hub.db"))
	put(t, store, record(t, "shop", "1.0.0", t0))
	put(t, store, record(t, "crm", "1.0.0", t0))

	serve := []domain.Scope{domain.ScopeActionsServe}
	shop1 := domain.Token{ID: "tok_1", Kind: domain.TokenApp, Hash: "sha256:1", App: "shop", Scopes: serve, Prefix: "kpl_live_0001", CreatedAt: t0}
	shop2 := domain.Token{ID: "tok_2", Kind: domain.TokenApp, Hash: "sha256:2", App: "shop", Prefix: "kpl_live_0002", CreatedAt: t0, RevokedAt: t0}
	crm := domain.Token{ID: "tok_3", Kind: domain.TokenApp, Hash: "sha256:3", App: "crm", Scopes: serve, Prefix: "kpl_live_0003", CreatedAt: t0}
	op := domain.Token{ID: "tok_4", Kind: domain.TokenOperator, Hash: "sha256:4", Prefix: "kpl_op_0004", CreatedAt: t0}
	putTokens(t, store, shop1, shop2, crm, op)

	for app, want := range map[domain.AppID][]domain.Token{"shop": {shop1, shop2}, "crm": {crm}, "nope": nil} {
		var got []domain.Token
		err := store.View(ctx, func(tx core.ReadTx) error {
			var err error
			got, err = tx.AppTokens(ctx, app)
			return err
		})
		if err != nil {
			t.Fatalf("AppTokens(%s): %v", app, err)
		}
		slices.SortFunc(got, func(a, b domain.Token) int { return cmp.Compare(a.ID, b.ID) })
		if diff := gocmp.Diff(want, got); diff != "" {
			t.Errorf("AppTokens(%s) mismatch (-want +got):\n%s", app, diff)
		}
	}
}

func callRecords(t *testing.T, store *sqlite.Store, id domain.CallID) []domain.CallRecord {
	t.Helper()
	ctx := t.Context()
	var out []domain.CallRecord
	err := store.View(ctx, func(tx core.ReadTx) error {
		var err error
		out, err = tx.CallRecords(ctx, id)
		return err
	})
	if err != nil {
		t.Fatalf("CallRecords(%s): %v", id, err)
	}
	slices.SortFunc(out, func(a, b domain.CallRecord) int { return cmp.Compare(a.Attempt, b.Attempt) })
	return out
}
