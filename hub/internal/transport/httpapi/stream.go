package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/core"
	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// stream serves GET /api/v1/stream: Server-Sent Events that say what changed
// (ADR-0008 §3). It sends a hub message first, then a hub message whenever
// the health changes, an invalidate message for other changes, and a
// keep-alive comment when idle. It keeps no backlog: a client refetches what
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
	first, err := a.hubBody(who)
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
			if _, err := a.access.Authenticate(r.Context(), secret); err != nil {
				return
			}
		case <-keepAlive.C:
			if !write(w, rc, ": keep-alive\n\n") {
				return
			}
		case <-sub.Ready():
			if !a.sendChanges(w, rc, who, sub.Take()) {
				return
			}
		}
	}
}

// sendChanges sends the messages for topics: a hub message if the hub
// changed, and one invalidate message for the collections. It reports
// whether the client is still there.
func (a *api) sendChanges(w http.ResponseWriter, rc *http.ResponseController, who domain.Principal, topics []core.Topic) bool {
	var collections []string
	for _, t := range topics {
		if t == core.TopicHub {
			body, err := a.hubBody(who)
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
