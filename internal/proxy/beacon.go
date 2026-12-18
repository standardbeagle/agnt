package proxy

import (
	"fmt"
	"io"
	"net/http"
	"time"
)

// beaconPath receives telemetry a page sends while it is going away
// (core.js sendBeacon, navigator.sendBeacon or a keepalive fetch). A click
// that follows a link or a form post unloads the document before the
// interaction socket's next batch, and the next document's socket has not
// connected yet: without it the step that loaded the next page was never
// recorded. Like /__devtool_metrics it is reserved and shadows a backend
// route of the same path.
const beaconPath = "/__devtool_beacon"

// TelemetryRoute identifies the proxy's telemetry endpoint.
func TelemetryRoute(path string) bool { return path == beaconPath }

// maxBeaconBytes bounds one beacon's body. Chrome caps the beacons a page has
// in flight at 64 KB; the page sends at most 40 events per beacon.
const maxBeaconBytes = 256 << 10

// beaconReadTimeout bounds reading a beacon's body: the listener has no
// whole-request deadline (the proxy streams), and a beacon is small.
const beaconReadTimeout = 10 * time.Second

// handleBeacon accepts one interactions message in the control socket's
// envelope and records it as the socket would (handleInteractions). The
// caller is classified per request with httpCallerTrusted: telemetry from an
// untrusted caller is recorded marked untrusted, never dropped silently and
// never trusted. Every other message type is refused: a beacon carries no
// reply, so nothing that needs one (exec results, agent input) may come this
// way.
func (ps *ProxyServer) handleBeacon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	// A page on another site can make the browser post here, and cannot
	// remove this label: its events are no one's steps.
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.Error(w, "cross-site beacon refused", http.StatusForbidden)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(beaconReadTimeout))
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBeaconBytes))
	if err != nil {
		http.Error(w, "beacon body unreadable or over the limit", http.StatusRequestEntityTooLarge)
		return
	}
	msg, err := decodeWSMessage(body)
	if err != nil {
		http.Error(w, "beacon is not a telemetry message", http.StatusBadRequest)
		return
	}
	if msg.Type != "interactions" {
		http.Error(w, "beacons carry interactions only", http.StatusBadRequest)
		return
	}
	c := &wsConnState{
		ps:        ps,
		connID:    "beacon",
		trusted:   ps.httpCallerTrusted(r),
		id:        fmt.Sprintf("metric-%d", ps.requestSeq.Add(1)),
		timestamp: time.Now(),
	}
	c.handleInteractions(&msg)
	w.WriteHeader(http.StatusNoContent)
}
