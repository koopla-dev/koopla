package core_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/spec/validate"
)

// invoicerManifest declares create_invoice with the schemas of the
// invoicer.json fixture, and a slow action that times out after 20 ms.
func invoicerManifest(version, kind string) []byte {
	transport := `{"kind":"http","url":"https://invoicer.example/koopla"}`
	if kind == "websocket" {
		transport = `{"kind":"websocket"}`
	}
	return []byte(`{"koopla":"0.1","app":"invoicer","version":"` + version + `","transport":` + transport + `,
		"actions":{
			"create_invoice":{"input":{"$ref":"#/schemas/InvoiceInput"},"output":{"$ref":"#/schemas/Invoice"}},
			"slow":{"input":{"type":"object"},"output":{"type":"object"},"timeoutMs":20}
		},
		"schemas":{
			"InvoiceInput":{"type":"object","required":["billTo","amount","currency"],
				"properties":{"billTo":{"type":"string"},"amount":{"type":"number","exclusiveMinimum":0},
					"currency":{"type":"string","pattern":"^[A-Z]{3}$"}}},
			"Invoice":{"type":"object","required":["id","status"],
				"properties":{"id":{"type":"string"},"status":{"enum":["draft","sent","paid","void"]}}}
		}}`)
}

var validInput = []byte(`{"billTo":"ana@example.com","amount":129.9,"currency":"EUR"}`)

func createInvoice(meta domain.CallMeta) domain.CallRequest {
	if meta.Attempt == 0 {
		meta.Attempt = 1
	}
	return domain.CallRequest{App: "invoicer", Action: "create_invoice", Params: validInput, Meta: meta}
}

func answer(id domain.CallID, member string) domain.Answer {
	body := []byte(`{"jsonrpc":"2.0","id":"` + string(id) + `",` + member + `}`)
	a := domain.Answer{HTTPStatus: 200, Body: body}
	if result, ok := strings.CutPrefix(member, `"result":`); ok {
		a.Result = []byte(result)
	}
	return a
}

func TestCallOK(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	started := h.clock.Now()
	h.caller.reply(412*time.Millisecond, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-2041","status":"sent"}`), nil
	})

	rec := h.call(t, createInvoice(domain.CallMeta{Rule: "invoice-on-order", Event: "evt_01J8Z3"}))

	if !strings.HasPrefix(string(rec.ID), "call_") || len(rec.ID) != len("call_")+32 {
		t.Errorf("ID = %q, want call_ and 32 hex characters", rec.ID)
	}
	want := domain.CallRecord{
		ID: rec.ID, Attempt: 1, App: "invoicer", Action: "create_invoice", Version: version(t, "1.2.0"),
		Rule: "invoice-on-order", Event: "evt_01J8Z3", StartedAt: started, Duration: 412 * time.Millisecond,
		Outcome: domain.CallOK, HTTPStatus: 200, Params: validInput,
		Response: answer(rec.ID, `"result":{"id":"INV-2041","status":"sent"}`).Body,
	}
	if diff := cmp.Diff(want, rec, versionText); diff != "" {
		t.Errorf("record mismatch (-want +got):\n%s", diff)
	}
	if diff := cmp.Diff([]domain.CallRecord{want}, h.records(t, rec.ID), versionText); diff != "" {
		t.Errorf("stored record mismatch (-want +got):\n%s", diff)
	}
	sent := h.caller.requests()
	if len(sent) != 1 || sent[0].ID != rec.ID || sent[0].Meta.Rule != "invoice-on-order" {
		t.Errorf("the caller was sent %+v, want one request with the record's id", sent)
	}
	if to := h.caller.transports(); len(to) != 1 || to[0].URL != "https://invoicer.example/koopla" {
		t.Errorf("the caller was sent to %+v, want the manifest's URL", to)
	}
}

func TestCallOutcomesFromTheApp(t *testing.T) {
	t.Parallel()

	connRefused := errors.New("connect: connection refused")
	tests := []struct {
		name  string
		reply func(req domain.CallRequest) (domain.Answer, error)
		want  func(id domain.CallID) domain.CallRecord // the fields that differ by outcome
	}{
		{
			name: "app_error",
			reply: func(req domain.CallRequest) (domain.Answer, error) {
				a := answer(req.ID, `"error":{"code":4009,"message":"already paid"}`)
				a.Error = &domain.AppError{Code: 4009, Message: "already paid"}
				return a, nil
			},
			want: func(id domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallAppError, HTTPStatus: 200, ErrorCode: 4009,
					Response: answer(id, `"error":{"code":4009,"message":"already paid"}`).Body,
				}
			},
		},
		{
			name: "output_invalid",
			reply: func(req domain.CallRequest) (domain.Answer, error) {
				return answer(req.ID, `"result":{"id":2041,"status":"sent"}`), nil
			},
			want: func(id domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallOutputInvalid, HTTPStatus: 200,
					Response: answer(id, `"result":{"id":2041,"status":"sent"}`).Body,
					Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/id"}},
				}
			},
		},
		{
			name: "bad_response with problems",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, &domain.BadResponseError{
					HTTPStatus: 200, Body: []byte(`{"jsonrpc":"1.0"}`),
					Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/jsonrpc", Message: "m"}},
				}
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallBadResponse, HTTPStatus: 200, Response: []byte(`{"jsonrpc":"1.0"}`),
					Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/jsonrpc"}},
				}
			},
		},
		{
			name: "bad_response with a reason",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, &domain.BadResponseError{HTTPStatus: 200, Reason: "the response is not JSON"}
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{Outcome: domain.CallBadResponse, HTTPStatus: 200, Detail: "the response is not JSON"}
			},
		},
		{
			name: "unreachable with a status",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 503}
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{Outcome: domain.CallUnreachable, HTTPStatus: 503, Detail: "the app answered with HTTP status 503"}
			},
		},
		{
			name: "unreachable without a connection",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, fmt.Errorf("post: %w", &domain.UnreachableError{Err: connRefused})
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallUnreachable,
					Detail:  "post: the app is unreachable: connect: connection refused",
				}
			},
		},
		{
			name: "refused by the adapter",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, fmt.Errorf("dial 169.254.169.254: %w", domain.ErrURLNotAllowed)
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallRefused, Reason: domain.RefusedURLNotAllowed,
					Detail: "dial 169.254.169.254: the hub does not call this URL",
				}
			},
		},
		{
			// A stdio MCP server the hub's MCP config no longer declares
			// (ADR-0025 §6).
			name: "not served by the adapter",
			reply: func(domain.CallRequest) (domain.Answer, error) {
				return domain.Answer{}, fmt.Errorf("mcp: no such server: %w", domain.ErrNotServing)
			},
			want: func(domain.CallID) domain.CallRecord {
				return domain.CallRecord{
					Outcome: domain.CallRefused, Reason: domain.RefusedNotServing,
					Detail: "mcp: no such server: the app may not receive calls",
				}
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newCallsHub(t)
			h.pairInvoicer(t)
			started := h.clock.Now()
			h.caller.reply(30*time.Millisecond, tt.reply)

			rec := h.call(t, createInvoice(domain.CallMeta{}))

			want := tt.want(rec.ID)
			want.ID, want.Attempt, want.App, want.Action = rec.ID, 1, "invoicer", "create_invoice"
			want.Version, want.StartedAt, want.Params = version(t, "1.2.0"), started, validInput
			if want.Outcome.Attempted() {
				want.Duration = 30 * time.Millisecond
			}
			if diff := cmp.Diff([]domain.CallRecord{want}, h.records(t, rec.ID), versionText, ignoreMessages); diff != "" {
				t.Errorf("stored record mismatch (-want +got):\n%s", diff)
			}
			if diff := cmp.Diff(want, rec, versionText, ignoreMessages); diff != "" {
				t.Errorf("returned record mismatch (-want +got):\n%s", diff)
			}
			if got := rec.ContractFailure(); got != (want.Outcome == domain.CallOutputInvalid) {
				t.Errorf("ContractFailure = %t for %s", got, want.Outcome)
			}
		})
	}
}

// TestCallInputInvalidNeverReachesTheCaller is the first "done when" of
// BORG-395, on the fake caller. transport/jsonrpc proves it end to end.
func TestCallInputInvalidNeverReachesTheCaller(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)

	req := createInvoice(domain.CallMeta{})
	req.Params = []byte(`{"billTo":"ana@example.com","amount":"129.90","currency":"EUR"}`)
	rec := h.call(t, req)

	if n := len(h.caller.requests()); n != 0 {
		t.Errorf("the caller was sent %d requests, want none", n)
	}
	want := domain.CallRecord{
		ID: rec.ID, Attempt: 1, App: "invoicer", Action: "create_invoice", Version: version(t, "1.2.0"),
		StartedAt: h.clock.Now(), Outcome: domain.CallInputInvalid, Params: req.Params,
		Problems: []validate.Problem{{Code: validate.CodeSchema, At: "/amount"}},
	}
	if diff := cmp.Diff([]domain.CallRecord{want}, h.records(t, rec.ID), versionText, ignoreMessages); diff != "" {
		t.Errorf("stored record mismatch (-want +got):\n%s", diff)
	}
	if !rec.ContractFailure() {
		t.Error("ContractFailure = false for input_invalid")
	}
}

func TestCallRefusals(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		setUp   func(t *testing.T, h *callsHub)
		action  string
		reason  domain.RefusalReason
		version string
	}{
		{"an app that doesn't exist", func(*testing.T, *callsHub) {}, "create_invoice", domain.RefusedAppNotFound, ""},
		{
			"an app the operator published without pairing",
			func(t *testing.T, h *callsHub) { h.publish(t, invoicerManifest("1.2.0", "http")) },
			"create_invoice", domain.RefusedNotServing, "1.2.0",
		},
		{
			"an app whose token can't serve",
			func(t *testing.T, h *callsHub) {
				h.pair(t, []domain.Scope{domain.ScopeContractsPublish}, []byte(`{"koopla":"0.1","app":"invoicer","version":"1.0.0","transport":{"kind":"http","url":"https://invoicer.example/k"}}`))
			},
			"create_invoice", domain.RefusedNotServing, "1.0.0",
		},
		{
			"an app whose serving token was revoked",
			func(t *testing.T, h *callsHub) {
				tok := h.pairInvoicer(t)
				if err := h.access.RevokeToken(t.Context(), h.operator, tok.ID); err != nil {
					t.Fatal(err)
				}
			},
			"create_invoice", domain.RefusedNotServing, "1.2.0",
		},
		{
			"a transport with no caller",
			func(t *testing.T, h *callsHub) {
				h.pair(t, domain.DefaultScopes(), invoicerManifest("1.2.0", "websocket"))
			},
			"create_invoice", domain.RefusedTransportUnsupported, "1.2.0",
		},
		{
			"an action the current manifest doesn't declare",
			func(t *testing.T, h *callsHub) { h.pairInvoicer(t) },
			"refund", domain.RefusedActionNotFound, "1.2.0",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newCallsHub(t)
			tt.setUp(t, h)
			req := createInvoice(domain.CallMeta{})
			req.Action = tt.action

			rec := h.call(t, req)

			want := domain.CallRecord{
				ID: rec.ID, Attempt: 1, App: "invoicer", Action: tt.action, StartedAt: h.clock.Now(),
				Outcome: domain.CallRefused, Reason: tt.reason, Params: validInput,
			}
			if tt.version != "" {
				want.Version = version(t, tt.version)
			}
			if diff := cmp.Diff([]domain.CallRecord{want}, h.records(t, rec.ID), versionText); diff != "" {
				t.Errorf("stored record mismatch (-want +got):\n%s", diff)
			}
			if n := len(h.caller.requests()); n != 0 {
				t.Errorf("the caller was sent %d requests, want none", n)
			}
		})
	}
}

func TestCallTimeout(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, errors.New("unused")
	})
	h.caller.block = true

	req := createInvoice(domain.CallMeta{})
	req.Action, req.Params = "slow", []byte(`{}`)
	start := time.Now()
	rec := h.call(t, req)

	if rec.Outcome != domain.CallTimeout {
		t.Errorf("Outcome = %s, want timeout", rec.Outcome)
	}
	if waited := time.Since(start); waited < 20*time.Millisecond || waited > 5*time.Second {
		t.Errorf("Call waited %s for an action whose timeout is 20 ms", waited)
	}
	if deadline, ok := h.caller.deadline(); !ok || deadline.Sub(start) > 20*time.Millisecond+time.Second {
		t.Errorf("the caller's context has deadline %s (set %t), want the action's 20 ms", deadline, ok)
	}
	if got := h.records(t, rec.ID); len(got) != 1 || got[0].Outcome != domain.CallTimeout {
		t.Errorf("stored records = %+v, want one timeout", got)
	}
}

func TestCallInterruptedIsStillRecorded(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	ctx, cancel := context.WithCancel(t.Context())
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		cancel() // the hub shuts down while the app works
		return domain.Answer{}, errors.New("unused")
	})
	h.caller.block = true

	rec, err := h.calls.Call(ctx, h.operator, createInvoice(domain.CallMeta{}))
	if err != nil {
		t.Fatalf("Call: %v", err)
	}
	if rec.Outcome != domain.CallInterrupted {
		t.Errorf("Outcome = %s, want interrupted", rec.Outcome)
	}
	if got := h.records(t, rec.ID); len(got) != 1 || got[0].Outcome != domain.CallInterrupted {
		t.Errorf("stored records = %+v, want one interrupted attempt", got)
	}
}

func TestCallAuthorises(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})

	req := createInvoice(domain.CallMeta{})
	req.ID = "call_00000000000000aa"
	for _, who := range []domain.Principal{
		{},
		{Kind: domain.PrincipalApp, App: "crm", Scopes: domain.DefaultScopes(), Token: "tok_0000000000000001"},
		{Kind: domain.PrincipalApp, App: "crm", Scopes: []domain.Scope{domain.ActionsCall("shop")}, Token: "tok_0000000000000001"},
		// An app's own token doesn't let it call itself through the hub.
		{Kind: domain.PrincipalApp, App: "invoicer", Scopes: domain.DefaultScopes(), Token: "tok_0000000000000002"},
	} {
		_, err := h.calls.Call(t.Context(), who, req)
		var forbidden *domain.ForbiddenError
		if !errors.As(err, &forbidden) || forbidden.Scope != domain.ActionsCall("invoicer") {
			t.Errorf("Call by %+v: error = %v, want ForbiddenError{Scope: actions:call:invoicer}", who, err)
		}
	}
	if got := h.records(t, req.ID); len(got) != 0 {
		t.Errorf("a forbidden call was recorded: %+v", got)
	}
	if n := len(h.caller.requests()); n != 0 {
		t.Errorf("a forbidden call reached the caller %d times", n)
	}

	crm := domain.Principal{Kind: domain.PrincipalApp, App: "crm", Scopes: []domain.Scope{domain.ActionsCall("invoicer")}, Token: "tok_0000000000000001"}
	if rec, err := h.calls.Call(t.Context(), crm, req); err != nil || rec.Outcome != domain.CallOK {
		t.Errorf("Call with actions:call:invoicer = %s, %v, want ok", rec.Outcome, err)
	}
}

func TestCallRejectsRequestsNoCallerBuilds(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)

	tests := map[string]func(r *domain.CallRequest){
		"attempt 0":                func(r *domain.CallRequest) { r.Meta.Attempt = 0 },
		"a retry without an id":    func(r *domain.CallRequest) { r.Meta.Attempt = 2 },
		"params that are not JSON": func(r *domain.CallRequest) { r.Params = []byte(`{"amount":`) },
		"no params":                func(r *domain.CallRequest) { r.Params = nil },
		"no action":                func(r *domain.CallRequest) { r.Action = "" },
	}
	for name, change := range tests {
		req := createInvoice(domain.CallMeta{})
		change(&req)
		if _, err := h.calls.Call(t.Context(), h.operator, req); !errors.Is(err, domain.ErrInvalidCallRequest) {
			t.Errorf("%s: error = %v, want ErrInvalidCallRequest", name, err)
		}
	}
	if n := len(h.caller.requests()); n != 0 {
		t.Errorf("an invalid request reached the caller %d times", n)
	}
}

func TestCallCallerFailureIsAnError(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	bug := errors.New("the request breaks call.schema.json")
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) { return domain.Answer{}, bug })

	req := createInvoice(domain.CallMeta{})
	req.ID = "call_00000000000000bb"
	if _, err := h.calls.Call(t.Context(), h.operator, req); !errors.Is(err, bug) {
		t.Errorf("Call error = %v, want the caller's internal error", err)
	}
}

func TestCallRetryKeepsTheID(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 502}
	})

	first := h.call(t, createInvoice(domain.CallMeta{}))
	retry := createInvoice(domain.CallMeta{Attempt: 2})
	retry.ID = first.ID
	second := h.call(t, retry)

	if second.ID != first.ID || second.Attempt != 2 {
		t.Errorf("retry recorded as %s attempt %d, want %s attempt 2", second.ID, second.Attempt, first.ID)
	}
	if got := h.records(t, first.ID); len(got) != 2 {
		t.Errorf("the call has %d records, want 2", len(got))
	}
	if sent := h.caller.requests(); len(sent) != 2 || sent[1].ID != first.ID || sent[1].Meta.Attempt != 2 {
		t.Errorf("the caller was sent %+v", sent)
	}
	if _, err := h.calls.Call(t.Context(), h.operator, retry); err == nil {
		t.Error("recording the same attempt twice succeeded")
	}
}

// TestCallDoesNotUndoAPublish publishes a new version while the app works on
// the call. The record keeps the version it was checked against, and the app
// stays at the new one.
func TestCallDoesNotUndoAPublish(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(time.Second, func(req domain.CallRequest) (domain.Answer, error) {
		h.publish(t, invoicerManifest("1.3.0", "http"))
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})

	rec := h.call(t, createInvoice(domain.CallMeta{}))

	if rec.Version.String() != "1.2.0" {
		t.Errorf("Version = %s, want 1.2.0, the version current when the call started", rec.Version)
	}
	status, err := h.registry.App(t.Context(), h.operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	if status.App.Current.String() != "1.3.0" || !status.App.LastSeen.Equal(h.clock.Now()) {
		t.Errorf("app after the call = %s seen %s, want 1.3.0 seen %s", status.App.Current, status.App.LastSeen, h.clock.Now())
	}
}

func TestCallPresence(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		reply func(req domain.CallRequest) (domain.Answer, error)
		seen  bool
	}{
		{"ok", func(req domain.CallRequest) (domain.Answer, error) {
			return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
		}, true},
		{"app_error", func(req domain.CallRequest) (domain.Answer, error) {
			a := answer(req.ID, `"error":{"code":-32603,"message":"boom"}`)
			a.Error = &domain.AppError{Code: -32603, Message: "boom"}
			return a, nil
		}, true},
		{"output_invalid", func(req domain.CallRequest) (domain.Answer, error) {
			return answer(req.ID, `"result":null`), nil
		}, true},
		{"bad_response", func(domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.BadResponseError{HTTPStatus: 200, Reason: "wrong id"}
		}, false},
		{"unreachable", func(domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 500}
		}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newCallsHub(t)
			h.pairInvoicer(t)
			paired := h.clock.Now()
			h.clock.Advance(time.Hour)
			h.caller.reply(time.Second, tt.reply)

			h.call(t, createInvoice(domain.CallMeta{}))

			status, err := h.registry.App(t.Context(), h.operator, "invoicer")
			if err != nil {
				t.Fatal(err)
			}
			want := paired
			if tt.seen {
				want = h.clock.Now()
			}
			if !status.App.LastSeen.Equal(want) {
				t.Errorf("LastSeen = %s, want %s", status.App.LastSeen, want)
			}
		})
	}
}

// TestCallMarksTheAppUnreached: an attempt that is unreachable or times out
// sets the app's UnreachedAt to its start, and no other outcome does
// (ADR-0013 §5).
func TestCallMarksTheAppUnreached(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		action    string
		reply     func(ctx context.Context, req domain.CallRequest) (domain.Answer, error)
		unreached bool
	}{
		{"ok", "create_invoice", func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
		}, false},
		{"app_error", "create_invoice", func(_ context.Context, req domain.CallRequest) (domain.Answer, error) {
			a := answer(req.ID, `"error":{"code":-32603,"message":"boom"}`)
			a.Error = &domain.AppError{Code: -32603, Message: "boom"}
			return a, nil
		}, false},
		{"bad_response", "create_invoice", func(context.Context, domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.BadResponseError{HTTPStatus: 200, Reason: "wrong id"}
		}, false},
		{"unreachable", "create_invoice", func(context.Context, domain.CallRequest) (domain.Answer, error) {
			return domain.Answer{}, &domain.UnreachableError{HTTPStatus: 502}
		}, true},
		{"timeout", "slow", func(ctx context.Context, _ domain.CallRequest) (domain.Answer, error) {
			<-ctx.Done()
			return domain.Answer{}, ctx.Err()
		}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			h := newCallsHub(t)
			h.pairInvoicer(t)
			h.clock.Advance(time.Hour)
			h.caller.serveWith(tt.reply)

			req := createInvoice(domain.CallMeta{})
			if tt.action == "slow" {
				req.Action, req.Params = "slow", []byte(`{}`)
			}
			rec := h.call(t, req)

			status, err := h.registry.App(t.Context(), h.operator, "invoicer")
			if err != nil {
				t.Fatal(err)
			}
			var want time.Time
			if tt.unreached {
				want = rec.StartedAt
			}
			if !status.App.UnreachedAt.Equal(want) || status.App.Unreachable() != tt.unreached {
				t.Errorf("UnreachedAt = %s, Unreachable = %t; want %s, %t",
					status.App.UnreachedAt, status.App.Unreachable(), want, tt.unreached)
			}
		})
	}
}

// TestCallNeverMovesUnreachedAtBack: an attempt that started before the
// app's UnreachedAt leaves it.
func TestCallNeverMovesUnreachedAtBack(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	later := h.clock.Now().Add(time.Hour)
	err := h.store.Update(t.Context(), func(tx core.Tx) error {
		app, err := tx.App(t.Context(), "invoicer")
		if err != nil {
			return err
		}
		app.UnreachedAt = later
		return tx.PutApp(t.Context(), app)
	})
	if err != nil {
		t.Fatal(err)
	}
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) {
		return domain.Answer{}, &domain.UnreachableError{}
	})

	h.call(t, createInvoice(domain.CallMeta{}))

	status, err := h.registry.App(t.Context(), h.operator, "invoicer")
	if err != nil {
		t.Fatal(err)
	}
	if !status.App.UnreachedAt.Equal(later) {
		t.Errorf("UnreachedAt = %s, want %s: it only moves forward", status.App.UnreachedAt, later)
	}
}

// TestCallErrNotSent: an error before the request goes out matches
// domain.ErrNotSent, and one after it doesn't (ADR-0013 §7).
func TestCallErrNotSent(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)

	app := domain.Principal{Kind: domain.PrincipalApp, App: "shop"}
	if _, err := h.calls.Call(t.Context(), app, createInvoice(domain.CallMeta{})); !errors.Is(err, domain.ErrNotSent) {
		t.Errorf("a forbidden call: %v, want ErrNotSent", err)
	}
	if _, err := h.calls.Call(t.Context(), h.operator, createInvoice(domain.CallMeta{Attempt: 2})); !errors.Is(err, domain.ErrNotSent) ||
		!errors.Is(err, domain.ErrInvalidCallRequest) {
		t.Errorf("an invalid request: %v, want ErrNotSent and ErrInvalidCallRequest", err)
	}

	bug := errors.New("a bug in the caller")
	h.caller.reply(0, func(domain.CallRequest) (domain.Answer, error) { return domain.Answer{}, bug })
	if _, err := h.calls.Call(t.Context(), h.operator, createInvoice(domain.CallMeta{})); !errors.Is(err, bug) || errors.Is(err, domain.ErrNotSent) {
		t.Errorf("a caller that failed after sending: %v, want its error without ErrNotSent", err)
	}

	failing := &faultyStore{Store: h.store}
	failing.failView.Store(true)
	calls := core.NewCalls(failing, core.NewFeed(), map[domain.TransportKind]core.Caller{domain.TransportHTTP: h.caller}, h.clock.Now, &counterRandom{}, h.logger(), testSealingKey, core.Hooks{})
	if _, err := calls.Call(t.Context(), h.operator, createInvoice(domain.CallMeta{})); !errors.Is(err, errStoreDown) || !errors.Is(err, domain.ErrNotSent) {
		t.Errorf("a store that fails before sending: %v, want its error and ErrNotSent", err)
	}
}

func TestCallRetentionDeletesTenAtATime(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})
	ctx := t.Context()

	// 15 records that started just over 7 days ago, and one just inside.
	old := h.clock.Now().Add(-domain.CallRetention - time.Millisecond)
	var ids []domain.CallID
	err := h.store.Update(ctx, func(tx core.Tx) error {
		for i := range 16 {
			id := domain.CallID(fmt.Sprintf("call_%016d", i))
			started := old.Add(-time.Duration(15-i) * time.Millisecond)
			if i == 15 {
				started = h.clock.Now().Add(-domain.CallRetention)
			}
			ids = append(ids, id)
			r := domain.CallRecord{
				ID: id, Attempt: 1, App: "invoicer", Action: "create_invoice",
				StartedAt: started, Outcome: domain.CallRefused, Reason: domain.RefusedNotServing, Params: []byte(`{}`),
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

	kept := func() (n int) {
		for _, id := range ids {
			n += len(h.records(t, id))
		}
		return n
	}
	h.call(t, createInvoice(domain.CallMeta{}))
	if got := kept(); got != 6 {
		t.Errorf("after one call, %d of 16 records are kept, want 6: a call deletes at most 10", got)
	}
	h.call(t, createInvoice(domain.CallMeta{}))
	if got := kept(); got != 1 {
		t.Errorf("after two calls, %d records are kept, want the 1 inside 7 days", got)
	}
}

func TestCallContractCacheCompilesOncePerVersion(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	compiles := core.CountCompiles(h.calls)
	h.pairInvoicer(t)
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})

	h.call(t, createInvoice(domain.CallMeta{}))
	h.call(t, createInvoice(domain.CallMeta{}))
	if n := compiles.Load(); n != 1 {
		t.Errorf("two calls to one version compiled %d times, want 1", n)
	}
	h.publish(t, invoicerManifest("1.3.0", "http"))
	h.call(t, createInvoice(domain.CallMeta{}))
	h.call(t, createInvoice(domain.CallMeta{}))
	if n := compiles.Load(); n != 2 {
		t.Errorf("after a new version, %d compiles, want 2: one more, once", n)
	}
	// A refused call compiles nothing.
	req := createInvoice(domain.CallMeta{})
	req.Action = "refund"
	h.call(t, req)
	if n := compiles.Load(); n != 2 {
		t.Errorf("a refused call compiled: %d compiles, want 2", n)
	}
}

func TestCallLogsFailuresWithoutBodies(t *testing.T) {
	t.Parallel()
	h := newCallsHub(t)
	h.pairInvoicer(t)
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"secret-invoice","status":"lost"}`), nil
	})

	rec := h.call(t, createInvoice(domain.CallMeta{}))
	logged := h.log.String()
	for _, want := range []string{"level=WARN", "id=" + string(rec.ID), "attempt=1", "app=invoicer", "action=create_invoice", "outcome=output_invalid"} {
		if !strings.Contains(logged, want) {
			t.Errorf("the log line has no %s:\n%s", want, logged)
		}
	}
	for _, body := range []string{"ana@example.com", "secret-invoice"} {
		if strings.Contains(logged, body) {
			t.Errorf("the log contains a body (%s):\n%s", body, logged)
		}
	}

	h.log.Reset()
	h.caller.reply(0, func(req domain.CallRequest) (domain.Answer, error) {
		return answer(req.ID, `"result":{"id":"INV-1","status":"sent"}`), nil
	})
	h.call(t, createInvoice(domain.CallMeta{}))
	if h.log.Len() != 0 {
		t.Errorf("an ok call was logged:\n%s", h.log.String())
	}
}

// callsHub is a hub on SQLite with a fake caller for "http" apps.
type callsHub struct {
	*hub
	store  *sqlite.Store
	calls  *core.Calls
	caller *fakeCaller
	log    *syncBuffer
}

func newCallsHub(t *testing.T) *callsHub {
	t.Helper()
	return newCallsHubFor(t, domain.TransportHTTP)
}

// newCallsHubFor is newCallsHub, with the fake caller registered for each
// of kinds.
func newCallsHubFor(t *testing.T, kinds ...domain.TransportKind) *callsHub {
	t.Helper()
	store, err := sqlite.Open(t.Context(), filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	h := &callsHub{hub: &hub{clock: &clock{now: t0}}, store: store, log: &syncBuffer{}}
	feed := core.NewFeed()
	t.Cleanup(feed.Close)
	h.registry = core.NewRegistry(store, feed, h.clock.Now, streamRandom(1), core.Hooks{})
	h.access = core.NewAccess(store, feed, h.clock.Now, &counterRandom{}, core.Hooks{}, testSealingKey)
	h.caller = &fakeCaller{clock: h.clock}
	logger := slog.New(slog.NewTextHandler(h.log, nil))
	callers := map[domain.TransportKind]core.Caller{}
	for _, kind := range kinds {
		callers[kind] = h.caller
	}
	h.calls = core.NewCalls(store, core.NewFeed(), callers, h.clock.Now, &counterRandom{}, logger, testSealingKey, core.Hooks{})

	if h.secret, _, err = h.access.EnsureOperator(t.Context()); err != nil {
		t.Fatal(err)
	}
	if h.operator, err = h.access.Authenticate(t.Context(), h.secret); err != nil {
		t.Fatal(err)
	}
	return h
}

// pairInvoicer pairs invoicer 1.2.0 with the default scopes, so it can
// serve.
// logger returns a logger that writes to h.log.
func (h *callsHub) logger() *slog.Logger {
	return slog.New(slog.NewTextHandler(h.log, nil))
}

func (h *callsHub) pairInvoicer(t *testing.T) domain.Token {
	t.Helper()
	return h.pair(t, domain.DefaultScopes(), invoicerManifest("1.2.0", "http"))
}

func (h *callsHub) pair(t *testing.T, scopes []domain.Scope, manifest []byte) domain.Token {
	t.Helper()
	names := make([]string, len(scopes))
	for i, s := range scopes {
		names[i] = string(s)
	}
	created, err := h.access.CreatePairingCode(t.Context(), h.operator, names)
	if err != nil {
		t.Fatalf("CreatePairingCode: %v", err)
	}
	paired, err := h.access.Pair(t.Context(), created.Code, manifest)
	if err != nil {
		t.Fatalf("Pair: %v", err)
	}
	return paired.Token.Token
}

func (h *callsHub) publish(t *testing.T, manifest []byte) {
	t.Helper()
	if _, err := h.registry.Publish(context.WithoutCancel(t.Context()), h.operator, manifest); err != nil {
		t.Errorf("Publish: %v", err)
	}
}

func (h *callsHub) call(t *testing.T, req domain.CallRequest) domain.CallRecord {
	t.Helper()
	rec, err := h.calls.Call(t.Context(), h.operator, req)
	if err != nil {
		t.Fatalf("Call: %v", err)
	}
	return rec
}

func (h *callsHub) records(t *testing.T, id domain.CallID) []domain.CallRecord {
	t.Helper()
	var out []domain.CallRecord
	err := h.store.View(t.Context(), func(tx core.ReadTx) error {
		var err error
		out, err = tx.CallRecords(t.Context(), id)
		return err
	})
	if err != nil {
		t.Fatalf("CallRecords: %v", err)
	}
	return out
}

// fakeCaller records what it is sent, moves the clock by how long the app
// takes, and answers with reply. With block set it waits for its context to
// end instead, as an app that never answers.
type fakeCaller struct {
	clock *clock
	block bool

	mu    sync.Mutex
	took  time.Duration
	fn    func(req domain.CallRequest) (domain.Answer, error)
	serve func(ctx context.Context, req domain.CallRequest) (domain.Answer, error)
	sent  []domain.CallRequest
	to    []domain.Endpoint
	until time.Time
	has   bool
}

func (f *fakeCaller) reply(took time.Duration, fn func(req domain.CallRequest) (domain.Answer, error)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.took, f.fn = took, fn
}

// serveWith answers with fn, which sees the call's context, in place of
// reply's.
func (f *fakeCaller) serveWith(fn func(ctx context.Context, req domain.CallRequest) (domain.Answer, error)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.serve = fn
}

func (f *fakeCaller) Send(ctx context.Context, to domain.Endpoint, req domain.CallRequest) (domain.Answer, error) {
	f.mu.Lock()
	f.sent = append(f.sent, req)
	f.to = append(f.to, to)
	f.until, f.has = ctx.Deadline()
	took, fn, serve := f.took, f.fn, f.serve
	f.mu.Unlock()

	if serve != nil {
		return serve(ctx, req)
	}
	f.clock.Advance(took)
	if f.block {
		_, _ = fn(req)
		<-ctx.Done()
		return domain.Answer{}, fmt.Errorf("post: %w", ctx.Err())
	}
	return fn(req)
}

func (f *fakeCaller) requests() []domain.CallRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]domain.CallRequest(nil), f.sent...)
}

func (f *fakeCaller) transports() []domain.Transport {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]domain.Transport, len(f.to))
	for i, to := range f.to {
		out[i] = to.Transport
	}
	return out
}

// bearers returns the bearer token each call presented, "" for none.
func (f *fakeCaller) bearers() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.to))
	for i, to := range f.to {
		out[i] = to.Bearer.Reveal()
	}
	return out
}

func (f *fakeCaller) deadline() (time.Time, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.until, f.has
}

// syncBuffer is a bytes.Buffer the logger and the test share.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *syncBuffer) Len() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Len()
}

func (b *syncBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}

func version(t *testing.T, s string) domain.Version {
	t.Helper()
	v, err := domain.ParseVersion(s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// ignoreMessages ignores problems' messages, which are for people.
var ignoreMessages = cmpopts.IgnoreFields(validate.Problem{}, "Message")
