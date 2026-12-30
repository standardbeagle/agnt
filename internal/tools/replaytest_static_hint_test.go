package tools

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/stretchr/testify/assert"
)

// The replay hint says what happened to the static files: refused (pass
// base_url or credentials) or no server (pass base_url), and nothing when
// they all arrived.
func TestStaticAssetHint(t *testing.T) {
	assert.Empty(t, staticAssetHint(nil, "", "http://127.0.0.1:3000"))
	assert.Empty(t, staticAssetHint(&replaytest.StaticAssetOutcome{}, "", "http://127.0.0.1:3000"))

	h := staticAssetHint(&replaytest.StaticAssetOutcome{Refused: 4, RefusedStatus: 401}, "", "http://127.0.0.1:3000")
	assert.Contains(t, h, "refused 4 static file(s) with 401 Unauthorized")
	assert.Contains(t, h, "pass base_url")
	assert.Contains(t, h, "credentials")
	assert.NotContains(t, h, "down")

	h = staticAssetHint(&replaytest.StaticAssetOutcome{Unreachable: 2, UnreachableBy: "net::ERR_CONNECTION_REFUSED"}, "", "http://127.0.0.1:3000")
	assert.Contains(t, h, "No server answered at the recorded app URL (http://127.0.0.1:3000) for 2 static file(s)")
	assert.Contains(t, h, "it is down; pass base_url")
	assert.NotContains(t, h, "refused")

	h = staticAssetHint(&replaytest.StaticAssetOutcome{Refused: 1, RefusedStatus: 403, Unreachable: 1, UnreachableBy: "dial tcp: connection refused"}, "http://127.0.0.1:8000", "http://127.0.0.1:3000")
	assert.Contains(t, h, "base_url (http://127.0.0.1:8000) refused 1 static file(s) with 403 Forbidden; pass credentials")
	assert.Contains(t, h, "; also no server answered at base_url")
	assert.Contains(t, h, "start that static server")
}

func TestStaticAssetHintNamesMissingFiles(t *testing.T) {
	h := staticAssetHint(&replaytest.StaticAssetOutcome{Missing: []string{"http://127.0.0.1:3000/app.js (404)"}}, "", "http://127.0.0.1:3000")
	assert.Contains(t, h, "1 script(s) or stylesheet(s) of the page are missing")
	assert.Contains(t, h, "/app.js (404)")
}
