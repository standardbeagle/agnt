//go:build unix

package daemon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The Linux curl stands in for curl.exe: same program, same options.
func TestAskMock(t *testing.T) {
	// No t.Parallel: starts real processes.
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("needs curl")
	}
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	m := d.mocksFor(dir)
	stripe := m.Server("stripe").URL()
	require.NoError(t, askMock(t.Context(), curl, stripe))
	assert.Empty(t, m.Calls("", false, 10), "the question is not in the mocks' log")

	soon := func() context.Context {
		ctx, cancel := context.WithTimeout(t.Context(), 400*time.Millisecond)
		t.Cleanup(cancel)
		return ctx
	}
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	assert.ErrorContains(t, askMock(soon(), curl, other.URL), "another program")
	d.retireMocks(dir)
	assert.ErrorContains(t, askMock(soon(), curl, stripe), "curl: (7)")
	assert.ErrorContains(t, askMock(t.Context(), "/no/such/curl.exe", stripe), "could not be tried")
}
