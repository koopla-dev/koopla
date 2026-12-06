package dashboard_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/dashboard"
)

const (
	indexHTML = `<!doctype html><html><head><script type="module" src="/assets/index-Ab12.js"></script></head></html>`
	themeJS   = `document.documentElement.dataset.theme = "dark";`
	appJS     = `console.log("app");`
)

var built = fstest.MapFS{
	"index.html":           {Data: []byte(indexHTML)},
	"theme.js":             {Data: []byte(themeJS)},
	"assets/index-Ab12.js": {Data: []byte(appJS)},
	".gitkeep":             {Data: nil},
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
	"connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

func etag(s string) string {
	sum := sha256.Sum256([]byte(s))
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

func serve(h http.Handler, method, path string, header http.Header) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(context.Background(), method, path, http.NoBody)
	for k, v := range header {
		req.Header[k] = v
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

type response struct {
	Status       int
	ContentType  string
	CacheControl string
	ETag         string
	Body         string
}

func got(rec *httptest.ResponseRecorder) response {
	return response{
		Status:       rec.Code,
		ContentType:  rec.Header().Get("Content-Type"),
		CacheControl: rec.Header().Get("Cache-Control"),
		ETag:         rec.Header().Get("ETag"),
		Body:         rec.Body.String(),
	}
}

func TestServes(t *testing.T) {
	t.Parallel()
	h := dashboard.New(built)

	page := response{Status: 200, ContentType: "text/html; charset=utf-8", CacheControl: "no-cache", ETag: etag(indexHTML), Body: indexHTML}
	tests := []struct {
		name, path string
		want       response
	}{
		{name: "the root", path: "/", want: page},
		{name: "index.html itself", path: "/index.html", want: page},
		{name: "a page", path: "/apps", want: page},
		{name: "a nested page", path: "/apps/shop", want: page},
		{name: "a page with a version", path: "/apps/invoicer/versions/1.2.0", want: page},
		{name: "an unknown page", path: "/nope", want: page},
		{name: "a dotfile", path: "/.gitkeep", want: page},
		{name: "the assets folder", path: "/assets", want: page},
		{
			name: "a root file",
			path: "/theme.js",
			want: response{Status: 200, ContentType: "text/javascript; charset=utf-8", CacheControl: "no-cache", ETag: etag(themeJS), Body: themeJS},
		},
		{
			name: "a hashed asset",
			path: "/assets/index-Ab12.js",
			want: response{Status: 200, ContentType: "text/javascript; charset=utf-8", CacheControl: "public, max-age=31536000, immutable", Body: appJS},
		},
		{
			name: "a missing asset",
			path: "/assets/index-Gone.js",
			want: response{Status: 404, ContentType: "text/plain; charset=utf-8", Body: "404 page not found\n"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			rec := serve(h, http.MethodGet, tt.path, nil)
			if diff := cmp.Diff(tt.want, got(rec)); diff != "" {
				t.Errorf("GET %s (-want +got):\n%s", tt.path, diff)
			}
			checkSecurityHeaders(t, rec)
		})
	}
}

func checkSecurityHeaders(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	want := map[string]string{
		"Content-Security-Policy": csp,
		"X-Content-Type-Options":  "nosniff",
		"Referrer-Policy":         "no-referrer",
	}
	for name, value := range want {
		if got := rec.Header().Get(name); got != value {
			t.Errorf("%s = %q, want %q", name, got, value)
		}
	}
}

func TestRevalidates(t *testing.T) {
	t.Parallel()
	h := dashboard.New(built)

	for _, path := range []string{"/", "/apps", "/theme.js"} {
		first := serve(h, http.MethodGet, path, nil)
		again := serve(h, http.MethodGet, path, http.Header{"If-None-Match": {first.Header().Get("ETag")}})
		if again.Code != http.StatusNotModified || again.Body.Len() != 0 {
			t.Errorf("GET %s with its ETag: %d with %d bytes, want 304 and no body", path, again.Code, again.Body.Len())
		}
	}
}

func TestHead(t *testing.T) {
	t.Parallel()
	rec := serve(dashboard.New(built), http.MethodHead, "/apps", nil)
	if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Errorf("HEAD /apps: %d with %d bytes, want 200 and no body", rec.Code, rec.Body.Len())
	}
}

func TestOnlyGetAndHead(t *testing.T) {
	t.Parallel()
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		rec := serve(dashboard.New(built), method, "/apps", nil)
		if rec.Code != http.StatusMethodNotAllowed || rec.Header().Get("Allow") != "GET, HEAD" {
			t.Errorf("%s /apps: %d, Allow %q; want 405 and GET, HEAD", method, rec.Code, rec.Header().Get("Allow"))
		}
		checkSecurityHeaders(t, rec)
	}
}

func TestNotBuilt(t *testing.T) {
	t.Parallel()
	h := dashboard.New(fstest.MapFS{".gitkeep": {Data: nil}})

	for _, path := range []string{"/", "/apps", "/assets/index-Ab12.js"} {
		rec := serve(h, http.MethodGet, path, nil)
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "dashboard not built: run make build") {
			t.Errorf("GET %s without a build: %d %q, want 503 and how to build it", path, rec.Code, rec.Body)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" {
			t.Errorf("GET %s without a build: Content-Type %q", path, ct)
		}
	}
}

func TestEmbeddedBuildIsServable(t *testing.T) {
	t.Parallel()
	// The embedded dist/ holds a build after make build, and only .gitkeep
	// otherwise. Either way the handler answers.
	rec := serve(dashboard.New(dashboard.Files()), http.MethodGet, "/", nil)
	if rec.Code != http.StatusOK && rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GET / on the embedded build: %d, want 200 or 503", rec.Code)
	}
}
