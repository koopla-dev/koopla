package callmsg_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"testing"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/callmsg"
	"github.com/koopla-dev/koopla/spec"
	"github.com/koopla-dev/koopla/spec/validate"
)

const callID domain.CallID = "call_8f2k1"

// TestRequestFixtures rebuilds each valid request fixture from its fields
// and compares the bytes Request encodes with the fixture's.
func TestRequestFixtures(t *testing.T) {
	t.Parallel()

	names, err := fs.Glob(spec.Fixtures, "calls/valid/request*.json")
	if err != nil || len(names) == 0 {
		t.Fatalf("no request fixtures: %v", err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			raw, err := fs.ReadFile(spec.Fixtures, name)
			if err != nil {
				t.Fatal(err)
			}
			var f struct {
				ID     string          `json:"id"`
				Method string          `json:"method"`
				Params json.RawMessage `json:"params"`
				Meta   struct {
					Rule    string `json:"rule"`
					Event   string `json:"event"`
					Attempt int    `json:"attempt"`
				} `json:"meta"`
			}
			if err := json.Unmarshal(raw, &f); err != nil {
				t.Fatal(err)
			}
			var params bytes.Buffer
			if err := json.Compact(&params, f.Params); err != nil {
				t.Fatal(err)
			}
			got, err := callmsg.Request(domain.CallRequest{
				ID: domain.CallID(f.ID), App: "invoicer", Action: f.Method, Params: params.Bytes(),
				Meta: domain.CallMeta{Rule: f.Meta.Rule, Event: f.Meta.Event, Attempt: f.Meta.Attempt},
			})
			if err != nil {
				t.Fatalf("Request: %v", err)
			}
			var want bytes.Buffer
			if err := json.Compact(&want, raw); err != nil {
				t.Fatal(err)
			}
			if diff := cmp.Diff(want.String(), string(got)); diff != "" {
				t.Errorf("request mismatch (-fixture +encoded):\n%s", diff)
			}
		})
	}
}

func TestRequestThatBreaksTheSchemaIsAnInternalError(t *testing.T) {
	t.Parallel()

	_, err := callmsg.Request(domain.CallRequest{ID: callID, Action: "create_invoice", Params: []byte(`{}`)})
	var bad *domain.BadResponseError
	if err == nil || errors.As(err, &bad) {
		t.Errorf("Request of attempt 0: error = %v, want an internal error", err)
	}
}

func TestAnswers(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		body string
		want domain.Answer // Body is the body
	}{
		{
			name: "a result",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","result":{"id":"INV-2041","status":"sent"}}`,
			want: domain.Answer{Result: []byte(`{"id":"INV-2041","status":"sent"}`)},
		},
		{
			name: "a null result",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","result":null}`,
			want: domain.Answer{Result: []byte(`null`)},
		},
		{
			name: "a JSON-RPC error with data",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":4009,"message":"already paid","data":{"status":"paid"}}}`,
			want: domain.Answer{Error: &domain.AppError{Code: 4009, Message: "already paid", Data: []byte(`{"status":"paid"}`)}},
		},
		{
			name: "an error code written as a float",
			body: `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":-3.2602e4,"message":"amount must be a number"}}`,
			want: domain.Answer{Error: &domain.AppError{Code: -32602, Message: "amount must be a number"}},
		},
		{
			name: "an error with a null id",
			body: `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"the request is not valid JSON"}}`,
			want: domain.Answer{Error: &domain.AppError{Code: -32700, Message: "the request is not valid JSON"}},
		},
	}
	for _, tt := range tests {
		for _, status := range []int{200, 0} {
			t.Run(tt.name, func(t *testing.T) {
				t.Parallel()
				got, err := callmsg.Answer(callID, status, []byte(tt.body))
				if err != nil {
					t.Fatalf("Answer: %v", err)
				}
				want := tt.want
				want.HTTPStatus, want.Body = status, []byte(tt.body)
				if diff := cmp.Diff(want, got); diff != "" {
					t.Errorf("Answer mismatch (-want +got):\n%s", diff)
				}
			})
		}
	}
}

func TestBadResponses(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		body     string
		problems []string // the problems' pointers, when the body breaks the schema
		keepBody bool
	}{
		{"a wrong id", `{"jsonrpc":"2.0","id":"call_other","result":{}}`, nil, true},
		{"a request sent back", `{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice","params":{},"meta":{"attempt":1}}`, nil, true},
		{"a body that isn't JSON", `<html>Bad gateway</html>`, nil, false},
		{"an empty body", ``, nil, false},
		{"a number id", `{"jsonrpc":"2.0","id":1,"result":{}}`, []string{"/id"}, true},
		{"a result with a null id", `{"jsonrpc":"2.0","id":null,"result":{}}`, []string{"/id"}, true},
		{"a result and an error", `{"jsonrpc":"2.0","id":"call_8f2k1","result":{},"error":{"code":1,"message":"m"}}`, []string{""}, true},
		{"an error code out of range", `{"jsonrpc":"2.0","id":"call_8f2k1","error":{"code":1e300,"message":"m"}}`, nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			_, err := callmsg.Answer(callID, 200, []byte(tt.body))

			var bad *domain.BadResponseError
			if !errors.As(err, &bad) {
				t.Fatalf("Answer error = %v, want *domain.BadResponseError", err)
			}
			if bad.HTTPStatus != 200 {
				t.Errorf("HTTPStatus = %d, want 200", bad.HTTPStatus)
			}
			if got := bad.Body != nil; got != tt.keepBody {
				t.Errorf("Body kept = %t, want %t: the body is kept when it is JSON", got, tt.keepBody)
			}
			if len(tt.problems) == 0 {
				if len(bad.Problems) != 0 || bad.Reason == "" {
					t.Errorf("BadResponseError = %+v, want a reason and no problems", bad)
				}
				return
			}
			var invalid *validate.InvalidError
			if !errors.As(err, &invalid) {
				t.Fatalf("the error does not unwrap to *validate.InvalidError: %v", err)
			}
			for _, at := range tt.problems {
				found := false
				for _, p := range invalid.Problems {
					found = found || p.At == at
				}
				if !found {
					t.Errorf("no problem at %q: %v", at, invalid.Problems)
				}
			}
		})
	}
}
