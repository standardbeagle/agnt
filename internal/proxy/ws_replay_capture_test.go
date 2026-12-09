package proxy

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func replayCaptureMsg(body string) *wsMessage {
	return &wsMessage{
		Type: "replay_capture",
		URL:  "http://localhost:12345/checkout",
		Data: map[string]interface{}{
			"method": "POST", "url": "https://pay.example/v1/charges", "status": float64(201),
			"content_type": "application/json", "body": body, "truncated": false, "request_body_sig": "0011223344556677",
		},
	}
}

func TestReplayCaptureFrameIsLoggedWithItsOwnType(t *testing.T) {
	ps := newGateProxy(t)
	c, _ := newGateConn(t, ps, true)
	c.handleReplayCapture(replayCaptureMsg(`{"id":"ch_1"}`))

	entries := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeReplayCapture}})
	require.Len(t, entries, 1)
	rc := entries[0].ReplayCapture
	require.NotNil(t, rc)
	assert.Equal(t, "POST", rc.Method)
	assert.Equal(t, "https://pay.example/v1/charges", rc.URL)
	assert.Equal(t, 201, rc.Status)
	assert.Equal(t, `{"id":"ch_1"}`, rc.Body)
	assert.Equal(t, "0011223344556677", rc.RequestBodySig)
	assert.False(t, rc.Truncated)
	assert.Empty(t, ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeCustom}}), "not a custom log: those reach the channel")
}

// A tunnel visitor must not be able to plant a fixture the developer's CI
// would replay.
func TestReplayCaptureFrameFromUntrustedConnectionIsDropped(t *testing.T) {
	ps := newGateProxy(t)
	c, _ := newGateConn(t, ps, false)
	c.handleReplayCapture(replayCaptureMsg(`planted`))
	assert.Empty(t, ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeReplayCapture}}))
}

func TestReplayCaptureFrameBodyIsCappedOnARuneBoundary(t *testing.T) {
	ps := newGateProxy(t)
	c, _ := newGateConn(t, ps, true)
	// One ASCII byte, then 3-byte runes, so the cap falls inside a rune.
	body := "a" + strings.Repeat("€", MaxReplayCaptureBody/3+10)
	c.handleReplayCapture(replayCaptureMsg(body))

	entries := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeReplayCapture}})
	require.Len(t, entries, 1)
	rc := entries[0].ReplayCapture
	assert.True(t, rc.Truncated)
	assert.LessOrEqual(t, len(rc.Body), MaxReplayCaptureBody)
	assert.Greater(t, len(rc.Body), MaxReplayCaptureBody-3)
	assert.True(t, strings.HasPrefix(body, rc.Body))
	assert.NotContains(t, rc.Body, "�")
	assert.True(t, strings.HasSuffix(rc.Body, "€"), "cut between runes, not inside one")
}

func TestReplayCaptureIsAKnownLogType(t *testing.T) {
	assert.Contains(t, AllLogTypes(), LogTypeReplayCapture)
	_, ok := wsMessageHandlers["replay_capture"]
	assert.True(t, ok)
}

// A body the recorder cut, or a binary body it skipped, is flagged so a replay
// fixture built from it is known not to be the whole response.
func TestLogProxiedRequestFlagsIncompleteBodies(t *testing.T) {
	ps := newGateProxy(t)
	write := func(path, contentType string, body []byte) {
		rr := &responseRecorder{ResponseWriter: httptest.NewRecorder(), body: &bytes.Buffer{}}
		rr.Header().Set("Content-Type", contentType)
		_, _ = rr.Write(body)
		req := httptest.NewRequest(http.MethodGet, path, nil)
		ps.logProxiedRequest(req, "r"+path, time.Now(), nil, "", rr)
	}
	write("/big", "application/json", bytes.Repeat([]byte("x"), maxRecordedBody+1))
	write("/img", "image/png", []byte{1, 2, 3})
	write("/small", "application/json", []byte(`{"ok":true}`))
	write("/empty-img", "image/png", nil)

	got := map[string]*HTTPLogEntry{}
	for _, e := range ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
		got[e.HTTP.URL] = e.HTTP
	}
	require.Len(t, got, 4)
	assert.True(t, got["/big"].ResponseBodyIncomplete)
	assert.True(t, strings.HasSuffix(got["/big"].ResponseBody, TruncatedBodySuffix))
	assert.True(t, got["/img"].ResponseBodyIncomplete)
	assert.False(t, got["/small"].ResponseBodyIncomplete)
	assert.False(t, got["/empty-img"].ResponseBodyIncomplete, "an empty body is complete")
}
