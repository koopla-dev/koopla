package domain

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// TransportKind is how the hub reaches an app (spec README §2).
type TransportKind string

// The transport kinds of spec 0.1.
const (
	TransportHTTP      TransportKind = "http"
	TransportWebSocket TransportKind = "websocket"
	TransportMCP       TransportKind = "mcp"
)

// Transport is a manifest's "transport". URL is empty for WebSocket apps,
// which connect to the hub.
type Transport struct {
	Kind TransportKind
	URL  string
}

// DefaultActionTimeout is how long the hub waits for an action that sets no
// "timeoutMs" (spec README §3).
const DefaultActionTimeout = 10 * time.Second

// Action is one action a manifest declares. Its schemas live in the
// manifest's Contract.
type Action struct {
	Name string
	// Timeout is the action's "timeoutMs", or DefaultActionTimeout.
	Timeout time.Duration
	// Idempotent is the action's "idempotent": calling it twice with the
	// same id and input has the same effect as once. It decides whether an
	// attempt that may have run is retried (ADR-0013 §3).
	Idempotent bool
}

// Manifest is one checked manifest version. Document is its canonical form
// and Digest identifies that form.
type Manifest struct {
	App     AppID
	Version Version
	// Group is the manifest's "group", a label for people, or empty when it
	// has none (ADR-0012 §4).
	Group     string
	Transport Transport
	Actions   []Action // sorted by name
	Events    []string // names, sorted
	Document  []byte
	Digest    string // "sha256:" and the hex SHA-256 of Document
}

// ManifestRecord is a manifest version as the hub stored it. It never changes
// once stored.
type ManifestRecord struct {
	Manifest
	PublishedAt time.Time
}

// ParseManifest checks a manifest from outside the hub with spec/validate,
// the hub's only manifest validation, and returns it in canonical form. It
// returns an *InvalidManifestError, or an error matching ErrNotJSON.
func ParseManifest(doc []byte) (Manifest, error) {
	if _, err := validate.Manifest(doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return Manifest{}, &InvalidManifestError{Problems: invalid.Problems}
		case errors.Is(err, validate.ErrNotJSON):
			return Manifest{}, fmt.Errorf("%w: %w", ErrNotJSON, err)
		default:
			return Manifest{}, fmt.Errorf("check the manifest: %w", err)
		}
	}
	canonical, err := canonicalize(doc)
	if err != nil {
		return Manifest{}, err
	}
	return DecodeManifest(canonical)
}

// DecodeManifest decodes a canonical document that already passed
// ParseManifest, such as one read back from a store. It does not check it
// again.
func DecodeManifest(document []byte) (Manifest, error) {
	var d manifestDocument
	if err := json.Unmarshal(document, &d); err != nil {
		return Manifest{}, fmt.Errorf("decode the manifest: %w", err)
	}
	version, err := ParseVersion(d.Version)
	if err != nil {
		return Manifest{}, fmt.Errorf("decode the manifest: %w", err)
	}
	kind := TransportKind(d.Transport.Kind)
	if !slices.Contains([]TransportKind{TransportHTTP, TransportWebSocket, TransportMCP}, kind) {
		return Manifest{}, fmt.Errorf("decode the manifest: unknown transport kind %q", kind)
	}
	sum := sha256.Sum256(document)
	return Manifest{
		App:       AppID(d.App),
		Version:   version,
		Group:     d.Group,
		Transport: Transport{Kind: kind, URL: d.Transport.URL},
		Actions:   actions(d.Actions),
		Events:    names(d.Events),
		Document:  document,
		Digest:    "sha256:" + hex.EncodeToString(sum[:]),
	}, nil
}

// manifestDocument is the part of the spec's manifest format the hub reads.
// It is the spec's format, not a domain type, so it carries JSON tags.
type manifestDocument struct {
	App       string `json:"app"`
	Version   string `json:"version"`
	Group     string `json:"group"`
	Transport struct {
		Kind string `json:"kind"`
		URL  string `json:"url"`
	} `json:"transport"`
	Actions map[string]actionDocument  `json:"actions"`
	Events  map[string]json.RawMessage `json:"events"`
}

type actionDocument struct {
	TimeoutMs  *int64 `json:"timeoutMs"`
	Idempotent bool   `json:"idempotent"`
}

// Action returns the action the manifest declares under name.
func (m Manifest) Action(name string) (Action, bool) {
	i, ok := slices.BinarySearchFunc(m.Actions, name, func(a Action, name string) int {
		return strings.Compare(a.Name, name)
	})
	if !ok {
		return Action{}, false
	}
	return m.Actions[i], true
}

func actions(m map[string]actionDocument) []Action {
	out := make([]Action, 0, len(m))
	for name, d := range m {
		timeout := DefaultActionTimeout
		if d.TimeoutMs != nil {
			timeout = time.Duration(*d.TimeoutMs) * time.Millisecond
		}
		out = append(out, Action{Name: name, Timeout: timeout, Idempotent: d.Idempotent})
	}
	slices.SortFunc(out, func(a, b Action) int { return strings.Compare(a.Name, b.Name) })
	return out
}

func names(m map[string]json.RawMessage) []string {
	out := make([]string, 0, len(m))
	for name := range m {
		out = append(out, name)
	}
	slices.Sort(out)
	return out
}

// WithVersion returns the manifest with its "version" set to v, in
// canonical form, and everything else as it was. A version never makes a
// valid manifest invalid, so it is not checked again. The hub picks an MCP
// app's versions itself (ADR-0025 §5), and compares two of its documents
// without their versions by giving one the other's.
func (m Manifest) WithVersion(v Version) (Manifest, error) {
	doc, err := decodeNumbers(m.Document)
	if err != nil {
		return Manifest{}, err
	}
	fields, ok := doc.(map[string]any)
	if !ok {
		return Manifest{}, fmt.Errorf("canonicalize: the manifest is not an object")
	}
	fields["version"] = v.String()
	canonical, err := encodeCanonical(fields)
	if err != nil {
		return Manifest{}, err
	}
	return DecodeManifest(canonical)
}

// canonicalize re-encodes a JSON document, a manifest or a rule, with object keys sorted, no
// whitespace, no HTML escaping, and numbers exactly as written (ADR-0005 §2).
func canonicalize(doc []byte) ([]byte, error) {
	v, err := decodeNumbers(doc)
	if err != nil {
		return nil, err
	}
	return encodeCanonical(v)
}

// decodeNumbers decodes one JSON value, keeping numbers as written.
func decodeNumbers(doc []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(doc))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, fmt.Errorf("canonicalize: %w", err)
	}
	return v, nil
}

// encodeCanonical encodes a decoded value as canonicalize does.
func encodeCanonical(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, fmt.Errorf("canonicalize: %w", err)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}
