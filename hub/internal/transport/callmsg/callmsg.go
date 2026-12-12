// Package callmsg encodes the hub's call requests and reads the apps'
// responses, as spec README §7 describes. Both transports that carry these
// messages use it, so the protocol check has one copy: transport/jsonrpc
// over HTTPS and transport/websocket (ADR-0031 §6).
//
// It checks only the protocol: the message against call.schema.json and the
// response's id. Whether the params and the result match the app's manifest
// is core's job.
package callmsg

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/spec/validate"
)

// MaxBytes is the largest message the hub reads from an app: 1 MiB, the
// same limit as its own API's request bodies.
const MaxBytes = 1 << 20

// request is a call's JSON-RPC request (spec README §7). The fields are in
// the order of the spec's examples.
type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      domain.CallID   `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	Meta    requestMeta     `json:"meta"`
}

type requestMeta struct {
	Rule    string `json:"rule,omitempty"`
	Event   string `json:"event,omitempty"`
	Attempt int    `json:"attempt"`
}

// Request encodes one attempt of a call and checks it with validate.Call.
// A request that breaks call.schema.json is a bug in the hub, and comes
// back as a plain error.
func Request(req domain.CallRequest) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err := enc.Encode(request{
		JSONRPC: "2.0",
		ID:      req.ID,
		Method:  req.Action,
		Params:  req.Params,
		Meta:    requestMeta{Rule: req.Meta.Rule, Event: req.Meta.Event, Attempt: req.Meta.Attempt},
	})
	if err != nil {
		return nil, fmt.Errorf("callmsg: encode the request: %w", err)
	}
	body := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	if err := validate.Call(body); err != nil {
		return nil, fmt.Errorf("callmsg: the hub built a request that breaks call.schema.json: %w", err)
	}
	return body, nil
}

// response is the part of a JSON-RPC message the hub reads back.
type response struct {
	Method json.RawMessage `json:"method"`
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    json.Number     `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	} `json:"error"`
}

// Answer reads an app's response to the call id: a result or an error, or a
// *domain.BadResponseError. status is the HTTP status it came with, or 0
// for a transport without statuses; it goes into the Answer and the error
// as it is.
func Answer(id domain.CallID, status int, body []byte) (domain.Answer, error) {
	bad := func(reason string) error {
		return &domain.BadResponseError{HTTPStatus: status, Reason: reason, Body: body}
	}
	err := validate.Call(body)
	var invalid *validate.InvalidError
	switch {
	case errors.As(err, &invalid):
		return domain.Answer{}, &domain.BadResponseError{HTTPStatus: status, Problems: invalid.Problems, Body: body}
	case errors.Is(err, validate.ErrNotJSON):
		return domain.Answer{}, &domain.BadResponseError{HTTPStatus: status, Reason: "the response is not JSON"}
	case err != nil:
		return domain.Answer{}, fmt.Errorf("callmsg: check the response: %w", err)
	}

	var msg response
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&msg); err != nil {
		return domain.Answer{}, bad("the response can't be read: " + err.Error())
	}
	if msg.Method != nil {
		return domain.Answer{}, bad("the app sent a request, not a response")
	}
	// The schema allows a null id only on an error, when the app couldn't
	// read the request's id.
	if string(msg.ID) != "null" {
		var got string
		if err := json.Unmarshal(msg.ID, &got); err != nil || got != string(id) {
			return domain.Answer{}, bad(fmt.Sprintf("the response's id %s is not the call's id %q", msg.ID, id))
		}
	}

	out := domain.Answer{HTTPStatus: status, Body: body}
	if msg.Error == nil {
		out.Result = msg.Result
		return out, nil
	}
	code, ok := errorCode(msg.Error.Code)
	if !ok {
		return domain.Answer{}, bad(fmt.Sprintf("the error code %s is out of range", msg.Error.Code))
	}
	out.Error = &domain.AppError{Code: code, Message: msg.Error.Message, Data: msg.Error.Data}
	return out, nil
}

// errorCode reads an integer error code, which JSON may write as 4009,
// 4009.0 or 4.009e3.
func errorCode(n json.Number) (int, bool) {
	if i, err := strconv.ParseInt(string(n), 10, 0); err == nil {
		return int(i), true
	}
	f, err := n.Float64()
	if err != nil || f != math.Trunc(f) || f < math.MinInt32 || f > math.MaxInt32 {
		return 0, false
	}
	return int(f), true
}
