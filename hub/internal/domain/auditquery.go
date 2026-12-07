package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/spec/validate"
)

// The audit log's reads (ADR-0019 §6, §7).

// DefaultAuditLimit is a list's page size when the query names none.
const DefaultAuditLimit = 50

// AuditCandidates is the most entries one list request reads, as for the
// Events feed (ADR-0015 §3): a page can be short and still have a next.
const AuditCandidates = 5000

// AuditFilter selects entries. Its parts combine with AND, and an empty
// part selects every entry.
type AuditFilter struct {
	// Actors selects entries made by one of them.
	Actors []AuditActor
	// Kinds selects entries whose action's kind is one of them.
	Kinds []string
	// App selects entries whose Apps include it: it acted, or the change
	// involved it.
	App AppID
	// Q selects entries whose action, one of whose apps, or whose detail
	// contains it in lower case, or whose id or token is exactly it.
	Q string
}

// IsZero reports whether the filter selects every entry.
func (f AuditFilter) IsZero() bool {
	return len(f.Actors) == 0 && len(f.Kinds) == 0 && f.App == "" && f.Q == ""
}

// Matches reports whether the filter selects e. It is the only audit
// filter: the list and the export both use it.
func (f AuditFilter) Matches(e AuditEntry) bool {
	if len(f.Actors) > 0 && !slices.Contains(f.Actors, e.Actor) {
		return false
	}
	if len(f.Kinds) > 0 && !slices.Contains(f.Kinds, e.Action.Kind()) {
		return false
	}
	if f.App != "" && !slices.Contains(e.Apps, f.App) {
		return false
	}
	if f.Q == "" {
		return true
	}
	if f.Q == string(e.ID) || (e.Token != "" && f.Q == string(e.Token)) {
		return true
	}
	q := strings.ToLower(f.Q)
	if strings.Contains(string(e.Action), q) || bytes.Contains(bytes.ToLower(e.Detail), []byte(q)) {
		return true
	}
	return slices.ContainsFunc(e.Apps, func(a AppID) bool { return strings.Contains(string(a), q) })
}

// AuditQuery is a page of the list: entries the filter selects with a Seq
// below Before, or from the newest when Before is 0.
type AuditQuery struct {
	Filter AuditFilter
	Before int64
	Limit  int
}

// AuditPage is a page of the list, newest first. Next is the Before of the
// next page, or 0 when nothing older matches.
type AuditPage struct {
	Entries []AuditEntry
	Next    int64
}

// ParseAuditQuery checks a list query, as a JSON object with one member per
// parameter, against AuditQuery in hub-api.schema.json. It returns an
// *InvalidQueryError for a query that breaks it.
func ParseAuditQuery(doc []byte) (AuditQuery, error) {
	if err := checkQuery("AuditQuery", doc); err != nil {
		return AuditQuery{}, err
	}
	var d struct {
		Actor  string `json:"actor"`
		Kind   string `json:"kind"`
		App    string `json:"app"`
		Q      string `json:"q"`
		Before int64  `json:"before"`
		Limit  *int   `json:"limit"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return AuditQuery{}, fmt.Errorf("decode the query: %w", err)
	}
	q := AuditQuery{
		Filter: AuditFilter{App: AppID(d.App), Q: d.Q, Kinds: splitList(d.Kind)},
		Before: d.Before,
		Limit:  DefaultAuditLimit,
	}
	for _, a := range splitList(d.Actor) {
		q.Filter.Actors = append(q.Filter.Actors, AuditActor(a))
	}
	if d.Limit != nil {
		q.Limit = *d.Limit
	}
	return q, nil
}

// ParseAuditExportQuery checks an export's query as ParseAuditQuery does.
// The export takes only the filter: a before or a limit is invalid.
func ParseAuditExportQuery(doc []byte) (AuditFilter, error) {
	var d map[string]json.RawMessage
	if err := json.Unmarshal(doc, &d); err != nil {
		return AuditFilter{}, fmt.Errorf("decode the query: %w", err)
	}
	for _, name := range []string{"before", "limit"} {
		if _, ok := d[name]; ok {
			return AuditFilter{}, &InvalidQueryError{Problems: []validate.Problem{{
				Code: validate.CodeSchema, At: "/" + name, Message: fmt.Sprintf("The export takes no %s.", name),
			}}}
		}
	}
	q, err := ParseAuditQuery(doc)
	return q.Filter, err
}

// splitList splits a comma-separated parameter, dropping repeats.
func splitList(s string) []string {
	if s == "" {
		return nil
	}
	var out []string
	for part := range strings.SplitSeq(s, ",") {
		if !slices.Contains(out, part) {
			out = append(out, part)
		}
	}
	return out
}

// ParseAuditStatsQuery checks a stats query against AuditStatsQuery in
// hub-api.schema.json and returns its since. It returns an
// *InvalidQueryError for a query that breaks it.
func ParseAuditStatsQuery(doc []byte) (time.Time, error) {
	if err := checkQuery("AuditStatsQuery", doc); err != nil {
		return time.Time{}, err
	}
	var d struct {
		Since string `json:"since"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return time.Time{}, fmt.Errorf("decode the query: %w", err)
	}
	since, err := time.Parse(time.RFC3339Nano, d.Since)
	if err != nil {
		return time.Time{}, &InvalidQueryError{Problems: []validate.Problem{{
			Code: validate.CodeSchema, At: "/since", Message: "since must be an RFC 3339 time.",
		}}}
	}
	return since, nil
}

// AuditStats counts the entries made since a time, by actor.
type AuditStats struct {
	Since   time.Time
	ByActor map[AuditActor]int
}

// Total is the number of entries counted.
func (s AuditStats) Total() int {
	n := 0
	for _, c := range s.ByActor {
		n += c
	}
	return n
}
