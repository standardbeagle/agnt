package proxy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func beaconInteractions(ps *ProxyServer) []*InteractionEvent {
	var out []*InteractionEvent
	for _, e := range ps.Logger().Query(LogFilter{}) {
		if e.Type == LogTypeInteraction && e.Interaction != nil {
			out = append(out, e.Interaction)
		}
	}
	return out
}

const beaconBody = `{"type":"interactions","url":"http://localhost:8123/login","session_id":"s1","frame_id":"f1",
"data":{"events":[{"event_type":"click","target":{"selector":"#wp-submit","tag":"input"},"page_time":1700000000123.5,"seq":4},
{"event_type":"submit","target":{"selector":"#loginform","tag":"form"},"submitter":"#wp-submit","page_time":1700000000124,"seq":5}]}}`

func TestBeacon_RecordsInteractionsWithTheirPageStamp(t *testing.T) {
	ps := newGateProxy(t)
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8123"+beaconPath, strings.NewReader(beaconBody))
	req.RemoteAddr = "127.0.0.1:40000"
	req.Header.Set("Origin", "http://localhost:8123")
	req.Header.Set("Content-Type", "text/plain;charset=UTF-8")
	rec := httptest.NewRecorder()
	ps.handleBeacon(rec, req)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	evs := beaconInteractions(ps)
	require.Len(t, evs, 2)
	assert.Equal(t, "click", evs[0].EventType)
	assert.Equal(t, 1700000000123.5, evs[0].PageTime)
	assert.Equal(t, int64(4), evs[0].Seq)
	assert.Equal(t, "submit", evs[1].EventType)
	assert.Equal(t, "#wp-submit", evs[1].Submitter)
	assert.False(t, evs[0].Untrusted, "the local browser is trusted")
}

func TestBeacon_RefusesWhatIsNotAnInteractionBatch(t *testing.T) {
	ps := newGateProxy(t)
	cases := []struct {
		name, method, body, site string
		want                     int
	}{
		{"get", http.MethodGet, "", "", http.StatusMethodNotAllowed},
		{"exec result", http.MethodPost, `{"type":"execution","data":{"exec_id":"x"}}`, "", http.StatusBadRequest},
		{"not json", http.MethodPost, "click", "", http.StatusBadRequest},
		{"cross-site", http.MethodPost, beaconBody, "cross-site", http.StatusForbidden},
		{"too large", http.MethodPost, `{"type":"interactions","x":"` + strings.Repeat("a", maxBeaconBytes) + `"}`, "", http.StatusRequestEntityTooLarge},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(c.method, "http://localhost:8123"+beaconPath, strings.NewReader(c.body))
			req.RemoteAddr = "127.0.0.1:40000"
			if c.site != "" {
				req.Header.Set("Sec-Fetch-Site", c.site)
			}
			rec := httptest.NewRecorder()
			ps.handleBeacon(rec, req)
			assert.Equal(t, c.want, rec.Code)
		})
	}
	assert.Empty(t, beaconInteractions(ps), "nothing refused is recorded")
}

func TestBeacon_UntrustedCallerIsRecordedMarkedUntrusted(t *testing.T) {
	ps := newGateProxy(t)
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8123"+beaconPath, strings.NewReader(beaconBody))
	req.RemoteAddr = "127.0.0.1:40000"
	req.Header.Set("Origin", "http://localhost:8123")
	// A visitor through the proxy's tunnel ingress.
	req = req.WithContext(context.WithValue(req.Context(), tunnelledKey{}, true))
	rec := httptest.NewRecorder()
	ps.handleBeacon(rec, req)
	require.Equal(t, http.StatusNoContent, rec.Code)
	evs := beaconInteractions(ps)
	require.Len(t, evs, 2)
	assert.True(t, evs[0].Untrusted)
}
