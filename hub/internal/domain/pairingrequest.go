package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/koopla-dev/koopla/spec/validate"
)

// PairingRequest is the body of POST /api/v1/pairings: a pairing code with
// either the app's manifest (ADR-0007 §4) or the address of an MCP server
// whose tools the hub publishes as the app's (ADR-0025 §7). Exactly one of
// Manifest and MCP is set.
type PairingRequest struct {
	// Code is the pairing code as people type it.
	Code string
	// Manifest is the manifest form's document, unchecked: Access.Pair
	// checks it.
	Manifest []byte
	// MCP is the mcp form's server.
	MCP *MCPPairing
}

// MCPPairing names the MCP server a pairing connects: the app's id, its
// streamable HTTP endpoint, and the bearer token the hub presents there, ""
// for none (ADR-0030 §7), or OAuth, to sign the hub in instead
// (ADR-0034 §6). Never both.
type MCPPairing struct {
	App    AppID
	URL    string
	Bearer Secret
	OAuth  *OAuthPairing
}

// OAuthPairing is a pairing's oauth member (ADR-0034 §6): with no Consent
// it starts a sign-in, and with one it asks how that sign-in stands.
type OAuthPairing struct {
	Consent ConsentID
}

// InvalidPairingRequestError reports a pairing request that breaks
// PairingRequest in hub-api.schema.json.
type InvalidPairingRequestError struct {
	Problems []validate.Problem
}

func (e *InvalidPairingRequestError) Error() string {
	return "pairing request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrPairingRequestNotJSON is returned when a pairing request is not one
// JSON value. Errors that match it also match validate.ErrNotJSON.
var ErrPairingRequestNotJSON = errors.New("the pairing request is not JSON")

// ParsePairingRequest checks a pairing request against PairingRequest in
// hub-api.schema.json and decodes it. It returns an
// *InvalidPairingRequestError, or an error matching
// ErrPairingRequestNotJSON.
//
// The bearer token is checked apart from the schema, with CheckBearerToken,
// so no problem repeats it (ADR-0030 §10).
func ParsePairingRequest(doc []byte) (PairingRequest, error) {
	doc, bearer, bearerProblem := takeBearer(doc, "mcp", "bearer")
	err := validate.HubAPI("PairingRequest", doc)
	if err == nil && bearerProblem != nil {
		err = &validate.InvalidError{}
	}
	if err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return PairingRequest{}, &InvalidPairingRequestError{Problems: withProblem(invalid.Problems, bearerProblem)}
		case errors.Is(err, validate.ErrNotJSON):
			return PairingRequest{}, fmt.Errorf("%w: %w", ErrPairingRequestNotJSON, err)
		default:
			return PairingRequest{}, fmt.Errorf("check the pairing request: %w", err)
		}
	}
	var d struct {
		Code     string          `json:"code"`
		Manifest json.RawMessage `json:"manifest"`
		MCP      *struct {
			App   string `json:"app"`
			URL   string `json:"url"`
			OAuth *struct {
				Consent string `json:"consent"`
			} `json:"oauth"`
		} `json:"mcp"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return PairingRequest{}, fmt.Errorf("decode the pairing request: %w", err)
	}
	out := PairingRequest{Code: d.Code, Manifest: d.Manifest}
	if d.MCP != nil {
		out.MCP = &MCPPairing{App: AppID(d.MCP.App), URL: d.MCP.URL, Bearer: bearer}
		if d.MCP.OAuth != nil {
			out.MCP.OAuth = &OAuthPairing{Consent: ConsentID(d.MCP.OAuth.Consent)}
		}
	}
	return out, nil
}

// ServerCredentialRequest is the body of PUT
// /api/v1/tokens/{id}/server-credential: the bearer token the hub presents
// to the MCP server the token serves (ADR-0030 §7).
type ServerCredentialRequest struct {
	Bearer Secret
}

// InvalidServerCredentialRequestError reports a server credential request
// that breaks ServerCredentialRequest in hub-api.schema.json. No problem
// repeats the token.
type InvalidServerCredentialRequestError struct {
	Problems []validate.Problem
}

func (e *InvalidServerCredentialRequestError) Error() string {
	return "server credential request " + (&validate.InvalidError{Problems: e.Problems}).Error()
}

// ErrServerCredentialRequestNotJSON is returned when a server credential
// request is not one JSON value. Errors that match it also match
// validate.ErrNotJSON.
var ErrServerCredentialRequestNotJSON = errors.New("the server credential request is not JSON")

// ParseServerCredentialRequest checks a server credential request against
// ServerCredentialRequest in hub-api.schema.json, with the bearer token
// checked by CheckBearerToken, and decodes it. It returns an
// *InvalidServerCredentialRequestError, or an error matching
// ErrServerCredentialRequestNotJSON.
func ParseServerCredentialRequest(doc []byte) (ServerCredentialRequest, error) {
	doc, bearer, bearerProblem := takeBearer(doc, "bearer")
	err := validate.HubAPI("ServerCredentialRequest", doc)
	if err == nil && bearerProblem != nil {
		err = &validate.InvalidError{}
	}
	if err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return ServerCredentialRequest{}, &InvalidServerCredentialRequestError{Problems: withProblem(invalid.Problems, bearerProblem)}
		case errors.Is(err, validate.ErrNotJSON):
			return ServerCredentialRequest{}, fmt.Errorf("%w: %w", ErrServerCredentialRequestNotJSON, err)
		default:
			return ServerCredentialRequest{}, fmt.Errorf("check the server credential request: %w", err)
		}
	}
	return ServerCredentialRequest{Bearer: bearer}, nil
}

// takeBearer replaces the string member at path in doc with a placeholder
// that BearerToken accepts, so the schema never sees the value and no
// problem it makes repeats it. It checks the value with CheckBearerToken,
// and returns doc with the placeholder, the value when it holds, and the
// problem when it doesn't. A doc that isn't JSON objects
// down to path, or whose member isn't a string, is returned as it is, for
// the schema to report.
func takeBearer(doc []byte, path ...string) ([]byte, Secret, *validate.Problem) {
	var root map[string]json.RawMessage
	if json.Unmarshal(doc, &root) != nil {
		return doc, "", nil
	}
	parents := []map[string]json.RawMessage{root}
	for _, member := range path[:len(path)-1] {
		var next map[string]json.RawMessage
		if json.Unmarshal(parents[len(parents)-1][member], &next) != nil || next == nil {
			return doc, "", nil
		}
		parents = append(parents, next)
	}
	last := path[len(path)-1]
	raw, ok := parents[len(parents)-1][last]
	var value string
	if !ok || json.Unmarshal(raw, &value) != nil {
		return doc, "", nil
	}
	parents[len(parents)-1][last] = json.RawMessage(`"` + redacted + `"`)
	for i := len(parents) - 1; i > 0; i-- {
		b, err := json.Marshal(parents[i])
		if err != nil {
			return doc, "", nil
		}
		parents[i-1][path[i-1]] = b
	}
	out, err := json.Marshal(root)
	if err != nil {
		return doc, "", nil
	}
	if msg := CheckBearerToken(value); msg != "" {
		return out, "", &validate.Problem{Code: validate.CodeSchema, At: "/" + strings.Join(path, "/"), Message: msg}
	}
	return out, Secret(value), nil
}

// withProblem returns problems with p added, when there is one.
func withProblem(problems []validate.Problem, p *validate.Problem) []validate.Problem {
	if p == nil {
		return problems
	}
	return append(slices.Clone(problems), *p)
}
