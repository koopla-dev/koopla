package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// stream serves GET /api/v1/stream: Server-Sent Events that say what changed
// (ADR-0008 §3). It sends a hub message first, then a hub message whenever
// the health changes, an invalidate message for other changes, activity
// messages with the rows of changed events (ADR-0015 §7), and a keep-alive
// comment when idle. It keeps no backlog: a client refetches what
// it shows on every hub message.
//
// Only the operator may follow it: reading the hub's health checks that,
// before any header is sent. It authenticates the request's credential again
// every few seconds and ends once that fails, so a revoked session or a
// reset of the operator token closes it (ADR-0007 §7).
//
// It returns when the client goes away or the feed closes.
func (a *api) stream(w http.ResponseWriter, r *http.Request, who domain.Principal) {
	// Subscribe before the first message, so no change falls between them.
	sub := a.feed.Subscribe(r.Context())
	first, err := a.hubBody(r.Context(), who)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	rc := http.NewResponseController(w)

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no") // nginx would buffer the stream
	w.WriteHeader(http.StatusOK)

	if !a.send(w, rc, hubMessage{Type: "hub", Hub: first}) {
		return
	}
	keepAlive := time.NewTicker(a.keepAlive)
	defer keepAlive.Stop()
	reauth := time.NewTicker(a.reauth)
	defer reauth.Stop()
	secret, _ := credential(r)
	for {
		select {
		case <-sub.Done():
			return
		case <-reauth.C:
			now, err := a.access.Authenticate(r.Context(), secret)
			if err != nil {
				return
			}
			// A role changed while the stream is open: tell the client at
			// once, so it shows what the new role may do (ADR-0037 §11).
			if now.Role != who.Role || now.Member != who.Member {
				who = now
				if !a.sendChanges(r.Context(), w, rc, who, []core.Topic{core.TopicHub}) {
					return
				}
			}
		case <-keepAlive.C:
			if !write(w, rc, ": keep-alive\n\n") {
				return
			}
		case <-sub.Ready():
			if !a.sendChanges(r.Context(), w, rc, who, sub.Take()) {
				return
			}
			if rows, gap := sub.TakeActivity(); !a.sendActivity(w, rc, rows, gap) {
				return
			}
		}
	}
}

// sendChanges sends the messages for topics: a hub message if the hub
// changed, and one invalidate message for the collections. It reports
// whether the client is still there.
func (a *api) sendChanges(ctx context.Context, w http.ResponseWriter, rc *http.ResponseController, who domain.Principal, topics []core.Topic) bool {
	var collections []string
	for _, t := range topics {
		if t == core.TopicHub {
			body, err := a.hubBody(ctx, who)
			if err != nil || !a.send(w, rc, hubMessage{Type: "hub", Hub: body}) {
				return false
			}
			continue
		}
		collections = append(collections, string(t))
	}
	if len(collections) == 0 {
		return true
	}
	return a.send(w, rc, invalidateMessage{Type: "invalidate", Topics: collections})
}

// maxActivityRows is the most rows one activity message carries.
const maxActivityRows = 200

// sendActivity sends rows in activity messages of at most maxActivityRows,
// the first one with gap when rows were dropped. It sends nothing when
// there is neither. It reports whether the client is still there.
func (a *api) sendActivity(w http.ResponseWriter, rc *http.ResponseController, rows []domain.EventSummary, gap bool) bool {
	for gap || len(rows) > 0 {
		n := min(len(rows), maxActivityRows)
		msg := activityMessage{Type: "activity", Gap: gap, Events: make([]eventSummaryBody, 0, n)}
		for _, e := range rows[:n] {
			msg.Events = append(msg.Events, eventSummary(e))
		}
		rows, gap = rows[n:], false
		if !a.send(w, rc, msg) {
			return false
		}
	}
	return true
}

// send writes msg as one data: line. It reports whether the client is still
// there.
func (a *api) send(w http.ResponseWriter, rc *http.ResponseController, msg any) bool {
	data, err := json.Marshal(msg)
	if err != nil {
		// Every message type here encodes; reaching this is a bug.
		a.log.Error("stream message does not encode", "error", err)
		return false
	}
	return write(w, rc, fmt.Sprintf("data: %s\n\n", data))
}

func write(w http.ResponseWriter, rc *http.ResponseController, s string) bool {
	if _, err := w.Write([]byte(s)); err != nil {
		return false
	}
	return rc.Flush() == nil
}
