// Package dashboard serves the dashboard's build (ADR-0008 §2). It imports
// nothing from the hub: it serves files.
//
// make build copies dashboard/dist into dist/ here, and the hub embeds it
// (ADR-0001 §6). Without a build, dist/ holds only .gitkeep, and every page
// answers that the dashboard is not built.
package dashboard

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

//go:embed all:dist
var dist embed.FS

// Files is the embedded build, rooted at dist/.
func Files() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // unreachable: dist is embedded above
	}
	return sub
}

const (
	index = "index.html"
	// assets holds Vite's output, with a content hash in every name.
	assets = "assets/"

	cacheImmutable  = "public, max-age=31536000, immutable"
	cacheRevalidate = "no-cache"

	// contentSecurityPolicy allows only the hub's own origin. The build has
	// no inline scripts or styles, so it needs no 'unsafe-inline'.
	contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; " +
		"font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; " +
		"frame-ancestors 'none'"

	notBuilt = "dashboard not built: run make build"
)

// file is one file of the build, read once when the handler is made.
type file struct {
	name    string
	content []byte
	// etag is the SHA-256 of the content, for files outside assets/.
	etag string
}

type handler struct {
	files map[string]file // by path, without a leading slash
}

// New returns a handler for the build in files. It serves:
//
//   - a file that exists, with immutable caching under assets/ and an ETag
//     elsewhere
//   - a 404 for a missing file under assets/, never HTML
//   - index.html for any other path, so the client router renders the page
//     or its own not-found page
//
// It reads every file once, now. Files whose name starts with a dot are not
// served.
func New(files fs.FS) http.Handler {
	h := &handler{files: map[string]file{}}
	err := fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if strings.HasPrefix(d.Name(), ".") && name != "." {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		content, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		f := file{name: name, content: content}
		if !strings.HasPrefix(name, assets) {
			sum := sha256.Sum256(content)
			f.etag = `"` + hex.EncodeToString(sum[:]) + `"`
		}
		h.files[name] = f
		return nil
	})
	if err != nil {
		panic("dashboard: read the build: " + err.Error()) // an embedded or in-memory tree reads
	}
	return h
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	header.Set("Content-Security-Policy", contentSecurityPolicy)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Referrer-Policy", "no-referrer")

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		header.Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	page, built := h.files[index]
	if !built {
		http.Error(w, notBuilt, http.StatusServiceUnavailable)
		return
	}

	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	f, ok := h.files[name]
	switch {
	case ok:
	case strings.HasPrefix(name, assets):
		http.NotFound(w, r)
		return
	default:
		f = page
	}

	if f.etag == "" {
		header.Set("Cache-Control", cacheImmutable)
	} else {
		header.Set("Cache-Control", cacheRevalidate)
		header.Set("ETag", f.etag)
	}
	// Embedded files have no modification time; the ETag is the validator.
	http.ServeContent(w, r, f.name, time.Time{}, bytes.NewReader(f.content))
}
