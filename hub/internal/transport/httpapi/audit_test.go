package httpapi_test

import (
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// newAuditEnv is a hub whose log holds one entry of each kind it writes:
// the operator token, two contracts, a rule apply, a pairing code, a
// pairing (a contract and app.paired), a revoked token, and the webhook
// turned on, then off.
func newAuditEnv(t *testing.T) *env {
	t.Helper()
	e := newRulesEnv(t)
	e.applyRules(t, quickstart)
	code, _ := e.createCode(t)
	e.clock.Advance(time.Minute)
	paired := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json")))
	e.clock.Advance(time.Minute)
	if rec := e.do(del("/api/v1/tokens/" + paired.Token.ID).as(e.operator)); rec.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", rec.Code, rec.Body)
	}
	e.clock.Advance(time.Minute)
	for _, body := range []string{
		`{"url": "https://logs.acme.io/koopla/secret", "enabled": true}`,
		`{"enabled": false}`,
	} {
		if rec := e.do(putWebhook(body).as(e.operator)); rec.Code != http.StatusOK {
			t.Fatalf("webhook: %d %s", rec.Code, rec.Body)
		}
		e.clock.Advance(time.Minute)
	}
	return e
}

func putWebhook(body string) request {
	return request{method: http.MethodPut, path: "/api/v1/audit/webhook", contentType: "application/json", body: body}
}

// TestGoldenAudit pins the audit log's routes and problems (ADR-0019 §5,
// §6, §8).
func TestGoldenAudit(t *testing.T) {
	t.Parallel()
	e := newAuditEnv(t)
	tests := []struct {
		name string
		path string
		body string
	}{
		{name: "audit", path: "/api/v1/audit", body: "AuditPage"},
		{name: "audit-page", path: "/api/v1/audit?limit=2&before=6", body: "AuditPage"},
		{name: "audit-filtered", path: "/api/v1/audit?actor=operator,app&kind=token&app=minimal", body: "AuditPage"},
		{name: "audit-search", path: "/api/v1/audit?q=MAIN@4F2A", body: "AuditPage"},
		{name: "audit-query-invalid", path: "/api/v1/audit?actor=robot&kind=Rule&limit=0&before=0"},
		{name: "audit-stats", path: "/api/v1/audit/stats?since=2026-12-06T15:22:00%2B01:00", body: "AuditStats"},
		{name: "audit-stats-invalid", path: "/api/v1/audit/stats"},
		{name: "audit-verify", path: "/api/v1/audit/verify", body: "AuditVerification"},
		{name: "audit-webhook", path: "/api/v1/audit/webhook", body: "AuditWebhook"},
		{name: "audit-export-invalid", path: "/api/v1/audit/export?limit=3"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			checkGolden(t, tt.name, tt.body, e.do(get(tt.path).as(e.operator)))
		})
	}
}

func TestGoldenAuditWebhook(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	checkGolden(t, "audit-webhook-never-set", "AuditWebhook", e.do(get("/api/v1/audit/webhook").as(e.operator)))
	checkGolden(t, "audit-webhook-enabled", "AuditWebhook",
		e.do(putWebhook(`{"url": "https://logs.acme.io/koopla", "enabled": true}`).as(e.operator)))
	checkGolden(t, "audit-webhook-invalid", "", e.do(putWebhook(`{"url": "ftp://logs.acme.io", "enabled": true}`).as(e.operator)))
	checkGolden(t, "audit-webhook-no-url", "", e.do(putWebhook(`{"enabled": true}`).as(e.operator)))
	checkGolden(t, "audit-webhook-not-json", "", e.do(putWebhook(`{`).as(e.operator)))

	// The stream failed to deliver entry 3.
	err := e.store.Update(t.Context(), func(tx core.Tx) error {
		_, err := tx.MarkAuditFailed(t.Context(), "https://logs.acme.io/koopla", 1, t0.Add(time.Minute),
			domain.WebhookError{Code: domain.WebhookHTTPStatus, HTTPStatus: 503})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "audit-webhook-failing", "AuditWebhook", e.do(get("/api/v1/audit/webhook").as(e.operator)))
}

// TestAuditVerifyNamesAChangedEntry is BORG-411's done-when: entries
// written through the API, one detail changed with SQL on the SQLite file,
// then verify names that entry as entry_changed.
func TestAuditVerifyNamesAChangedEntry(t *testing.T) {
	t.Parallel()
	e := newAuditEnv(t)
	db, err := sql.Open("sqlite", e.path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	_, err = db.ExecContext(t.Context(),
		`UPDATE audit_log SET detail = replace(detail, '"unchanged":0', '"unchanged":5') WHERE action = 'rule.applied'`)
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "audit-verify-changed", "AuditVerification", e.do(get("/api/v1/audit/verify").as(e.operator)))

	// A detail that is no longer JSON is listed as null, and still named.
	if _, err := db.ExecContext(t.Context(), `UPDATE audit_log SET detail = '{oops' WHERE seq = 2`); err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "audit-detail-unreadable", "AuditPage", e.do(get("/api/v1/audit?before=3&limit=1").as(e.operator)))
	rec := e.do(get("/api/v1/audit/verify").as(e.operator))
	if !strings.Contains(rec.Body.String(), `"problem":"entry_changed","seq":2,`) {
		t.Errorf("verify after a broken detail: %s", rec.Body)
	}
}

// TestAuditExport pins the CSV (ADR-0019 §7): its headers and rows, that
// each row's hash can be recomputed from its own cells, and that no cell
// starts a spreadsheet formula.
func TestAuditExport(t *testing.T) {
	t.Parallel()
	e := newAuditEnv(t)
	rec := e.do(get("/api/v1/audit/export").as(e.operator))
	wantHeaders := map[string]string{
		"Content-Type":        "text/csv; charset=utf-8; header=present",
		"Content-Disposition": `attachment; filename="audit-2026-12-06.csv"`,
		"Cache-Control":       "no-store",
	}
	for name, want := range wantHeaders {
		if got := rec.Header().Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	body := rec.Body.String()
	if rec.Code != http.StatusOK || strings.Contains(strings.ReplaceAll(body, "\r\n", ""), "\n") || strings.HasPrefix(body, "\xef\xbb\xbf") {
		t.Fatalf("export: %d, want 200 with CRLF line ends and no BOM:\n%q", rec.Code, body)
	}
	checkText(t, "audit-export.csv", body)

	rows, err := csv.NewReader(strings.NewReader(body)).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if diff := cmp.Diff([]string{"seq", "id", "at", "actor", "token", "app", "apps", "action", "kind", "detail", "prev", "hash", "member"}, rows[0]); diff != "" {
		t.Errorf("header (-want +got):\n%s", diff)
	}
	if len(rows) != 11 {
		t.Errorf("%d rows, want the header and 10 entries", len(rows))
	}
	for _, row := range rows[1:] {
		// The hashed lines are every cell but kind, in the order of
		// README §8, with prev second.
		input := strings.Join([]string{"koopla-audit/1", row[10], row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[9]}, "\n")
		sum := sha256.Sum256([]byte(input))
		if hex.EncodeToString(sum[:]) != row[11] {
			t.Errorf("entry %s: the hash of its cells isn't its hash cell", row[0])
		}
		for i, cell := range row {
			if cell != "" && strings.ContainsRune("=+-@\t\r", rune(cell[0])) {
				t.Errorf("entry %s, column %s starts with %q", row[0], rows[0][i], cell[0])
			}
		}
	}

	filtered := e.do(get("/api/v1/audit/export?kind=token&actor=operator").as(e.operator))
	rows, err = csv.NewReader(strings.NewReader(filtered.Body.String())).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	var actions []string
	for _, row := range rows[1:] {
		actions = append(actions, row[7])
	}
	if diff := cmp.Diff([]string{"token.code_created", "token.revoked"}, actions); diff != "" {
		t.Errorf("filtered export (-want +got):\n%s", diff)
	}

	empty := e.do(get("/api/v1/audit/export?app=nobody").as(e.operator))
	if empty.Code != http.StatusOK || empty.Body.String() != "seq,id,at,actor,token,app,apps,action,kind,detail,prev,hash,member\r\n" {
		t.Errorf("an export with no match: %d %q, want the header only", empty.Code, empty.Body)
	}
}

// checkText compares text with testdata/<name>.golden as it is.
func checkText(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name+".golden")
	if *update {
		if err := os.WriteFile(path, []byte(got), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path) //nolint:gosec // G304: a fixed name under testdata
	if err != nil {
		t.Fatalf("%v (run go test -update to create it)", err)
	}
	if diff := cmp.Diff(string(want), got); diff != "" {
		t.Errorf("%s mismatch (-want +got):\n%s", path, diff)
	}
}

// TestAuditIsForTheOperator: an app's token reads and changes nothing of
// the audit log.
func TestAuditIsForTheOperator(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	code, _ := e.createCode(t)
	app := e.pair(t, code, string(fixture(t, "manifests/valid/minimal.json"))).Secret
	for _, r := range []request{
		get("/api/v1/audit"), get("/api/v1/audit/stats?since=2026-12-06T00:00:00Z"), get("/api/v1/audit/export"),
		get("/api/v1/audit/verify"), get("/api/v1/audit/webhook"), putWebhook(`{"enabled": false}`),
	} {
		if rec := e.do(r.as(app)); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s as an app: %d, want 403", r.method, r.path, rec.Code)
		}
		if rec := e.do(r); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without a token: %d, want 401", r.method, r.path, rec.Code)
		}
	}
}
