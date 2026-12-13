package mcp

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The SDK reports its own conditions as JSON-RPC errors too. No server sent
// these, so they are failures of the connection, not answers.
const (
	codeConnClosing = -32004 // the connection is closing
	codeRejected    = -32005 // the transport rejected the request
)

// errListTimeout is the cause of a list's context when listTimeout passed.
var errListTimeout = errors.New("the tool list took longer than 10 seconds")

// serverError returns the JSON-RPC error the server answered with, when err
// holds one. Under protocol 2026-07-28 such an error can come with HTTP 400
// or 404 (SEP-2575); it is still the server's answer.
func serverError(err error) *jsonrpc.Error {
	var found *jsonrpc.Error
	walk(err, func(e error) bool {
		w, ok := e.(*jsonrpc.Error) //nolint:errorlint // walk visits each wrapped error itself
		if ok && w.Code != codeConnClosing && w.Code != codeRejected {
			found = w
		}
		return found != nil
	})
	return found
}

// walk calls visit on err and every error it wraps, depth first, until
// visit returns true.
func walk(err error, visit func(error) bool) bool {
	if err == nil {
		return false
	}
	if visit(err) {
		return true
	}
	switch u := err.(type) { //nolint:errorlint // walking the tree is what errors.As does; it can't skip the SDK's own codes
	case interface{ Unwrap() error }:
		return walk(u.Unwrap(), visit)
	case interface{ Unwrap() []error }:
		for _, e := range u.Unwrap() {
			if walk(e, visit) {
				return true
			}
		}
	}
	return false
}

// connectionGone reports whether err says the session can't be used again,
// so the next request connects anew.
func connectionGone(err error) bool {
	return errors.Is(err, sdk.ErrConnectionClosed) || errors.Is(err, sdk.ErrSessionMissing)
}

// listKind is what a connect or a tools/list went to: a stdio server, or
// an HTTP one with or without a bearer token.
type listKind uint8

const (
	listHTTP listKind = iota
	listHTTPWithBearer
	listStdio
)

// listOf returns what a list to to goes to.
func listOf(to domain.Endpoint) listKind {
	switch {
	case to.Transport.Stdio():
		return listStdio
	case to.Bearer != "":
		return listHTTPWithBearer
	default:
		return listHTTP
	}
}

// listFailure reads why a connect or a tools/list failed. ctx is the
// caller's and listCtx the list's own, bounded by listTimeout. A 401 or 403
// is authorization_refused when the list sent a bearer token, and
// authorization otherwise (ADR-0030 §6); a 401 carries its Bearer
// challenge (ADR-0034 §4). It returns ctx's error once ctx
// has ended, and a *domain.MCPUnreachableError otherwise.
func listFailure(ctx, listCtx context.Context, err error, ex *exchange, kind listKind) error {
	stdio := kind == listStdio
	unreachable := func(reason domain.MCPUnreachableReason, status int) error {
		failure := &domain.MCPUnreachableError{Reason: reason, HTTPStatus: status, Err: err}
		if failure.Unauthorized() {
			failure.Challenge = ex.bearerChallenge()
		}
		return failure
	}
	status, answered := ex.result()
	var tooLong *listTooLongError
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(context.Cause(listCtx), errListTimeout):
		return &domain.MCPUnreachableError{Reason: domain.MCPTimeout, Err: errListTimeout}
	case errors.As(err, &tooLong):
		return unreachable(domain.MCPListTooLong, 0)
	case errors.Is(err, domain.ErrURLNotAllowed):
		return unreachable(domain.MCPEgressRefused, 0)
	case (status == http.StatusUnauthorized || status == http.StatusForbidden) && kind == listHTTPWithBearer:
		return unreachable(domain.MCPAuthorizationRefused, status)
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return unreachable(domain.MCPNeedsAuthorization, status)
	case status != 0:
		return unreachable(domain.MCPHTTPStatus, status)
	case stdio && connectionGone(err):
		return unreachable(domain.MCPNotRunning, 0)
	case stdio || answered || serverError(err) != nil:
		return unreachable(domain.MCPNotServer, 0)
	case isTLS(err):
		return unreachable(domain.MCPTLS, 0)
	case isTimeout(err):
		return unreachable(domain.MCPTimeout, 0)
	default:
		return unreachable(domain.MCPNoConnection, 0)
	}
}

// listTooLongError is a tool list past maxPages or maxTools.
type listTooLongError struct{ reason string }

func (e *listTooLongError) Error() string { return e.reason }

func isTLS(err error) bool {
	var (
		header   tls.RecordHeaderError
		alert    tls.AlertError
		verify   *tls.CertificateVerificationError
		unknown  x509.UnknownAuthorityError
		hostname x509.HostnameError
		invalid  x509.CertificateInvalidError
	)
	return errors.As(err, &header) || errors.As(err, &alert) || errors.As(err, &verify) ||
		errors.As(err, &unknown) || errors.As(err, &hostname) || errors.As(err, &invalid)
}

func isTimeout(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}
