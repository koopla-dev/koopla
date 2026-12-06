// Command koopla-hub runs the Koopla hub.
//
// It is the one package that wires the hub's adapters together (ADR-0001 §2,
// ADR-0005 §8, ADR-0007 §1): it opens the store, which runs its migrations,
// builds the registry, the feed and the health monitor, and serves the HTTP
// API under /api/ and the dashboard at / until SIGINT or SIGTERM.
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
	"sync"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/dashboard"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
)

// version is set at release time with -ldflags "-X main.version=...".
var version = "dev"

const (
	// shutdownTimeout is how long in-flight requests get to finish on
	// shutdown.
	shutdownTimeout = 10 * time.Second
	// checkEvery is how often the monitor checks health and presence.
	checkEvery = 5 * time.Second
)

// config is what the flags set.
type config struct {
	listen, dbPath, name string
}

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
	name := flags.String("name", defaultName(), "the hub's name, as the dashboard shows it")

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
	if err := serve(ctx, log, config{listen: *listen, dbPath: *dbPath, name: *name}); err != nil {
		log.Error("koopla-hub stopped", "error", err)
		return 1
	}
	return 0
}

// defaultName is the machine's host name, or koopla-hub if it can't be read.
func defaultName() string {
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return "koopla-hub"
}

func serve(ctx context.Context, log *slog.Logger, cfg config) (err error) {
	store, err := sqlite.Open(ctx, cfg.dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	now := func() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }
	feed := core.NewFeed()
	monitor := core.NewMonitor(store, feed, now, log)
	monitor.Check(ctx)
	monitorCtx, stopMonitor := context.WithCancel(ctx)
	var monitoring sync.WaitGroup
	monitoring.Go(func() { monitor.Run(monitorCtx, checkEvery) })
	// The monitor reads the store, so it stops before the store closes.
	defer func() {
		stopMonitor()
		monitoring.Wait()
	}()

	mux := http.NewServeMux()
	mux.Handle("/api/", httpapi.New(httpapi.Config{
		Registry: core.NewRegistry(store, feed, now),
		Feed:     feed,
		Monitor:  monitor,
		Name:     cfg.name,
		Version:  version,
		Log:      log,
	}))
	mux.Handle("/", dashboard.New(dashboard.Files()))

	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", cfg.listen)
	if err != nil {
		return err
	}
	// No WriteTimeout: it would cut the stream (ADR-0007 §3).
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	// Shutdown waits for open requests, and a stream never ends by itself.
	srv.RegisterOnShutdown(feed.Close)
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	log.Info("koopla-hub listening", "version", version, "addr", ln.Addr().String(), "db", cfg.dbPath, "name", cfg.name)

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
