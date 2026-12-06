// Package conformance runs the hub against the shared fixtures in spec/fixtures
// (ADR-0004 §5). Until the hub has its own code for a kind, the spec checker
// stands in for it, marked with the issue that replaces it.
//
// Calls and action payloads go through the hub's own code (ADR-0009 §9):
// responses through the JSON-RPC adapter's real Send, and payloads through
// domain.Contract.
package conformance_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/spec/conformance"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestHub(t *testing.T) {
	t.Parallel()

	hub := publisher{dir: t.TempDir()}
	checker := conformance.Checker()
	conformance.Run(t, conformance.Subject{
		Manifest: hub.publish,
		Call:     receiveCall(checker.Call),
		Payload:  checkPayload(checker.Payload),
		// BORG-407 adds Compare with the compatibility checker.
	})
}

// receiveCall serves each response fixture from an httptest app and reads it
// back through the adapter's real Send. A valid fixture must come back as an
// Answer, and an invalid one as a *domain.BadResponseError that unwraps to
// its problems.
//
// The hub only writes requests and never reads one, so request fixtures stay
// on the checker for good: that is not a stand-in. The adapter's own tests
// compare each valid request fixture with the bytes it sends.
func receiveCall(checkRequest func([]byte) error) func([]byte) error {
	caller := jsonrpc.New(jsonrpc.Options{Version: "conformance"})
	return func(doc []byte) error {
		var msg map[string]json.RawMessage
		if json.Unmarshal(doc, &msg) == nil && msg["method"] != nil {
			return checkRequest(doc)
		}
		id := domain.CallID("call_conformance")
		var fixtureID string
		if json.Unmarshal(msg["id"], &fixtureID) == nil && fixtureID != "" {
			id = domain.CallID(fixtureID)
		}

		app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write(doc)
		}))
		defer app.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		req := domain.CallRequest{ID: id, App: "app", Action: "act", Params: []byte(`{}`), Meta: domain.CallMeta{Attempt: 1}}
		_, err := caller.Send(ctx, domain.Transport{Kind: domain.TransportHTTP, URL: app.URL}, req)
		return err
	}
}

// actionSchema matches the JSON Pointer of an action's input or output.
var actionSchema = regexp.MustCompile(`^/actions/([^/]+)/(input|output)$`)

// checkPayload checks an action's input or output with domain.Contract, on
// the manifest as ParseManifest reads it.
func checkPayload(checkEvent func(manifest []byte, schema string, value []byte) error) func([]byte, string, []byte) error {
	return func(manifest []byte, schema string, value []byte) error {
		match := actionSchema.FindStringSubmatch(schema)
		if match == nil {
			// TODO(BORG-396): the hub checks event payloads itself once it takes in events.
			return checkEvent(manifest, schema, value)
		}
		m, err := domain.ParseManifest(manifest)
		if err != nil {
			return fmt.Errorf("the payload's manifest: %w", err)
		}
		contract, err := domain.NewContract(m)
		if err != nil {
			return err
		}
		if match[2] == "input" {
			return contract.CheckInput(match[1], value)
		}
		return contract.CheckOutput(match[1], value)
	}
}

// publisher sends each manifest through the hub's real request path: it
// POSTs the document to the HTTP API on a fresh store as the operator, then
// reads the version back (ADR-0005 §9, ADR-0007 §11).
type publisher struct{ dir string }

func (p publisher) publish(doc []byte) (err error) {
	dir, err := os.MkdirTemp(p.dir, "hub-")
	if err != nil {
		return err
	}
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(dir, "hub.db"))
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := store.Close(); err == nil {
			err = closeErr
		}
	}()
	now := func() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }
	feed := core.NewFeed()
	log := slog.New(slog.DiscardHandler)
	access := core.NewAccess(store, feed, now, rand.Reader)
	token, _, err := access.EnsureOperator(ctx)
	if err != nil {
		return err
	}
	api := httpapi.New(httpapi.Config{
		Registry: core.NewRegistry(store, feed, now),
		Access:   access,
		Feed:     feed,
		Monitor:  core.NewMonitor(store, feed, now, log),
		Name:     "conformance",
		Version:  "dev",
		Log:      log,
	})

	rec := serve(ctx, api, token, http.MethodPost, "/api/v1/manifests", doc)
	switch rec.Code {
	case http.StatusCreated:
		return readBack(ctx, api, token, rec.Header().Get("Location"), doc)
	case http.StatusUnprocessableEntity:
		return invalidError(rec.Body.Bytes())
	default:
		return fmt.Errorf("POST /api/v1/manifests: %d %s", rec.Code, rec.Body)
	}
}

// readBack GETs the published version and requires the document back,
// compared as JSON values.
func readBack(ctx context.Context, api http.Handler, token, location string, doc []byte) error {
	rec := serve(ctx, api, token, http.MethodGet, location, nil)
	if rec.Code != http.StatusOK {
		return fmt.Errorf("GET %s: %d %s", location, rec.Code, rec.Body)
	}
	var body struct {
		Manifest json.RawMessage `json:"manifest"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return fmt.Errorf("GET %s: %w", location, err)
	}
	want, err := jsonValue(doc)
	if err != nil {
		return err
	}
	got, err := jsonValue(body.Manifest)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(want, got) {
		return fmt.Errorf("GET %s returned another document:\n%s", location, body.Manifest)
	}
	return nil
}

// invalidError turns a manifest_invalid problem back into the checker's
// error, so the runner compares the codes and pointers clients receive.
func invalidError(body []byte) error {
	var p struct {
		Code     string `json:"code"`
		Problems []struct {
			Code    validate.Code `json:"code"`
			At      string        `json:"at"`
			Message string        `json:"message"`
		} `json:"problems"`
	}
	if err := json.Unmarshal(body, &p); err != nil {
		return fmt.Errorf("decode the 422 problem: %w", err)
	}
	if p.Code != "manifest_invalid" || len(p.Problems) == 0 {
		return fmt.Errorf("422 without manifest_invalid problems: %s", body)
	}
	invalid := &validate.InvalidError{}
	for _, item := range p.Problems {
		invalid.Problems = append(invalid.Problems, validate.Problem{Code: item.Code, At: item.At, Message: item.Message})
	}
	return invalid
}

func serve(ctx context.Context, h http.Handler, token, method, path string, body []byte) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, method, path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func jsonValue(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}
