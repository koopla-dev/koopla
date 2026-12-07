package httpapi

import (
	"net/http"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The route that compares any two stored versions of an app (ADR-0023 §2):
// ContractComparison in hub-api.schema.json. It is the operator's: core
// checks that.

// compareApp answers GET /api/v1/apps/{app}/compare.
func (a *api) compareApp(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	q, err := domain.ParseContractComparisonQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	c, err := a.registry.Compare(r.Context(), who, domain.AppID(r.PathValue("app")), q.From, q.To)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, contractComparisonBody{
		App: string(c.App), From: c.From.String(), To: c.To.String(), Revision: c.Revision, Report: compatReport(c.Report),
	})
}

type contractComparisonBody struct {
	App      string           `json:"app"`
	From     string           `json:"from"`
	To       string           `json:"to"`
	Revision int              `json:"revision"`
	Report   compatReportBody `json:"report"`
}
