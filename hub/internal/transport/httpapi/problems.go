package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// problem is an RFC 9457 problem details object with the API's extension
// members: code always, and app, version and problems for some codes.
type problem struct {
	Type     string        `json:"type"`
	Title    string        `json:"title"`
	Status   int           `json:"status"`
	Detail   string        `json:"detail"`
	Code     string        `json:"code"`
	App      string        `json:"app,omitempty"`
	Version  string        `json:"version,omitempty"`
	Problems []problemItem `json:"problems,omitempty"`
}

// problemItem is one of the checker's problems, as the fixtures write them.
type problemItem struct {
	Code    string `json:"code"`
	At      string `json:"at"`
	Message string `json:"message"`
}

func newProblem(status int, code, title, detail string) problem {
	return problem{
		Type:   "https://koopla.dev/docs/errors/" + strings.ReplaceAll(code, "_", "-"),
		Title:  title,
		Status: status,
		Detail: detail,
		Code:   code,
	}
}

func writeProblem(w http.ResponseWriter, p problem) {
	writeBody(w, p.Status, "application/problem+json", p)
}

// problemFor maps an error from core to its problem (ADR-0005 §6). known is
// false for errors the API has no problem for; they become internal.
func problemFor(err error) (p problem, known bool) {
	var (
		invalid  *domain.InvalidManifestError
		conflict *domain.VersionConflictError
		notFound *domain.NotFoundError
	)
	switch {
	case errors.As(err, &invalid):
		return problemManifestInvalid(invalid), true
	case errors.Is(err, domain.ErrNotJSON):
		return newProblem(http.StatusBadRequest, "not_json",
			"The request body is not JSON",
			"Send the manifest as one JSON document."), true
	case errors.As(err, &conflict):
		p := newProblem(http.StatusConflict, "version_conflict",
			"This version is already published",
			fmt.Sprintf("%s %s is already published with a different manifest. A version never changes: publish the change under a new version.", conflict.App, conflict.Version))
		p.App, p.Version = string(conflict.App), conflict.Version
		return p, true
	case errors.As(err, &notFound) && notFound.Version == "":
		p := newProblem(http.StatusNotFound, "app_not_found",
			"App not found",
			fmt.Sprintf("No app with the id %q has published a manifest to this hub.", notFound.App))
		p.App = string(notFound.App)
		return p, true
	case errors.As(err, &notFound):
		p := newProblem(http.StatusNotFound, "manifest_not_found",
			"Manifest not found",
			fmt.Sprintf("%s has not published version %q to this hub.", notFound.App, notFound.Version))
		p.App, p.Version = string(notFound.App), notFound.Version
		return p, true
	default:
		return newProblem(http.StatusInternalServerError, "internal",
			"Something went wrong",
			"The hub could not complete the request. Its log has the details."), false
	}
}

func problemManifestInvalid(e *domain.InvalidManifestError) problem {
	rules := "rules"
	if len(e.Problems) == 1 {
		rules = "rule"
	}
	p := newProblem(http.StatusUnprocessableEntity, "manifest_invalid",
		"The manifest is invalid",
		fmt.Sprintf("The manifest breaks %d %s of the Koopla spec.", len(e.Problems), rules))
	for _, item := range e.Problems {
		p.Problems = append(p.Problems, problemItem{Code: string(item.Code), At: item.At, Message: item.Message})
	}
	return p
}

func problemUnsupportedMediaType() problem {
	return newProblem(http.StatusUnsupportedMediaType, "unsupported_media_type",
		"Unsupported media type",
		"Send the request body with Content-Type: application/json.")
}

func problemTooLarge() problem {
	return newProblem(http.StatusRequestEntityTooLarge, "too_large",
		"The request body is too large",
		"Send at most 1 MiB.")
}

func problemNotFound(method, path string) problem {
	return newProblem(http.StatusNotFound, "not_found",
		"Not found",
		fmt.Sprintf("No API endpoint answers %s %s.", method, path))
}
