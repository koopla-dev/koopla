// Command koopla-hub runs the Koopla hub.
//
// It is the one package that wires the hub's adapters together (ADR-0001 §2,
// ADR-0005 §8, ADR-0008 §1): it opens the store, which runs its migrations,
// builds the registry, access, the feed, the health monitor, calls with
// their JSON-RPC caller (ADR-0009), the rule engine with its dispatcher
// (ADR-0010), the Events feed with its activity (ADR-0015), and the audit
// log with its webhook stream (ADR-0019), creates the operator token and the
// key that signs calls on the first start, and serves the HTTP API under /api/ and the dashboard at /
// until SIGINT or SIGTERM.
//
// With --reset-operator-token it replaces the operator token instead, and
// exits (ADR-0007 §3).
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
	"sync"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/dashboard"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/hub/internal/transport/webhook"
)

// version is set at release time with -ldflags "-X main.version=...".
var version = "dev"

const (
	// shutdownTimeout is how long in-flight requests, and the calls the
	// dispatcher has in flight, get to finish on shutdown: the default
	// action timeout (ADR-0013 §7).
	shutdownTimeout = 10 * time.Second
	// checkEvery is how often the monitor checks health and presence.
	checkEvery = 5 * time.Second
)

// config is what the flags set.
type config struct {
	listen, dbPath, name string
	// allowHTTPApps lets the hub call http:// apps, and post to an
	// http:// audit webhook, on any host.
	allowHTTPApps bool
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
	// Loopback by default: the hub doesn't terminate TLS, and a token sent
	// over plain HTTP on a network can be read on the way (ADR-0007 §10).
	listen := flags.String("listen", "127.0.0.1:7400", "the address the hub serves its API on")
	dbPath := flags.String("db", "koopla-hub.db", "the SQLite database file; created when missing")
	name := flags.String("name", defaultName(), "the hub's name, as the dashboard shows it")
	resetOperator := flags.Bool("reset-operator-token", false,
		"revoke the operator token and every dashboard session, print a new operator token and exit; works while the hub runs")
	allowHTTPApps := flags.Bool("allow-http-apps", false,
		"call apps and the audit webhook at http:// URLs on any host, such as on a Docker network or a LAN; without it, http:// works only for loopback hosts")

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
	if err := serve(ctx, log, stderr, config{listen: *listen, dbPath: *dbPath, name: *name, allowHTTPApps: *allowHTTPApps}); err != nil {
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

// now is the hub's clock: UTC, truncated to milliseconds.
func now() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }

// outbound returns what the hub reaches out with, all through one egress
// client, so --allow-http-apps covers each the same way (ADR-0019 §8): its
// callers by transport kind, JSON-RPC over HTTPS for "http" apps (ADR-0009
// §4), and the audit webhook's sender. Both sign with the hub's call key.
func outbound(allowHTTPApps bool, key domain.CallKey) (map[domain.TransportKind]core.Caller, core.AuditSender) {
	out := egress.New(egress.Options{AllowHTTP: allowHTTPApps})
	callers := map[domain.TransportKind]core.Caller{
		domain.TransportHTTP: jsonrpc.New(jsonrpc.Options{Version: version, Egress: out, Key: key.Secret, Now: now}),
	}
	return callers, webhook.New(webhook.Options{Version: version, Egress: out, Key: key.Secret, Now: now})
}

func serve(ctx context.Context, log *slog.Logger, stderr io.Writer, cfg config) (err error) {
	store, err := sqlite.Open(ctx, cfg.dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	feed := core.NewFeed()
	// The setup steps release no deliveries, so this Access needs no hooks.
	setup := core.NewAccess(store, feed, now, rand.Reader, core.Hooks{})
	secret, created, err := setup.EnsureOperator(ctx)
	if err != nil {
		return err
	}
	if created {
		if err := printOperatorToken(stderr, "Operator token (shown once, keep it somewhere safe):", secret, cfg.dbPath); err != nil {
			return err
		}
	}
	callKey, err := setup.EnsureCallKey(ctx)
	if err != nil {
		return err
	}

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

	// Activity sends the rows of the events that Events and the dispatcher
	// change. It reads the store, so it stops before the store closes.
	activity := core.NewActivity(store, feed, log)
	activityCtx, stopActivity := context.WithCancel(ctx)
	var sendingActivity sync.WaitGroup
	sendingActivity.Go(func() { activity.Run(activityCtx, core.ActivityInterval) })
	defer func() {
		stopActivity()
		sendingActivity.Wait()
	}()

	callers, auditSender := outbound(cfg.allowHTTPApps, callKey)
	calls := core.NewCalls(store, callers, now, rand.Reader, log)
	dispatcher := core.NewDispatcher(store, calls, now, rand.Reader, log, core.DefaultWorkers, activity.Changed)
	dispatchCtx, stopDispatcher := context.WithCancel(ctx)
	var dispatching sync.WaitGroup
	dispatching.Go(func() { dispatcher.Run(dispatchCtx, shutdownTimeout) })
	// Calls in flight get shutdownTimeout to finish, then end as
	// interrupted, and their deliveries are recorded before the store
	// closes (ADR-0013 §7).
	defer func() {
		stopDispatcher()
		dispatching.Wait()
	}()

	// The audit stream sends new entries to the webhook. A send in flight
	// is cancelled on shutdown and sent again on the next start; the
	// stream reads the store, so it stops before the store closes.
	auditStream := core.NewAuditStream(store, feed, auditSender, now, rand.Reader, log)
	streamCtx, stopStream := context.WithCancel(ctx)
	var streaming sync.WaitGroup
	streaming.Go(func() { auditStream.Run(streamCtx) })
	defer func() {
		stopStream()
		streaming.Wait()
	}()

	// Publishing, pairing and changing rules can pause or release
	// deliveries (ADR-0022): the dispatcher wakes for released ones, and
	// the activity sends the rows of every moved event.
	hooks := core.Hooks{Wake: dispatcher.Notify, Changed: activity.Changed}
	mux := http.NewServeMux()
	mux.Handle("/api/", httpapi.New(httpapi.Config{
		Registry:  core.NewRegistry(store, feed, now, rand.Reader, hooks),
		Access:    core.NewAccess(store, feed, now, rand.Reader, hooks),
		Contracts: core.NewContracts(store),
		Events:    core.NewEvents(store, now, rand.Reader, dispatcher.Notify, activity.Changed),
		Rules:     core.NewRules(store, feed, now, rand.Reader, hooks),
		Drafts:    core.NewDrafts(store, feed, now),
		Traffic:   core.NewTraffic(store, now),
		EventLog:  core.NewEventLog(store, now),
		Audit:     core.NewAudit(store, feed, now, rand.Reader),
		Replays:   core.NewReplays(store, now, rand.Reader, feed, dispatcher.Notify, activity.Changed),
		Feed:      feed,
		Monitor:   monitor,
		Name:      cfg.name,
		Version:   version,
		Log:       log,
		Now:       now,
	}))
	mux.Handle("/", dashboard.New(dashboard.Files()))

	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", cfg.listen)
	if err != nil {
		return err
	}
	// No WriteTimeout: it would cut the stream (ADR-0008 §3).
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

// reset replaces the operator token and revokes every session. A running hub
// on the same database rejects the old token on its next request, since
// every request checks the store.
func reset(ctx context.Context, stderr io.Writer, dbPath string) (err error) {
	store, err := sqlite.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	secret, err := core.NewAccess(store, core.NewFeed(), now, rand.Reader, core.Hooks{}).ResetOperator(ctx)
	if err != nil {
		return err
	}
	return printOperatorToken(stderr,
		"New operator token (the old one and every dashboard session no longer work):", secret, dbPath)
}

// printOperatorToken shows the operator token once, with fmt rather than the
// logger, so it never reaches structured logs (ADR-0007 §3).
func printOperatorToken(w io.Writer, heading, secret, dbPath string) error {
	_, err := fmt.Fprintf(w, `%s

  %s

Use it to sign in to the dashboard and with the koopla CLI.
Lost it? Run: koopla-hub --db %s --reset-operator-token

`, heading, secret, dbPath)
	return err
}
