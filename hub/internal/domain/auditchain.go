package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The audit log's hash chain (ADR-0019 §3).

// auditFormat is the first line of every hashed entry. A later format gets
// its own line and starts from the head it inherits.
const auditFormat = "koopla-audit/1"

// ZeroHash is entry 1's Prev: the hash of no entry.
var ZeroHash = strings.Repeat("0", sha256.Size*2)

// AuditHead is the newest entry's Seq and Hash: what the next entry is
// sealed onto. The empty log's head is Seq 0 with ZeroHash.
type AuditHead struct {
	Seq  int64
	Hash string
}

// EmptyAuditHead is the head of a log with no entries.
var EmptyAuditHead = AuditHead{Hash: ZeroHash}

// AuditHash returns the lowercase hex SHA-256 of an entry's fields, one per
// line, in ADR-0019 §3's order, with Detail last and byte for byte. It
// never fails, so the verifier can hash whatever is stored.
func AuditHash(e AuditEntry) string {
	apps := make([]string, len(e.Apps))
	for i, a := range e.Apps {
		apps[i] = string(a)
	}
	var b strings.Builder
	for _, line := range []string{
		auditFormat,
		e.Prev,
		strconv.FormatInt(e.Seq, 10),
		string(e.ID),
		FormatAuditTime(e.At),
		string(e.Actor),
		string(e.Token),
		string(e.App),
		strings.Join(apps, " "),
		string(e.Action),
	} {
		b.WriteString(line)
		b.WriteByte('\n')
	}
	b.Write(e.Detail)
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

// InvalidAuditEntryError reports an entry SealAuditEntry refuses: a field
// that breaks its pattern, which could make two entries hash the same
// input. It is a bug in the code that built the entry.
type InvalidAuditEntryError struct {
	Field string
	Value string
}

func (e *InvalidAuditEntryError) Error() string {
	return fmt.Sprintf("audit entry: invalid %s %q", e.Field, e.Value)
}

var (
	auditIDPattern     = regexp.MustCompile(`^aud_[0-9A-HJKMNP-TV-Z]{26}$`)
	auditTokenPattern  = regexp.MustCompile(`^tok_[0-9a-f]{16}$`)
	auditAppPattern    = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	auditActionPattern = regexp.MustCompile(`^[a-z][a-z_]*\.[a-z][a-z_]*$`)
)

// SealAuditEntry sets e's Seq to head.Seq + 1, its Prev to head.Hash and
// its Hash. It fails with an *InvalidAuditEntryError when a field before
// Detail breaks its pattern, since none of them may hold a line feed, or
// when the actor, token and app don't agree.
func SealAuditEntry(head AuditHead, e AuditEntry) (AuditEntry, error) {
	if err := checkAuditEntry(e); err != nil {
		return AuditEntry{}, err
	}
	e.At = auditTime(e.At)
	e.Seq, e.Prev = head.Seq+1, head.Hash
	e.Hash = AuditHash(e)
	return e, nil
}

func checkAuditEntry(e AuditEntry) error {
	bad := func(field, value string) error { return &InvalidAuditEntryError{Field: field, Value: value} }
	switch {
	case !auditIDPattern.MatchString(string(e.ID)):
		return bad("id", string(e.ID))
	case !auditActionPattern.MatchString(string(e.Action)):
		return bad("action", string(e.Action))
	case e.At.IsZero():
		return bad("at", "")
	}
	switch e.Actor {
	case AuditByHub:
		if e.Token != "" {
			return bad("token", string(e.Token))
		}
	case AuditByOperator, AuditByApp:
		if !auditTokenPattern.MatchString(string(e.Token)) {
			return bad("token", string(e.Token))
		}
	default:
		return bad("actor", string(e.Actor))
	}
	if (e.Actor == AuditByApp) != (e.App != "") || (e.App != "" && !auditAppPattern.MatchString(string(e.App))) {
		return bad("app", string(e.App))
	}
	for i, a := range e.Apps {
		if !auditAppPattern.MatchString(string(a)) || (i > 0 && e.Apps[i-1] >= a) {
			return bad("apps", fmt.Sprint(e.Apps))
		}
	}
	return nil
}

// AuditProblem is how the chain is broken at an entry (ADR-0019 §5).
type AuditProblem string

// The problems.
const (
	// AuditEntriesMissing: entries before this one are gone.
	AuditEntriesMissing AuditProblem = "entries_missing"
	// AuditLinkBroken: Prev isn't the previous entry's Hash, so the previous
	// entry was rewritten, hash included.
	AuditLinkBroken AuditProblem = "link_broken"
	// AuditEntryChanged: the entry no longer hashes to its Hash.
	AuditEntryChanged AuditProblem = "entry_changed"
)

// MaxAuditBreaks is how many breaks a verification lists. More counts the
// rest.
const MaxAuditBreaks = 100

// AuditBreak is one place the chain is broken, named by the entry where it
// shows.
type AuditBreak struct {
	Problem AuditProblem
	Seq     int64
	ID      AuditID
	At      time.Time
	Action  AuditAction
	// MissingFrom and MissingTo are the missing seqs, for
	// AuditEntriesMissing.
	MissingFrom, MissingTo int64
}

// AuditVerification is the outcome of checking the whole chain.
type AuditVerification struct {
	Intact bool
	// Entries is how many entries were checked.
	Entries int64
	// Head is the newest entry; nil for an empty log.
	Head *AuditEntry
	// Breaks are the first MaxAuditBreaks breaks, oldest first, and More
	// counts the rest.
	Breaks []AuditBreak
	More   int
}

// ChainVerifier checks entries fed to it oldest first. It keeps only the
// previous entry's Seq and Hash, so its memory doesn't grow with the log.
// The zero value is ready to use.
//
// One change gives one break. A changed entry is reported where it is, and
// not again at the next entry, whose Prev may match either its stored Hash
// (a field was changed) or the hash of what is stored now (only its Hash
// was). An entry after a gap isn't reported again as link_broken.
type ChainVerifier struct {
	prev AuditHead
	// rehashed is the previous entry's hash as it is stored now, when that
	// differs from its Hash.
	rehashed string
	started  bool
	out      AuditVerification
}

// Add checks the next entry.
func (v *ChainVerifier) Add(e AuditEntry) {
	if !v.started {
		v.prev, v.started = EmptyAuditHead, true
	}
	v.out.Entries++
	gap := e.Seq != v.prev.Seq+1
	if gap {
		v.report(e, AuditEntriesMissing, v.prev.Seq+1, e.Seq-1)
	}
	hash := AuditHash(e)
	linked := e.Prev == v.prev.Hash || (v.rehashed != "" && e.Prev == v.rehashed)
	switch {
	case hash != e.Hash:
		v.report(e, AuditEntryChanged, 0, 0)
	case !gap && !linked:
		v.report(e, AuditLinkBroken, 0, 0)
	}
	v.prev, v.rehashed = AuditHead{Seq: e.Seq, Hash: e.Hash}, ""
	if hash != e.Hash {
		v.rehashed = hash
	}
	head := e
	v.out.Head = &head
}

func (v *ChainVerifier) report(e AuditEntry, p AuditProblem, from, to int64) {
	if len(v.out.Breaks) == MaxAuditBreaks {
		v.out.More++
		return
	}
	b := AuditBreak{Problem: p, Seq: e.Seq, ID: e.ID, At: e.At, Action: e.Action}
	if p == AuditEntriesMissing {
		b.MissingFrom, b.MissingTo = from, to
	}
	v.out.Breaks = append(v.out.Breaks, b)
}

// Result returns what the entries added so far show.
func (v *ChainVerifier) Result() AuditVerification {
	out := v.out
	out.Breaks = append([]AuditBreak{}, v.out.Breaks...)
	out.Intact = len(out.Breaks) == 0
	return out
}
