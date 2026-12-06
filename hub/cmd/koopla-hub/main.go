// Command koopla-hub runs the Koopla hub.
//
// It is the one package that wires the hub's adapters together (ADR-0001 §2,
// ADR-0005 §8): it opens the store, which runs its migrations, builds the
// registry and serves the HTTP API until SIGINT or SIGTERM.
package main

import (
	"context"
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
	// Loopback by default: until BORG-394 adds tokens, the API has no
	// authentication.
	listen := flags.String("listen", "127.0.0.1:7400", "the address the hub serves its API on")
	dbPath := flags.String("db", "koopla-hub.db", "the SQLite database file; created when missing")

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
	if err := serve(ctx, log, *listen, *dbPath); err != nil {
		log.Error("koopla-hub stopped", "error", err)
		return 1
	}
	return 0
}

func serve(ctx context.Context, log *slog.Logger, listen, dbPath string) (err error) {
	store, err := sqlite.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	now := func() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }
	mux := http.NewServeMux()
	mux.Handle("/api/", httpapi.New(core.NewRegistry(store, now), log))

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
