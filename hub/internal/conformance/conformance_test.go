// Package conformance runs the hub against the shared fixtures in spec/fixtures
// (ADR-0004 §5). Compat cases go through the hub's publish step: the rules
// are stored as the active set, the two versions published, and the app's
// check read back from the API (ADR-0022 §12).
//
// Calls and action payloads go through the hub's own code (ADR-0009 §9):
// responses through the JSON-RPC adapter's real Send, and payloads through
// domain.Contract. So do signatures: each valid signature fixture is rebuilt
// as a call and signed by the adapter (ADR-0009 §8). The hub never verifies
// a signature, so it has no Verify.
//
// Events and rules go through the hub's code too (ADR-0010 §10): event
// messages through domain.ParseEventMessage, rules through domain.ParseRule,
// and event payloads and maps through the HTTP API, as an app's events and
// koopla rules apply reach it.
//
// MCP cases go through the hub's sync path (ADR-0025 §9): each case's tools
// are served by the official Go SDK's server over Streamable HTTP, which
// the hub's MCP adapter pairs and syncs through the API, and the manifest is
// read back from it.
package conformance_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/spec/callsig"
	"github.com/koopla-dev/koopla/spec/compat"
	"github.com/koopla-dev/koopla/spec/conformance"
	"github.com/koopla-dev/koopla/spec/validate"
)

func TestHub(t *testing.T) {
	t.Parallel()

	hub := hubs{dir: t.TempDir()}
	checker := conformance.Checker()
	conformance.Run(t, conformance.Subject{
		Manifest: hub.publish,
		Call:     receiveCall(checker.Call),
		Payload:  checkPayload(hub.publishEvent),
		Compare:  hub.compare,
		Event: func(doc []byte) error {
			_, err := domain.ParseEventMessage(doc)
			return err
		},
		Rule: func(doc []byte) error {
			_, err := domain.ParseRule("conformance.yaml", doc)
			return err
		},
		Mapping: hub.plan,
		Sign:    signCall,
		MCP:     hub.syncMCP,
	})
}

// signCall rebuilds a call from a signed request body, sends it through the
// adapter's real Send with the fixture's key and clock, and returns the
// signature the app receives. The adapter must send the fixture's body, id
// and timestamp exactly.
func signCall(secretKey, endpoint, id string, timestamp time.Time, body []byte) (string, error) {
	key, err := callsig.ParseSecretKey(secretKey)
	if err != nil {
		return "", err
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
	if err := json.Unmarshal(body, &f); err != nil {
		return "", fmt.Errorf("the fixture's body is not a request: %w", err)
	}
	if f.ID != id {
		return "", fmt.Errorf("the body's id %q is not webhook-id %q", f.ID, id)
	}

	var (
		got     http.Header
		gotBody []byte
	)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		gotBody, _ = io.ReadAll(r.Body)
		_, _ = fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%q,"result":null}`, id)
	}))
	defer app.Close()
	caller := jsonrpc.New(jsonrpc.Options{Version: "conformance", Key: key, Now: func() time.Time { return timestamp }})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req := domain.CallRequest{
		ID: domain.CallID(id), App: domain.AppID(endpoint), Action: f.Method, Params: f.Params,
		Meta: domain.CallMeta{Rule: f.Meta.Rule, Event: f.Meta.Event, Attempt: f.Meta.Attempt},
	}
	if _, err := caller.Send(ctx, domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportHTTP, URL: app.URL}}, req); err != nil {
		return "", err
	}

	switch {
	case !bytes.Equal(gotBody, body):
		return "", fmt.Errorf("the adapter sent the body %s, not the fixture's", gotBody)
	case got.Get(callsig.HeaderID) != id:
		return "", fmt.Errorf("the adapter sent %s %q, want %q", callsig.HeaderID, got.Get(callsig.HeaderID), id)
	case got.Get(callsig.HeaderTimestamp) != strconv.FormatInt(timestamp.Unix(), 10):
		return "", fmt.Errorf("the adapter sent %s %q, want %d", callsig.HeaderTimestamp, got.Get(callsig.HeaderTimestamp), timestamp.Unix())
	}
	return got.Get(callsig.HeaderSignature), nil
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
	key := callsig.NewSecretKey([callsig.SeedSize]byte{1})
	caller := jsonrpc.New(jsonrpc.Options{Version: "conformance", Key: key})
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
		_, err := caller.Send(ctx, domain.Endpoint{Transport: domain.Transport{Kind: domain.TransportHTTP, URL: app.URL}}, req)
		return err
	}
}

// actionSchema matches the JSON Pointer of an action's input or output.
// testSealingKey seals the server credentials of the hub under test.
var testSealingKey = domain.NewSealingKey([domain.SealingKeyBytes]byte{0x5e, 0xa1})

var actionSchema = regexp.MustCompile(`^/actions/([^/]+)/(input|output)$`)

// eventSchema matches the JSON Pointer of an event's payload. An event's
// name holds no "/" or "~", so it needs no unescaping.
var eventSchema = regexp.MustCompile(`^/events/([^/]+)/payload$`)

// checkPayload checks an action's input or output with domain.Contract, on
// the manifest as ParseManifest reads it, and an event's payload with
// publishEvent.
func checkPayload(publishEvent func(manifest []byte, event string, value []byte) error) func([]byte, string, []byte) error {
	return func(manifest []byte, schema string, value []byte) error {
		if event := eventSchema.FindStringSubmatch(schema); event != nil {
			return publishEvent(manifest, event[1], value)
		}
		match := actionSchema.FindStringSubmatch(schema)
		if match == nil {
			return fmt.Errorf("the payload's schema %s is no action's input or output and no event's payload", schema)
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

// hubs runs each case on a fresh hub, through its HTTP API as the operator.
type hubs struct{ dir string }

// publish sends a manifest through the hub's real request path: it POSTs the
// document, then reads the version back (ADR-0005 §9, ADR-0007 §11).
func (h hubs) publish(doc []byte) error {
	return h.with(func(ctx context.Context, api http.Handler, token string) error {
		rec := serve(ctx, api, token, http.MethodPost, "/api/v1/manifests", doc)
		switch rec.Code {
		case http.StatusCreated:
			return readBack(ctx, api, token, rec.Header().Get("Location"), doc)
		case http.StatusUnprocessableEntity:
			return invalidError(rec.Body.Bytes(), "manifest_invalid", "")
		default:
			return fmt.Errorf("POST /api/v1/manifests: %d %s", rec.Code, rec.Body)
		}
	})
}

// publishEvent publishes the manifest, then an event of it with value as
// its payload, as the app would. The problems point into the message, under
// /payload, and come back pointing into the payload.
func (h hubs) publishEvent(manifest []byte, event string, value []byte) error {
	m, err := domain.ParseManifest(manifest)
	if err != nil {
		return fmt.Errorf("the payload's manifest: %w", err)
	}
	msg, err := json.Marshal(map[string]json.RawMessage{"event": mustJSON(event), "payload": value})
	if err != nil {
		return err
	}
	return h.with(func(ctx context.Context, api http.Handler, token string) error {
		if err := mustPublish(ctx, api, token, manifest); err != nil {
			return err
		}
		path := "/api/v1/apps/" + string(m.App) + "/events"
		rec := serve(ctx, api, token, http.MethodPost, path, msg)
		switch rec.Code {
		case http.StatusAccepted:
			return nil
		case http.StatusUnprocessableEntity:
			return invalidError(rec.Body.Bytes(), "event_invalid", "/payload")
		default:
			return fmt.Errorf("POST %s: %d %s", path, rec.Code, rec.Body)
		}
	})
}

// plan publishes the manifests, then plans a set of the one rule, as koopla
// rules apply does. The problems point into the request, under
// /rules/0/rule, and come back pointing into the rule.
func (h hubs) plan(rule []byte, manifests [][]byte) error {
	req, err := json.Marshal(map[string]any{
		"rules": []map[string]json.RawMessage{{"source": mustJSON("conformance.yaml"), "rule": rule}},
	})
	if err != nil {
		return err
	}
	return h.with(func(ctx context.Context, api http.Handler, token string) error {
		for _, m := range manifests {
			if err := mustPublish(ctx, api, token, m); err != nil {
				return err
			}
		}
		rec := serve(ctx, api, token, http.MethodPost, "/api/v1/rules/plan", req)
		switch rec.Code {
		case http.StatusOK:
			return nil
		case http.StatusUnprocessableEntity:
			return invalidError(rec.Body.Bytes(), "rules_invalid", "/rules/0/rule")
		default:
			return fmt.Errorf("POST /api/v1/rules/plan: %d %s", rec.Code, rec.Body)
		}
	})
}

func mustPublish(ctx context.Context, api http.Handler, token string, manifest []byte) error {
	if rec := serve(ctx, api, token, http.MethodPost, "/api/v1/manifests", manifest); rec.Code != http.StatusCreated {
		return fmt.Errorf("POST /api/v1/manifests: %d %s", rec.Code, rec.Body)
	}
	return nil
}

func mustJSON(s string) json.RawMessage {
	b, _ := json.Marshal(s) //nolint:errchkjson // a string always encodes
	return b
}

// compare stores rules as the active set, publishes before and then after,
// and returns the report the publish step stored, as GET
// /api/v1/apps/{app}/check sends it. The rules are stored without the
// plan's check, since their other apps aren't on the hub.
func (h hubs) compare(before, after []byte, rules [][]byte) (compat.Report, error) {
	var report compat.Report
	err := h.withStore(nil, func(ctx context.Context, store *sqlite.Store, api http.Handler, token string) error {
		m, err := domain.ParseManifest(before)
		if err != nil {
			return fmt.Errorf("before: %w", err)
		}
		set := domain.RuleSetRecord{Revision: 1, AppliedAt: time.Now().UTC(), AppliedBy: "tok_conformance"}
		for i, doc := range rules {
			r, err := domain.ParseRule(fmt.Sprintf("rules/%d.yaml", i), doc)
			if err != nil {
				return fmt.Errorf("rule %d: %w", i, err)
			}
			set.Rules = append(set.Rules, r.RuleRecord)
		}
		if err := store.Update(ctx, func(tx core.Tx) error { return tx.AddRuleSet(ctx, set) }); err != nil {
			return err
		}
		for _, doc := range [][]byte{before, after} {
			if rec := serve(ctx, api, token, http.MethodPost, "/api/v1/manifests", doc); rec.Code != http.StatusCreated {
				return fmt.Errorf("publish: %d %s", rec.Code, rec.Body)
			}
		}
		rec := serve(ctx, api, token, http.MethodGet, "/api/v1/apps/"+string(m.App)+"/check", nil)
		if rec.Code != http.StatusOK {
			return fmt.Errorf("GET check: %d %s", rec.Code, rec.Body)
		}
		report, err = checkReport(rec.Body.Bytes())
		return err
	})
	return report, err
}

// checkReport turns an AppCheck body back into the report it sends.
func checkReport(body []byte) (compat.Report, error) {
	var check struct {
		Report struct {
			Findings []struct {
				Code   compat.Code   `json:"code"`
				Effect compat.Effect `json:"effect"`
				At     string        `json:"at"`
				Path   []string      `json:"path"`
				Reason string        `json:"reason"`
				Rules  []compat.Use  `json:"rules"`
			} `json:"findings"`
		} `json:"report"`
	}
	if err := json.Unmarshal(body, &check); err != nil {
		return compat.Report{}, fmt.Errorf("decode the check: %w", err)
	}
	var out compat.Report
	for _, f := range check.Report.Findings {
		out.Findings = append(out.Findings, compat.Finding{
			Code: f.Code, Effect: f.Effect, At: f.At, Path: f.Path, Reason: f.Reason, Rules: f.Rules,
		})
	}
	return out, nil
}

// with runs fn against a hub on a fresh store, with its operator token.
func (h hubs) with(fn func(ctx context.Context, api http.Handler, token string) error) error {
	return h.withStore(nil, func(ctx context.Context, _ *sqlite.Store, api http.Handler, token string) error {
		return fn(ctx, api, token)
	})
}

// withStore is with, and hands fn the store too. With servers, the API
// pairs and syncs MCP apps through them.
func (h hubs) withStore(servers core.MCPServers, fn func(ctx context.Context, store *sqlite.Store, api http.Handler, token string) error) (err error) {
	dir, err := os.MkdirTemp(h.dir, "hub-")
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
	access := core.NewAccess(store, feed, now, rand.Reader, core.Hooks{}, testSealingKey)
	token, _, err := access.EnsureOperator(ctx)
	if err != nil {
		return err
	}
	settings, err := core.NewSettings(ctx, store, feed, now, rand.Reader, core.SettingsDefaults{Name: "conformance", PublicURL: "http://127.0.0.1:7400"})
	if err != nil {
		return err
	}
	cfg := httpapi.Config{
		Registry: core.NewRegistry(store, feed, now, rand.Reader, core.Hooks{}),
		Access:   access,
		Events:   core.NewEvents(store, now, rand.Reader, func() {}, func(domain.EventID) {}, nil),
		Rules:    core.NewRules(store, feed, now, rand.Reader, core.Hooks{}),
		Feed:     feed,
		Monitor:  core.NewMonitor(store, feed, now, log),
		Settings: settings,
		Version:  "dev",
		Log:      log,
	}
	if servers != nil {
		cfg.MCP = core.NewMCP(access, servers)
		redirect, err := domain.ParsePublicURL("http://127.0.0.1:7400")
		if err != nil {
			return err
		}
		cfg.Consents = core.NewConsents(cfg.MCP, noAuthorizationServers{}, redirect, "conformance")
	}
	api := httpapi.New(cfg)

	return fn(ctx, store, api, token)
}

// noAuthorizationServers is core.AuthorizationServers for MCP servers that
// need no sign-in, as the reference servers don't: it finds none.
type noAuthorizationServers struct{}

func (noAuthorizationServers) Discover(context.Context, string, domain.AuthChallenge) (domain.AuthorizationServer, error) {
	return domain.AuthorizationServer{}, &domain.OAuthUnavailableError{Reason: domain.OAuthNoMetadata}
}

func (noAuthorizationServers) Register(context.Context, domain.AuthorizationServer, domain.ClientMetadata) (domain.ClientRegistration, error) {
	return domain.ClientRegistration{}, errNoSignIn
}

func (noAuthorizationServers) Exchange(context.Context, domain.Consent, domain.Secret) (domain.OAuthTokens, error) {
	return domain.OAuthTokens{}, errNoSignIn
}

func (noAuthorizationServers) Refresh(context.Context, domain.OAuthGrant) (domain.OAuthTokens, error) {
	return domain.OAuthTokens{}, errNoSignIn
}

func (noAuthorizationServers) Revoke(context.Context, domain.OAuthGrant) error { return errNoSignIn }

// errNoSignIn is what noAuthorizationServers fails with past discovery.
var errNoSignIn = errors.New("the conformance suite signs in to no authorization server")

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

// invalidError turns a 422 problem with the given code back into the
// checker's error, so the runner compares the codes and pointers clients
// receive. Each pointer loses prefix, which a problem in the request has
// and the fixture's doesn't.
func invalidError(body []byte, code, prefix string) error {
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
	if p.Code != code || len(p.Problems) == 0 {
		return fmt.Errorf("422 without %s problems: %s", code, body)
	}
	invalid := &validate.InvalidError{}
	for _, item := range p.Problems {
		at, ok := strings.CutPrefix(item.At, prefix)
		if !ok || (at != "" && at[0] != '/') {
			return fmt.Errorf("a problem at %q, outside %s: %s", item.At, prefix, body)
		}
		invalid.Problems = append(invalid.Problems, validate.Problem{Code: item.Code, At: at, Message: item.Message})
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
