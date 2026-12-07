package domain

import (
	"encoding/json"
	"errors"
	"fmt"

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

// MCPPairing names the MCP server a pairing connects: the app's id, and
// its streamable HTTP endpoint.
type MCPPairing struct {
	App AppID
	URL string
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
func ParsePairingRequest(doc []byte) (PairingRequest, error) {
	if err := validate.HubAPI("PairingRequest", doc); err != nil {
		var invalid *validate.InvalidError
		switch {
		case errors.As(err, &invalid):
			return PairingRequest{}, &InvalidPairingRequestError{Problems: invalid.Problems}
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
			App string `json:"app"`
			URL string `json:"url"`
		} `json:"mcp"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return PairingRequest{}, fmt.Errorf("decode the pairing request: %w", err)
	}
	out := PairingRequest{Code: d.Code, Manifest: d.Manifest}
	if d.MCP != nil {
		out.MCP = &MCPPairing{App: AppID(d.MCP.App), URL: d.MCP.URL}
	}
	return out, nil
}
