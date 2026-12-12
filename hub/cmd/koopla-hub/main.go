// Command koopla-hub runs the Koopla hub.
//
// It is the one package that wires the hub's adapters together (ADR-0001 §2,
// ADR-0005 §8, ADR-0008 §1): it opens the store, which runs its migrations,
// builds the registry, access, the feed, the health monitor, calls with
// their JSON-RPC and MCP callers (ADR-0009, ADR-0025), the rule engine with
// its dispatcher (ADR-0010), the Events feed with its activity (ADR-0015),
// the audit log with its webhook stream (ADR-0019), and the MCP watch with
// the stdio servers the MCP config declares (ADR-0025 §2, §4), MCP servers'
// OAuth consents with the refresher that keeps their grants fresh
// (ADR-0034), creates the
// operator token, the key that signs calls and the key that seals MCP
// servers' credentials on the first start (ADR-0030 §3), and
// serves the HTTP API under /api/ and the dashboard at / until SIGINT or
// SIGTERM.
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
	"sync/atomic"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/dashboard"
	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/store/sqlite"
	"github.com/koopla-dev/koopla/hub/internal/transport/egress"
	"github.com/koopla-dev/koopla/hub/internal/transport/httpapi"
	"github.com/koopla-dev/koopla/hub/internal/transport/jsonrpc"
	"github.com/koopla-dev/koopla/hub/internal/transport/mcp"
	"github.com/koopla-dev/koopla/hub/internal/transport/oauth"
	"github.com/koopla-dev/koopla/hub/internal/transport/webhook"
	"github.com/koopla-dev/koopla/hub/internal/transport/websocket"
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
	// mcpServers are the stdio MCP servers --mcp-config declares.
	mcpServers []domain.MCPServer
	// sealingKey seals the credentials the hub presents to MCP servers,
	// and sealingKeyFile is where it is kept.
	sealingKey     domain.SealingKey
	sealingKeyFile string
	// redirectURI is where authorization servers send browsers back to:
	// --public-url plus the callback path (ADR-0034 §3).
	redirectURI domain.RedirectURI
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

// nameEnv sets the hub's name when --name doesn't. The image sets it, so a
// hub in Docker isn't named after its container's ID (ADR-0029 §5).
const nameEnv = "KOOPLA_HUB_NAME"

// run parses args, with getenv for the defaults the environment sets, serves
// until ctx is done, and returns the process exit code.
func run(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("koopla-hub", flag.ContinueOnError)
	flags.SetOutput(stderr)
	showVersion := flags.Bool("version", false, "print the version and exit")
	// Loopback by default: the hub doesn't terminate TLS, and a token sent
	// over plain HTTP on a network can be read on the way (ADR-0007 §10).
	listen := flags.String("listen", "127.0.0.1:7400", "the address the hub serves its API on")
	dbPath := flags.String("db", "koopla-hub.db", "the SQLite database file; created when missing")
	name := flags.String("name", defaultName(getenv, os.Hostname),
		"the hub's name, as the dashboard and the CLI show it; without it, $"+nameEnv+", then the host name")
	resetOperator := flags.Bool("reset-operator-token", false,
		"revoke the operator token and every dashboard session, print a new operator token and exit; works while the hub runs")
	allowHTTPApps := flags.Bool("allow-http-apps", false,
		"call apps and the audit webhook at http:// URLs on any host, such as on a Docker network or a LAN; without it, http:// works only for loopback hosts")
	mcpConfig := flags.String("mcp-config", "",
		"a JSON file of the stdio MCP servers the hub runs as apps, in the mcpServers format MCP hosts share; read once, at start")
	sealingKeyFile := flags.String("sealing-key-file", "",
		"the key that seals the bearer tokens the hub presents to MCP servers, created on the first start; back it up apart from the database (default the --db path plus "+sealingKeySuffix+")")
	publicURL := flags.String("public-url", "",
		"the address browsers reach the hub at, such as https://hub.example.com behind a reverse proxy; MCP servers' sign-ins send the browser back there (default http://127.0.0.1 with the port of --listen)")

	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if flags.NArg() > 0 {
		if _, err := fmt.Fprintf(stderr, "koopla-hub: unexpected argument %q\n", flags.Arg(0)); err != nil {
			return 1
		}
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
	cfg := config{listen: *listen, dbPath: *dbPath, name: *name, allowHTTPApps: *allowHTTPApps, sealingKeyFile: *sealingKeyFile}
	redirect, err := redirectURI(*publicURL, cfg.listen)
	if err != nil {
		// A public URL the hub can't use is a bad flag value (ADR-0034 §3).
		log.Error("koopla-hub can't start with this --public-url", "error", err)
		return 2
	}
	cfg.redirectURI = redirect
	if cfg.sealingKeyFile == "" {
		cfg.sealingKeyFile = cfg.dbPath + sealingKeySuffix
	}
	key, err := loadSealingKey(cfg.sealingKeyFile, rand.Reader, log)
	var malformed *malformedKeyError
	switch {
	case errors.As(err, &malformed):
		log.Error("koopla-hub can't start with this sealing key file", "file", cfg.sealingKeyFile, "error", err)
		return 2
	case err != nil:
		log.Error("koopla-hub could not read or create its sealing key", "file", cfg.sealingKeyFile, "error", err)
		return 1
	}
	cfg.sealingKey = key
	if *mcpConfig != "" {
		servers, err := mcp.ReadConfig(*mcpConfig)
		if err != nil {
			// A config the hub can't run is a bad flag value, as an
			// unknown flag is (ADR-0025 §2).
			log.Error("koopla-hub can't start with this MCP config", "file", *mcpConfig, "error", err)
			return 2
		}
		cfg.mcpServers = servers
	}
	if err := serve(ctx, log, stderr, cfg); err != nil {
		log.Error("koopla-hub stopped", "error", err)
		return 1
	}
	return 0
}

// redirectURI is the redirect URI of publicURL, or of the default public
// URL for a hub listening on listen when publicURL is empty (ADR-0034 §3).
func redirectURI(publicURL, listen string) (domain.RedirectURI, error) {
	if publicURL == "" {
		def, err := domain.DefaultPublicURL(listen)
		if err != nil {
			return domain.RedirectURI{}, err
		}
		publicURL = def
	}
	return domain.ParsePublicURL(publicURL)
}

// defaultName is $KOOPLA_HUB_NAME when it isn't empty, then the machine's
// host name, or koopla-hub if neither is set.
func defaultName(getenv func(string) string, hostname func() (string, error)) string {
	if name := getenv(nameEnv); name != "" {
		return name
	}
	if host, err := hostname(); err == nil && host != "" {
		return host
	}
	return "koopla-hub"
}

// now is the hub's clock: UTC, truncated to milliseconds.
func now() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }

// outbound is what the hub reaches out with, all through one egress
// client, so --allow-http-apps covers each the same way (ADR-0019 §8,
// ADR-0025 §2): its callers by transport kind, JSON-RPC over HTTPS for
// "http" apps (ADR-0009 §4) and MCP for "mcp" apps, the MCP adapter that
// also lists MCP servers' tools, and the audit webhook's sender. serve adds
// the WebSocket caller for "websocket" apps, which dial in. The
// JSON-RPC caller and the webhook sign with the hub's call key. MCP
// servers' authorization servers are reached through it too (ADR-0034 §2).
type outbound struct {
	callers map[domain.TransportKind]core.Caller
	mcp     *mcp.Adapter
	audit   core.AuditSender
	oauth   *oauth.Servers
}

// newOutbound builds what the hub reaches out with. The MCP adapter runs
// cfg's stdio servers once its Run is called, and tells onChange each app
// whose tools may have changed.
func newOutbound(cfg config, key domain.CallKey, log *slog.Logger, onChange func(domain.AppID)) (outbound, error) {
	out := egress.New(egress.Options{AllowHTTP: cfg.allowHTTPApps})
	adapter, err := mcp.New(mcp.Options{Version: version, Egress: out, Servers: cfg.mcpServers, OnChange: onChange, Log: log})
	if err != nil {
		return outbound{}, err
	}
	return outbound{
		callers: map[domain.TransportKind]core.Caller{
			domain.TransportHTTP: jsonrpc.New(jsonrpc.Options{Version: version, Egress: out, Key: key.Secret, Now: now}),
			domain.TransportMCP:  adapter,
		},
		mcp:   adapter,
		audit: webhook.New(webhook.Options{Version: version, Egress: out, Key: key.Secret, Now: now}),
		oauth: oauth.New(oauth.Options{Version: version, Egress: out}),
	}, nil
}

func serve(ctx context.Context, log *slog.Logger, stderr io.Writer, cfg config) (err error) {
	store, err := sqlite.Open(ctx, cfg.dbPath)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()

	feed := core.NewFeed()
	// The setup steps release no deliveries, so this Access needs no hooks.
	setup := core.NewAccess(store, feed, now, rand.Reader, core.Hooks{}, cfg.sealingKey)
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
	// Credentials sealed with another key stay stored, unused, until the
	// right key file is back or they are replaced (ADR-0030 §3).
	unreadable, err := setup.UnreadableCredentials(ctx)
	if err != nil {
		return err
	}
	if len(unreadable) > 0 {
		log.Warn("these MCP apps' bearer tokens were sealed with another sealing key, so the hub sends them none; start with the key file they were sealed with, or set each again",
			"apps", unreadable, "file", cfg.sealingKeyFile)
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

	// The MCP watch needs MCP, which is built below. A change the adapter
	// reports before then is dropped: the watch's first round syncs every
	// app (ADR-0025 §4).
	var watch atomic.Pointer[core.MCPWatch]
	reach, err := newOutbound(cfg, callKey, log, func(app domain.AppID) {
		if w := watch.Load(); w != nil {
			w.Trigger(app)
		}
	})
	if err != nil {
		return err
	}
	// The stdio servers run until every caller has stopped: their context
	// isn't the signal's, so a call in flight on shutdown still has its
	// server. Then the HTTP sessions end.
	adapterCtx, stopAdapter := context.WithCancel(context.WithoutCancel(ctx))
	var adapting sync.WaitGroup
	adapting.Go(func() {
		if err := reach.mcp.Run(adapterCtx); err != nil {
			log.Error("the MCP adapter stopped", "error", err)
		}
	})
	defer func() {
		stopAdapter()
		adapting.Wait()
		err = errors.Join(err, reach.mcp.Close())
	}()

	// Websocket apps' sessions (ADR-0031 §6). No session survives a
	// restart, so the stored ones are forgotten before the hub serves. A
	// session that opens wakes the dispatcher, which is built below and
	// assigned before the hub serves. The sessions stay open while the
	// dispatcher drains, so calls in flight on them are answered; then they
	// close with 1001, and each app's close commits before the store closes
	// (ADR-0031 §3). http.Server.Shutdown doesn't track them.
	var dispatcher *core.Dispatcher
	sessions := core.NewSessions(store, feed, core.Hooks{Wake: func() { dispatcher.Notify() }}, now)
	if err := sessions.Reset(ctx); err != nil {
		return err
	}
	sockets := websocket.New(websocket.Options{Sessions: sessions, Now: now, Log: log})
	defer func() { err = errors.Join(err, sockets.Close()) }()
	reach.callers[domain.TransportWebSocket] = sockets

	// A server that refuses an OAuth access token with 401 triggers a
	// refresh of its grant (ADR-0034 §9). The refresher needs access, which
	// is built below; a 401 before then waits for its scheduled refresh.
	var refreshing atomic.Pointer[core.Refresher]
	unauthorized := func(token domain.TokenID) {
		if r := refreshing.Load(); r != nil {
			r.Trigger(token)
		}
	}
	calls := core.NewCalls(store, feed, reach.callers, now, rand.Reader, log, cfg.sealingKey, core.Hooks{Unauthorized: unauthorized})
	dispatcher = core.NewDispatcher(store, calls, now, rand.Reader, log, core.DefaultWorkers, activity.Changed)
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
	auditStream := core.NewAuditStream(store, feed, reach.audit, now, rand.Reader, log)
	streamCtx, stopStream := context.WithCancel(ctx)
	var streaming sync.WaitGroup
	streaming.Go(func() { auditStream.Run(streamCtx) })
	defer func() {
		stopStream()
		streaming.Wait()
	}()

	// Publishing, pairing and changing rules can pause or release
	// deliveries (ADR-0022): the dispatcher wakes for released ones, and
	// the activity sends the rows of every moved event. A revoked, replaced
	// or superseded OAuth grant is revoked at its authorization server after
	// the commit (ADR-0034 §10).
	hooks := core.Hooks{
		Wake: dispatcher.Notify, Changed: activity.Changed,
		Unauthorized: unauthorized, Revoke: core.NewRevoker(reach.oauth, log).Revoke,
	}
	access := core.NewAccess(store, feed, now, rand.Reader, hooks, cfg.sealingKey)
	// MCP pairs with access, so both pairing forms count failed attempts
	// together. Its watch syncs MCP apps beside the dispatcher; it reads the
	// store and lists through the adapter, so it stops before either.
	mcpApps := core.NewMCP(access, reach.mcp)
	mcpWatch := core.NewMCPWatch(mcpApps, log)
	watch.Store(mcpWatch)
	watchCtx, stopWatch := context.WithCancel(ctx)
	var watching sync.WaitGroup
	watching.Go(func() { mcpWatch.Run(watchCtx, core.MCPWatchInterval) })
	defer func() {
		stopWatch()
		watching.Wait()
	}()

	// The refresher keeps OAuth grants fresh beside the watch, which lists a
	// grant's tools again once a refresh after a 401 worked, so its held
	// calls go out (ADR-0034 §9). It reads the store, so it stops before
	// the store closes.
	refresher := core.NewRefresher(access, reach.oauth, log, mcpWatch.Trigger)
	refreshing.Store(refresher)
	refreshCtx, stopRefresher := context.WithCancel(ctx)
	var refreshingGrants sync.WaitGroup
	refreshingGrants.Go(func() { refresher.Run(refreshCtx) })
	defer func() {
		stopRefresher()
		refreshingGrants.Wait()
	}()

	mux := http.NewServeMux()
	mux.Handle("/api/", httpapi.New(httpapi.Config{
		Registry:  core.NewRegistry(store, feed, now, rand.Reader, hooks),
		Access:    access,
		Contracts: core.NewContracts(store),
		Events:    core.NewEvents(store, now, rand.Reader, dispatcher.Notify, activity.Changed),
		Rules:     core.NewRules(store, feed, now, rand.Reader, hooks),
		Drafts:    core.NewDrafts(store, feed, now),
		Traffic:   core.NewTraffic(store, now),
		EventLog:  core.NewEventLog(store, now),
		Audit:     core.NewAudit(store, feed, now, rand.Reader),
		Replays:   core.NewReplays(store, now, rand.Reader, feed, dispatcher.Notify, activity.Changed),
		MCP:       mcpApps,
		Consents:  core.NewConsents(mcpApps, reach.oauth, cfg.redirectURI, cfg.name),
		Sessions:  sessions,
		Sockets:   sockets,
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
	log.Info("koopla-hub listening", "version", version, "addr", ln.Addr().String(), "db", cfg.dbPath, "name", cfg.name,
		"redirectUri", cfg.redirectURI.String())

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

	// Resetting the operator token seals nothing, so it needs no sealing
	// key, and reads no key file (ADR-0030 §3).
	secret, err := core.NewAccess(store, core.NewFeed(), now, rand.Reader, core.Hooks{}, domain.SealingKey{}).ResetOperator(ctx)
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
