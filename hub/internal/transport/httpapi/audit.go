package httpapi

import (
	"bufio"
	"encoding/csv"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// The routes and bodies of the audit log (ADR-0019 §5 to §8, §10):
// AuditPage, AuditStats, AuditVerification and AuditWebhook in
// hub-api.schema.json, and the CSV export.

// listAudit answers GET /api/v1/audit.
func (a *api) listAudit(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query(), "before", "limit")
	if err != nil {
		a.fail(w, r, err)
		return
	}
	q, err := domain.ParseAuditQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	page, err := a.audit.List(r.Context(), who, q)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := auditPageBody{Entries: make([]auditEntryBody, 0, len(page.Entries))}
	for _, e := range page.Entries {
		out.Entries = append(out.Entries, auditEntry(e))
	}
	if page.Next != 0 {
		out.Next = &page.Next
	}
	writeJSON(w, http.StatusOK, out)
}

// auditStats answers GET /api/v1/audit/stats.
func (a *api) auditStats(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	since, err := domain.ParseAuditStatsQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	s, err := a.audit.Stats(r.Context(), who, since)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, auditStatsBody{
		Since: timestamp(s.Since), Total: s.Total(),
		ByActor: auditCounts{
			Operator: s.ByActor[domain.AuditByOperator], Member: s.ByActor[domain.AuditByMember],
			App: s.ByActor[domain.AuditByApp], Hub: s.ByActor[domain.AuditByHub],
			Link: s.ByActor[domain.AuditByLink],
		},
	})
}

// verifyAudit answers GET /api/v1/audit/verify.
func (a *api) verifyAudit(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	v, err := a.audit.Verify(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	out := auditVerificationBody{Intact: v.Intact, Entries: v.Entries, Breaks: make([]auditBreakBody, 0, len(v.Breaks)), More: v.More}
	if v.Head != nil {
		out.Head = &auditHeadBody{Seq: v.Head.Seq, ID: string(v.Head.ID), At: timestamp(v.Head.At), Hash: v.Head.Hash}
	}
	for _, b := range v.Breaks {
		body := auditBreakBody{Problem: string(b.Problem), Seq: b.Seq, ID: string(b.ID), At: timestamp(b.At), Action: string(b.Action)}
		if b.Problem == domain.AuditEntriesMissing {
			body.Missing = &auditRange{From: b.MissingFrom, To: b.MissingTo}
		}
		out.Breaks = append(out.Breaks, body)
	}
	writeJSON(w, http.StatusOK, out)
}

// auditCSVHeader is the export's header row: one column per hashed field,
// kind (ADR-0019 §7), and last the email of the member behind a member entry
// (ADR-0038 §7), so an export names people and every row's hash can still be
// recomputed from its own cells.
var auditCSVHeader = []string{"seq", "id", "at", "actor", "token", "app", "apps", "action", "kind", "detail", "prev", "hash", "member"}

// exportAudit answers GET /api/v1/audit/export: every matching entry,
// oldest first, as RFC 4180 CSV, streamed. Each cell but kind holds exactly
// what the hash covers, so every row can be checked from its own cells. No
// cell can start a spreadsheet formula: each column begins with a digit, a
// lower-case letter, "{" or nothing, and escaping one would change what is
// hashed.
func (a *api) exportAudit(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	doc, err := queryDocument(r.URL.Query(), "before", "limit")
	if err != nil {
		a.fail(w, r, err)
		return
	}
	filter, err := domain.ParseAuditExportQuery(doc)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	var (
		buffered *bufio.Writer
		out      *csv.Writer
	)
	// The header is written with the first row, or at the end, so a
	// failure before either is still a problem.
	start := func() {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8; header=present")
		w.Header().Set("Content-Disposition", `attachment; filename="audit-`+a.now().UTC().Format("2006-01-02")+`.csv"`)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		buffered = bufio.NewWriter(w)
		out = csv.NewWriter(buffered)
		out.UseCRLF = true
		_ = out.Write(auditCSVHeader) // a write error shows in out.Error
	}
	err = a.audit.Export(r.Context(), who, filter, func(e domain.AuditEntry) error {
		if out == nil {
			start()
		}
		if err := out.Write(auditCSVRow(e)); err != nil {
			return err
		}
		return out.Error()
	})
	switch {
	case err != nil && out == nil:
		a.fail(w, r, err)
		return
	case err != nil:
		// The status is sent: cut the download short, and log why.
		a.log.ErrorContext(r.Context(), "audit export failed", "error", err)
		return
	case out == nil:
		start()
	}
	out.Flush()
	if err := errors.Join(out.Error(), buffered.Flush()); err != nil {
		a.log.ErrorContext(r.Context(), "audit export failed", "error", err)
	}
}

// auditCSVRow is an entry's cells, in auditCSVHeader's order.
func auditCSVRow(e domain.AuditEntry) []string {
	var member string
	if e.Member != nil {
		member = e.Member.Email
	}
	return []string{
		strconv.FormatInt(e.Seq, 10), string(e.ID), domain.FormatAuditTime(e.At), string(e.Actor), string(e.Token),
		string(e.App), joinApps(e.Apps), string(e.Action), e.Action.Kind(), string(e.Detail), e.Prev, e.Hash, member,
	}
}

func joinApps(apps []domain.AppID) string {
	out := make([]string, len(apps))
	for i, a := range apps {
		out[i] = string(a)
	}
	return strings.Join(out, " ")
}

// auditWebhook answers GET /api/v1/audit/webhook.
func (a *api) auditWebhook(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	s, err := a.audit.Webhook(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, auditWebhookBody(s))
}

// setAuditWebhook answers PUT /api/v1/audit/webhook.
func (a *api) setAuditWebhook(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	body, ok := a.readBody(w, r)
	if !ok {
		return
	}
	req, err := domain.ParseAuditWebhookRequest(body)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	s, err := a.audit.SetWebhook(r.Context(), who, req)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, auditWebhookBody(s))
}

type auditEntryBody struct {
	Seq    int64           `json:"seq"`
	ID     string          `json:"id"`
	At     string          `json:"at"`
	Actor  string          `json:"actor"`
	Token  *string         `json:"token"`
	App    *string         `json:"app"`
	Apps   []string        `json:"apps"`
	Action string          `json:"action"`
	Kind   string          `json:"kind"`
	Detail json.RawMessage `json:"detail"`
	Prev   string          `json:"prev"`
	Hash   string          `json:"hash"`
	// Member names the person behind a member entry, as the store reads
	// them: it is not hashed.
	Member *auditMemberBody `json:"member"`
}

type auditMemberBody struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

// auditEntry is AuditEntry. Its detail is the stored object as it is, or
// null when the stored text is no longer a JSON object, which verify
// reports (ADR-0019 §6).
func auditEntry(e domain.AuditEntry) auditEntryBody {
	out := auditEntryBody{
		Seq: e.Seq, ID: string(e.ID), At: domain.FormatAuditTime(e.At), Actor: string(e.Actor),
		Apps: make([]string, len(e.Apps)), Action: string(e.Action), Kind: e.Action.Kind(),
		Detail: json.RawMessage("null"), Prev: e.Prev, Hash: e.Hash,
	}
	if e.Token != "" {
		token := string(e.Token)
		out.Token = &token
	}
	if e.App != "" {
		app := string(e.App)
		out.App = &app
	}
	for i, a := range e.Apps {
		out.Apps[i] = string(a)
	}
	if detail := e.ReadableDetail(); detail != nil {
		out.Detail = detail
	}
	if e.Member != nil {
		out.Member = &auditMemberBody{ID: string(e.Member.ID), Name: e.Member.Name, Email: e.Member.Email}
	}
	return out
}

type auditPageBody struct {
	Entries []auditEntryBody `json:"entries"`
	// Next is null when nothing older matches.
	Next *int64 `json:"next"`
}

type auditStatsBody struct {
	Since   string      `json:"since"`
	Total   int         `json:"total"`
	ByActor auditCounts `json:"byActor"`
}

type auditCounts struct {
	Operator int `json:"operator"`
	Member   int `json:"member"`
	App      int `json:"app"`
	Hub      int `json:"hub"`
	Link     int `json:"link"`
}

type auditVerificationBody struct {
	Intact  bool             `json:"intact"`
	Entries int64            `json:"entries"`
	Head    *auditHeadBody   `json:"head"`
	Breaks  []auditBreakBody `json:"breaks"`
	More    int              `json:"more"`
}

type auditHeadBody struct {
	Seq  int64  `json:"seq"`
	ID   string `json:"id"`
	At   string `json:"at"`
	Hash string `json:"hash"`
}

type auditBreakBody struct {
	Problem string      `json:"problem"`
	Seq     int64       `json:"seq"`
	ID      string      `json:"id"`
	At      string      `json:"at"`
	Action  string      `json:"action"`
	Missing *auditRange `json:"missing,omitempty"`
}

type auditRange struct {
	From int64 `json:"from"`
	To   int64 `json:"to"`
}

type webhookBody struct {
	URL          *string           `json:"url"`
	Enabled      bool              `json:"enabled"`
	State        string            `json:"state"`
	SentSeq      int64             `json:"sentSeq"`
	Behind       int64             `json:"behind"`
	LastSentAt   *string           `json:"lastSentAt"`
	FailingSince *string           `json:"failingSince"`
	LastError    *webhookErrorBody `json:"lastError"`
}

type webhookErrorBody struct {
	Code       string `json:"code"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
}

// auditWebhookBody is AuditWebhook.
func auditWebhookBody(s core.WebhookStatus) webhookBody {
	w := s.Webhook
	out := webhookBody{
		Enabled: w.Enabled, State: string(w.State()), SentSeq: w.SentSeq, Behind: w.Behind(s.Head),
		LastSentAt: optionalTimestamp(w.LastSentAt), FailingSince: optionalTimestamp(w.FailingSince),
	}
	if w.URL != "" {
		out.URL = &w.URL
	}
	if w.LastError != nil {
		out.LastError = &webhookErrorBody{Code: string(w.LastError.Code)}
		if w.LastError.Code == domain.WebhookHTTPStatus {
			out.LastError.HTTPStatus = w.LastError.HTTPStatus
		}
	}
	return out
}
