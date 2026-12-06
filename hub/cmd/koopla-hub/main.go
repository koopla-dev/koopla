// Command koopla-hub runs the Koopla hub.
//
// It is the one package that wires the hub's adapters together (ADR-0001 §2,
// ADR-0005 §8): it opens the store, which runs its migrations, builds the
// registry and access, creates the operator token on the first start, and
// serves the HTTP API until SIGINT or SIGTERM.
//
// With --reset-operator-token it replaces the operator token instead, and
// exits (ADR-0006 §3).
package main

import (
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// version is set at release time with -ldflags "-X main.version=...".
var version = "dev"

// shutdownTimeout is how long in-flight requests get to finish on shutdown.
const shutdownTimeout = 10 * time.Second

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

// run parses args, serves until ctx is done, and returns the process exit
// code.
func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("koopla-hub", flag.ContinueOnError)
	flags.SetOutput(stderr)
	showVersion := flags.Bool("version", false, "print the version and exit")
	// Loopback by default: the hub doesn't terminate TLS, and a token sent
	// over plain HTTP on a network can be read on the way (ADR-0006 §10).
	listen := flags.String("listen", "127.0.0.1:7400", "the address the hub serves its API on")
	dbPath := flags.String("db", "koopla-hub.db", "the SQLite database file; created when missing")
	resetOperator := flags.Bool("reset-operator-token", false,
		"revoke the operator token and every dashboard session, print a new operator token and exit; works while the hub runs")

	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if flags.NArg() > 0 {
		flags.Usage()
		return 2
	}
	if *showVersion {
		if _, err := fmt.Fprintf(stdout, "koopla-hub %s\n", version); err != nil {
			return 1
		}
		return 0
	}

	log := slog.New(slog.NewTextHandler(stderr, nil))
	if *resetOperator {
		if err := reset(ctx, stderr, *dbPath); err != nil {
			log.Error("koopla-hub could not reset the operator token", "error", err)
			return 1
		}
		return 0
	}
	if err := serve(ctx, log, stderr, *listen, *dbPath); err != nil {
		log.Error("koopla-hub stopped", "error", err)
		return 1
	}
	return 0
}

// now is the hub's clock: UTC, truncated to milliseconds.
func now() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }

func serve(ctx context.Context, log *slog.Logger, stderr io.Writer, listen, dbPath string) (err error) {
	store, err := sqlite.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	access := core.NewAccess(store, now, rand.Reader)
	secret, created, err := access.EnsureOperator(ctx)
	if err != nil {
		return err
	}
	if created {
		if err := printOperatorToken(stderr, "Operator token (shown once, keep it somewhere safe):", secret, dbPath); err != nil {
			return err
		}
	}

	mux := http.NewServeMux()
	mux.Handle("/api/", httpapi.New(core.NewRegistry(store, now), access, log))

	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", listen)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	log.Info("koopla-hub listening", "version", version, "addr", ln.Addr().String(), "db", dbPath)

	select {
	case err := <-served:
		return err
	case <-ctx.Done():
	}
	log.Info("koopla-hub shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-served; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// reset replaces the operator token and revokes every session. A running hub
// on the same database rejects the old token on its next request, since
// every request checks the store.
func reset(ctx context.Context, stderr io.Writer, dbPath string) (err error) {
	store, err := sqlite.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	secret, err := core.NewAccess(store, now, rand.Reader).ResetOperator(ctx)
	if err != nil {
		return err
	}
	return printOperatorToken(stderr,
		"New operator token (the old one and every dashboard session no longer work):", secret, dbPath)
}

// printOperatorToken shows the operator token once, with fmt rather than the
// logger, so it never reaches structured logs (ADR-0006 §3).
func printOperatorToken(w io.Writer, heading, secret, dbPath string) error {
	_, err := fmt.Fprintf(w, `%s

  %s

Use it to sign in to the dashboard and with the koopla CLI.
Lost it? Run: koopla-hub --db %s --reset-operator-token

`, heading, secret, dbPath)
	return err
}
