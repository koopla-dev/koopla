package jsonrpc_test

import (
	"errors"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/spec/callsig"
)

// hubKey is the call key of the callers in these tests.
var hubKey = callsig.NewSecretKey([callsig.SeedSize]byte{7})

// The signature fixtures run through the adapter in internal/conformance.

// TestSignsEveryAttempt checks that the app can verify each attempt for its
// own id only, and that a retry keeps the call id with a new timestamp.
func TestSignsEveryAttempt(t *testing.T) {
	t.Parallel()

	start := time.Unix(1796570415, 0)
	now := start
	caller := jsonrpc.New(jsonrpc.Options{Key: hubKey, Now: func() time.Time { return now }})
	a := newApp(t, http.StatusOK, `{"jsonrpc":"2.0","id":"call_8f2k1","result":null}`)
	keys := []callsig.PublicKey{hubKey.PublicKey()}

	for attempt := 1; attempt <= 2; attempt++ {
		req := call()
		req.Meta.Attempt = attempt
		if _, err := send(t, caller, a.transport(), req); err != nil {
			t.Fatalf("attempt %d: Send: %v", attempt, err)
		}
		r, body := a.request.Load(), *a.body.Load()

		if got := r.Header.Get(callsig.HeaderID); got != string(callID) {
			t.Errorf("attempt %d: %s = %q, want the call id %q", attempt, callsig.HeaderID, got, callID)
		}
		if got, want := r.Header.Get(callsig.HeaderTimestamp), strconv.FormatInt(now.Unix(), 10); got != want {
			t.Errorf("attempt %d: %s = %q, want %q", attempt, callsig.HeaderTimestamp, got, want)
		}
		if err := callsig.Verify(keys, "invoicer", r.Header, body, now); err != nil {
			t.Errorf("attempt %d: the app can't verify the call: %v", attempt, err)
		}
		var refused *callsig.VerifyError
		if err := callsig.Verify(keys, "shop", r.Header, body, now); !errors.As(err, &refused) {
			t.Errorf("attempt %d: another app verifies the call: %v", attempt, err)
		}
		now = now.Add(30 * time.Second)
	}
}

func TestSendNeedsAKey(t *testing.T) {
	t.Parallel()

	a := newApp(t, http.StatusOK, `{"jsonrpc":"2.0","id":"call_8f2k1","result":null}`)
	_, err := send(t, jsonrpc.New(jsonrpc.Options{}), a.transport(), call())
	if !errors.Is(err, callsig.ErrInvalidKey) {
		t.Errorf("Send without a key = %v, want an error wrapping callsig.ErrInvalidKey", err)
	}
	var unreachable *domain.UnreachableError
	if errors.As(err, &unreachable) {
		t.Errorf("Send without a key is an outcome (%v); it is a bug in the hub", err)
	}
	if n := a.hits.Load(); n != 0 {
		t.Errorf("the app received %d requests, want none", n)
	}
}
