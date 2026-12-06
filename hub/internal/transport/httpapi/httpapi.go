// Package httpapi is the hub's own HTTP API under /api/v1: publish a
// manifest, send a heartbeat, read apps and their manifest versions
// (ADR-0005 §7), read the hub's name and health, and follow changes on a
// Server-Sent Events stream (ADR-0007 §3, §4).
//
// Bodies are JSON with camelCase members, described by hub-api.schema.json
// in spec/. Errors are RFC 9457 problem details with a stable "code".
package httpapi

import (
	"cmp"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// maxBody is the largest request body the API reads.
const maxBody = 1 << 20

// defaultKeepAlive is how often an idle stream sends a comment.
const defaultKeepAlive = 15 * time.Second

// Config is what the API serves.
type Config struct {
	Registry *core.Registry
	// Feed tells open streams what changed.
	Feed *core.Feed
	// Monitor holds the hub's health.
	Monitor *core.Monitor
	// Name and Version are the hub's, as GET /api/v1/hub reports them.
	Name, Version string
	// KeepAlive is how often an idle stream sends a comment. Zero means 15
	// seconds.
	KeepAlive time.Duration
	Log       *slog.Logger
}

type api struct {
	registry      *core.Registry
	feed          *core.Feed
	monitor       *core.Monitor
	name, version string
	keepAlive     time.Duration
	log           *slog.Logger
}

// New returns the API's handler. Mount it at "/api/": it answers every path
// under /api/, and unknown ones with a not_found problem.
func New(cfg Config) http.Handler {
	a := &api{
		registry:  cfg.Registry,
		feed:      cfg.Feed,
		monitor:   cfg.Monitor,
		name:      cfg.Name,
		version:   cfg.Version,
		keepAlive: cmp.Or(cfg.KeepAlive, defaultKeepAlive),
		log:       cfg.Log,
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/hub", a.hub)
	mux.HandleFunc("GET /api/v1/stream", a.stream)
	mux.HandleFunc("POST /api/v1/manifests", a.publish)
	mux.HandleFunc("POST /api/v1/apps/{app}/heartbeat", a.heartbeat)
	mux.HandleFunc("GET /api/v1/apps", a.apps)
	mux.HandleFunc("GET /api/v1/apps/{app}", a.app)
	mux.HandleFunc("GET /api/v1/apps/{app}/manifests", a.manifests)
	mux.HandleFunc("GET /api/v1/apps/{app}/manifests/{version}", a.manifest)
	mux.HandleFunc("/api/", a.notFound)
	return mux
}

func (a *api) publish(w http.ResponseWriter, r *http.Request) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	published, err := a.registry.Publish(r.Context(), body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	status := http.StatusOK
	if published.Created {
		status = http.StatusCreated
		w.Header().Set("Location", manifestPath(published.Record.App, published.Record.Version.String()))
	}
	writeJSON(w, status, summary(published.Record))
}

func (a *api) heartbeat(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.readBody(w, r); !ok {
		return
	}
	if err := a.registry.Heartbeat(r.Context(), domain.AppID(r.PathValue("app"))); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) apps(w http.ResponseWriter, r *http.Request) {
	apps, err := a.registry.Apps(r.Context())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := appList{Apps: make([]appBody, 0, len(apps))}
	for _, s := range apps {
		out.Apps = append(out.Apps, app(s))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) app(w http.ResponseWriter, r *http.Request) {
	s, err := a.registry.App(r.Context(), domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, app(s))
}

func (a *api) manifests(w http.ResponseWriter, r *http.Request) {
	records, err := a.registry.Manifests(r.Context(), domain.AppID(r.PathValue("app")))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := manifestList{Manifests: make([]manifestSummary, 0, len(records))}
	for _, m := range records {
		out.Manifests = append(out.Manifests, summary(m))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) manifest(w http.ResponseWriter, r *http.Request) {
	m, err := a.registry.Manifest(r.Context(), domain.AppID(r.PathValue("app")), r.PathValue("version"))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, manifestDetail{manifestSummary: summary(m), Manifest: m.Document})
}

func (a *api) hub(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, a.hubBody())
}

func (a *api) hubBody() hubBody {
	return hub(a.name, a.version, a.monitor.Health())
}

func (a *api) notFound(w http.ResponseWriter, r *http.Request) {
	writeProblem(w, problemNotFound(r.Method, r.URL.Path))
}

// readBody checks a write's Content-Type and reads its body, up to maxBody.
// It answers the request itself and returns false when it can't be read.
func (a *api) readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeProblem(w, problemUnsupportedMediaType())
		return nil, false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		writeProblem(w, problemTooLarge())
		return nil, false
	case err != nil:
		a.fail(w, r, err)
		return nil, false
	}
	return body, true
}

// fail answers with the problem for err. An error the API does not know is
// logged and answered with a bare internal problem.
func (a *api) fail(w http.ResponseWriter, r *http.Request, err error) {
	p, known := problemFor(err)
	if !known {
		a.log.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	}
	writeProblem(w, p)
}

func manifestPath(id domain.AppID, version string) string {
	return "/api/v1/apps/" + url.PathEscape(string(id)) + "/manifests/" + url.PathEscape(version)
}
