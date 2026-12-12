package main

// The hub's single-user mode (ADR-0032 §2): with --home, the database, the
// operator token, the state file, the lock and the log all live in one
// folder, for one OS user. These are concerns of the process, not of the
// hub's core, so they live here beside the flags.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The files of a home.
const (
	homeDB            = "hub.db"
	homeOperatorToken = "operator-token"
	homeState         = "hub.json"
	homeLock          = "hub.lock"
	homeLog           = "hub.log"
	homeOldLog        = "hub.log.1"
)

// logRotateAt is the size at which hub.log becomes hub.log.1 when the hub
// starts.
const logRotateAt = 10 << 20

// home is the folder a hub started with --home keeps everything in.
type home string

func (h home) path(name string) string { return filepath.Join(string(h), name) }

// prepare creates the folder when it is missing, readable by its owner only,
// since it holds the operator token.
func (h home) prepare() error {
	if err := os.MkdirAll(string(h), 0o700); err != nil {
		return err
	}
	// MkdirAll leaves an existing folder as it is, and the umask applies to
	// a new one.
	return os.Chmod(string(h), 0o700) //nolint:gosec // G302: a folder needs x for its owner to enter it; no one else gets anything
}

// HomeLockedError is returned when another hub serves the same home.
type HomeLockedError struct {
	Home string
	// PID is the other hub's, as its hub.json says, or 0 when it can't be
	// read.
	PID int
}

func (e *HomeLockedError) Error() string {
	if e.PID > 0 {
		return fmt.Sprintf("another koopla-hub (pid %d) is serving %s", e.PID, e.Home)
	}
	return "another koopla-hub is serving " + e.Home
}

// lock takes the home's lock, held until unlock or the process ends: the
// OS releases it when the process dies, so a crash never leaves it stale.
// It is taken before the store opens, so one hub process owns the database
// (ADR-0013 §7).
func (h home) lock() (unlock func() error, err error) {
	f, err := os.OpenFile(h.path(homeLock), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	switch err := lockFile(f); {
	case errors.Is(err, errLocked):
		_ = f.Close()
		locked := &HomeLockedError{Home: string(h)}
		if state, err := h.readState(); err == nil {
			locked.PID = state.PID
		}
		return nil, locked
	case err != nil:
		_ = f.Close()
		return nil, err
	}
	return func() error { return errors.Join(unlockFile(f), f.Close()) }, nil
}

// openLog opens hub.log for appending. When it has reached logRotateAt, it
// first becomes hub.log.1, replacing the older one.
func (h home) openLog() (*os.File, error) {
	name := h.path(homeLog)
	info, err := os.Stat(name)
	switch {
	case err == nil && info.Size() >= logRotateAt:
		if err := os.Rename(name, h.path(homeOldLog)); err != nil {
			return nil, err
		}
	case err != nil && !errors.Is(err, fs.ErrNotExist):
		return nil, err
	}
	return os.OpenFile(name, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600) //nolint:gosec // G304: hub.log in the home the user named with --home
}

// localHub is hub.json: spec's LocalHub, the process serving the home. Its
// keys are in the spec's order.
type localHub struct {
	PID       int    `json:"pid"`
	URL       string `json:"url"`
	Version   string `json:"version"`
	StartedAt string `json:"startedAt"`
}

// newLocalHub describes this process, serving at addr since startedAt.
func newLocalHub(addr net.Addr, startedAt time.Time) localHub {
	return localHub{
		PID:       os.Getpid(),
		URL:       "http://" + addr.String(),
		Version:   version,
		StartedAt: startedAt.UTC().Format("2006-01-02T15:04:05.000Z"),
	}
}

// writeState writes hub.json atomically, so a reader never sees half of it.
func (h home) writeState(state localHub) error {
	body, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(h.path(homeState), append(body, '\n'))
}

func (h home) readState() (localHub, error) {
	body, err := os.ReadFile(h.path(homeState))
	if err != nil {
		return localHub{}, err
	}
	var state localHub
	err = json.Unmarshal(body, &state)
	return state, err
}

// removeState removes hub.json after a clean shutdown.
func (h home) removeState() error {
	if err := os.Remove(h.path(homeState)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// writeOperatorToken writes the operator token and a newline, readable by
// the owner only.
func (h home) writeOperatorToken(secret string) error {
	return writeAtomic(h.path(homeOperatorToken), []byte(secret+"\n"))
}

// readOperatorToken returns the token the file holds, without its newline.
func (h home) readOperatorToken() (string, error) {
	body, err := os.ReadFile(h.path(homeOperatorToken))
	if err != nil {
		return "", err
	}
	return string(bytes.TrimSpace(body)), nil
}

// operatorAccess is what keeping the operator token file needs of
// core.Access.
type operatorAccess interface {
	EnsureOperator(ctx context.Context) (secret string, created bool, err error)
	Authenticate(ctx context.Context, secret string) (domain.Principal, error)
	ResetOperator(ctx context.Context) (string, error)
}

var _ operatorAccess = (*core.Access)(nil)

// tokenOutcome is what keepOperatorToken did.
type tokenOutcome int

const (
	tokenKept    tokenOutcome = iota // the file authenticates as the operator
	tokenCreated                     // the store had no operator token
	tokenRenewed                     // the file was missing or didn't authenticate
)

// keepOperatorToken makes operator-token hold the operator token, at every
// start before the hub listens (ADR-0032 §2). A file that is missing or
// doesn't authenticate as the operator is replaced with a new token, which
// signs out every dashboard session as any reset does. reason says why, for
// the log; it never holds a secret.
func (h home) keepOperatorToken(ctx context.Context, access operatorAccess) (outcome tokenOutcome, reason string, err error) {
	secret, created, err := access.EnsureOperator(ctx)
	if err != nil {
		return 0, "", err
	}
	if created {
		return tokenCreated, "", h.writeOperatorToken(secret)
	}
	reason, err = h.operatorTokenProblem(ctx, access)
	if err != nil || reason == "" {
		return tokenKept, "", err
	}
	if secret, err = access.ResetOperator(ctx); err != nil {
		return 0, "", err
	}
	return tokenRenewed, reason, h.writeOperatorToken(secret)
}

// operatorTokenProblem says why the file can't be used as the operator
// token, or "" when it can.
func (h home) operatorTokenProblem(ctx context.Context, access operatorAccess) (string, error) {
	secret, err := h.readOperatorToken()
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "the file is missing", nil
	case err != nil:
		return "", err
	}
	who, err := access.Authenticate(ctx, secret)
	switch {
	case errors.Is(err, domain.ErrUnauthenticated):
		return "the hub doesn't accept the file's token", nil
	case err != nil:
		return "", err
	case who.Kind != domain.PrincipalOperator:
		return "the file's token isn't the operator's", nil
	}
	return "", nil
}

// writeAtomic writes body to a temporary file beside name, readable by its
// owner only, and renames it over name.
func writeAtomic(name string, body []byte) (err error) {
	f, err := os.CreateTemp(filepath.Dir(name), "."+filepath.Base(name)+".*")
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = os.Remove(f.Name())
		}
	}()
	if _, err := f.Write(body); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	// CreateTemp makes the file 0600 already; Chmod makes it so on every
	// platform's umask.
	if err := os.Chmod(f.Name(), 0o600); err != nil {
		return err
	}
	return os.Rename(f.Name(), name)
}

// LoopbackError is returned when --home is given an address off the
// machine: a single-user hub serves the person at the keyboard only.
type LoopbackError struct{ Listen string }

func (e *LoopbackError) Error() string {
	return fmt.Sprintf("--listen %s isn't a loopback address; with --home the hub serves 127.0.0.0/8, [::1] or localhost only", e.Listen)
}

// checkLoopback returns a *LoopbackError unless listen is a loopback
// address.
func checkLoopback(listen string) error {
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return &LoopbackError{Listen: listen}
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return nil
	}
	return &LoopbackError{Listen: listen}
}
