package jsonrpc_test

import (
	"crypto/rand"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/spec/validate"
)

// The end-to-end tests run core.Calls on SQLite with the real adapter and
// an httptest app (ADR-0009 §10). The first two are BORG-395's "done when".

// TestEndToEndInvalidInputNeverReachesTheApp: a call with invalid input
// never reaches the target app.
// testSealingKey seals the server credentials of the hub under test.
var testSealingKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{0x5e, 0xa1})

func TestEndToEndInvalidInputNeverReachesTheApp(t *testing.T) {
	t.Parallel()
	a := newApp(t, http.StatusOK, `{}`)
	h := newE2E(t, a)

	req := createInvoice()
	req.Params = []byte(`{"billTo":"ana@example.com","amount":"129.90","currency":"EUR"}`)
	rec, err := h.calls.Call(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Call: %v", err)
	}

	if n := a.hits.Load(); n != 0 {
		t.Errorf("the app got %d requests, want none", n)
	}
	h.wantRecord(t, rec, domain.CallRecord{
		Outcome: domain.CallInputInvalid, Params: req.Params,
		Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/amount"}},
	})
}

// TestEndToEndOutputThatBreaksTheSchema: an output that breaks the schema
// is recorded as a contract failure, with the version and the problems.
func TestEndToEndOutputThatBreaksTheSchema(t *testing.T) {
	t.Parallel()
	body := `{"jsonrpc":"2.0","id":"ID","result":{"id":"INV-2041","status":"lost"}}`
	a := newEchoApp(t, body)
	h := newE2E(t, a.app)

	rec, err := h.calls.Call(t.Context(), h.operator, createInvoice())
	if err != nil {
		t.Fatalf("Call: %v", err)
	}

	if n := a.hits.Load(); n != 1 {
		t.Errorf("the app got %d requests, want 1", n)
	}
	if !rec.ContractFailure() {
		t.Error("ContractFailure = false")
	}
	h.wantRecord(t, rec, domain.CallRecord{
		Outcome: domain.CallOutputInvalid, HTTPStatus: 200, Params: createInvoice().Params,
		Response: a.sent(rec.ID),
		Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/status"}},
	})
}

func TestEndToEndOK(t *testing.T) {
	t.Parallel()
	a := newEchoApp(t, `{"jsonrpc":"2.0","id":"ID","result":{"id":"INV-2041","status":"sent"}}`)
	h := newE2E(t, a.app)

	rec, err := h.calls.Call(t.Context(), h.operator, createInvoice())
	if err != nil {
		t.Fatalf("Call: %v", err)
	}
	h.wantRecord(t, rec, domain.CallRecord{
		Outcome: domain.CallOK, HTTPStatus: 200, Params: createInvoice().Params, Response: a.sent(rec.ID),
	})
	sent := string(*a.body.Load())
	want := `{"jsonrpc":"2.0","id":"` + string(rec.ID) + `","method":"create_invoice","params":` +
		string(createInvoice().Params) + `,"meta":{"rule":"invoice-on-order","event":"evt_01J8Z3","attempt":1}}`
	if diff := cmp.Diff(want, sent); diff != "" {
		t.Errorf("the app received (-want +got):\n%s", diff)
	}
}

type e2e struct {
	store    *sqlite.Store
	path     string // the store's file
	calls    *core.Calls
	access   *core.Access
	now      func() time.Time
	operator domain.Principal
	invoicer domain.Principal
	// ahead moves the hub's clock ahead of the wall clock, in nanoseconds.
	ahead *atomic.Int64
}

// advance moves the hub's clock on by d.
func (h *e2e) advance(d time.Duration) { h.ahead.Add(int64(d)) }

// newE2E pairs invoicer, whose URL is the app's, and returns Calls with the
// real adapter.
func newE2E(t *testing.T, a *app) *e2e {
	t.Helper()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")
	store, err := sqlite.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	ahead := &atomic.Int64{}
	now := func() time.Time {
		return time.Now().Add(time.Duration(ahead.Load())).UTC().Truncate(time.Millisecond)
	}
	feed := core.NewFeed()
	t.Cleanup(feed.Close)
	access := core.NewAccess(store, feed, now, rand.Reader, core.Hooks{}, testSealingKey)
	secret, _, err := access.EnsureOperator(ctx)
	if err != nil {
		t.Fatal(err)
	}
	operator, err := access.Authenticate(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}
	code, err := access.CreatePairingCode(ctx, operator, nil)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := access.Pair(ctx, code.Code, invoicerManifest(a.URL, "3.1.0", false))
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	callers := map[domain.TransportKind]core.Caller{domain.TransportHTTP: jsonrpc.New(jsonrpc.Options{Version: "test", Key: hubKey})}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return &e2e{
		store: store, path: path, calls: core.NewCalls(store, core.NewFeed(), callers, now, rand.Reader, log, testSealingKey, core.Hooks{}), access: access, now: now,
		operator: operator, invoicer: paired.Token.Principal(), ahead: ahead,
	}
}

// invoicerManifest is the invoicer's manifest at url, whose create_invoice
// is idempotent or not.
func invoicerManifest(url, version string, idempotent bool) []byte {
	return []byte(`{"koopla":"0.1","app":"invoicer","version":"` + version + `",
		"transport":{"kind":"http","url":"` + url + `/koopla"},
		"actions":{"create_invoice":{"input":{"$ref":"#/schemas/InvoiceInput"},"output":{"$ref":"#/schemas/Invoice"},
			"idempotent":` + strconv.FormatBool(idempotent) + `}},
		"schemas":{
			"InvoiceInput":{"type":"object","required":["billTo","amount","currency"],
				"properties":{"billTo":{"type":"string"},"amount":{"type":"number","exclusiveMinimum":0},"currency":{"type":"string"}}},
			"Invoice":{"type":"object","required":["id","status"],
				"properties":{"id":{"type":"string"},"status":{"enum":["draft","sent","paid","void"]}}}}}`)
}

// wantRecord compares the stored record with want, filled in with the
// fields every test shares.
func (h *e2e) wantRecord(t *testing.T, rec domain.CallRecord, want domain.CallRecord) {
	t.Helper()
	v, err := domain.ParseVersion("3.1.0")
	if err != nil {
		t.Fatal(err)
	}
	want.ID, want.Attempt, want.App, want.Action, want.Version = rec.ID, 1, "invoicer", "create_invoice", v
	want.Rule, want.Event, want.StartedAt, want.Duration = "invoice-on-order", "evt_01J8Z3", rec.StartedAt, rec.Duration

	var stored []domain.CallRecord
	err = h.store.View(t.Context(), func(tx core.ReadTx) error {
		stored, err = tx.CallRecords(t.Context(), rec.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	opts := cmp.Options{
		cmp.Comparer(func(a, b domain.Version) bool { return a.String() == b.String() }),
		cmpopts.IgnoreFields(validate.Problem{}, "Message"),
	}
	if diff := cmp.Diff([]domain.CallRecord{want}, stored, opts); diff != "" {
		t.Errorf("stored record mismatch (-want +got):\n%s", diff)
	}
	if rec.StartedAt.IsZero() || rec.Duration < 0 {
		t.Errorf("StartedAt = %s, Duration = %s", rec.StartedAt, rec.Duration)
	}
}

func createInvoice() domain.CallRequest {
	return domain.CallRequest{
		App: "invoicer", Action: "create_invoice",
		Params: []byte(`{"billTo":"ana@example.com","amount":129.9,"currency":"EUR"}`),
		Meta:   domain.CallMeta{Rule: "invoice-on-order", Event: "evt_01J8Z3", Attempt: 1},
	}
}
