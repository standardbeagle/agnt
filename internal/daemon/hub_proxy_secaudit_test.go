package daemon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

// SEC-PROBE starts a run and returns at once; SEC-STATUS follows it; SEC-CANCEL
// stops it within about a second and the cancelled report is kept.
func TestSecProbe_StartStatusCancel(t *testing.T) {
	t.Parallel()
	d, client, _ := newBootedDaemonWithClient(t)
	release := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer func() { close(release); backend.Close() }()
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-sec", TargetURL: backend.URL, ListenPort: -1, Path: t.TempDir()})
	require.NoError(t, err)

	payload := map[string]any{"endpoints": []secaudit.Endpoint{{Method: "GET", Path: "/api/x?q=1"}}}
	begin := time.Now()
	st, err := client.ProxySecProbe("px-sec", payload)
	require.NoError(t, err)
	require.Less(t, time.Since(begin), 2*time.Second, "SEC-PROBE must not block for the whole run")
	require.Equal(t, secaudit.RunRunning, st.State)

	_, err = client.ProxySecProbe("px-sec", payload)
	require.ErrorContains(t, err, "already running")

	time.Sleep(300 * time.Millisecond)
	begin = time.Now()
	st, err = client.ProxySecCancel("px-sec")
	require.NoError(t, err)
	require.Less(t, time.Since(begin), 1500*time.Millisecond)
	require.Equal(t, secaudit.RunDone, st.State)
	require.NotNil(t, st.Report)
	require.Equal(t, "cancelled", st.Report.Stopped)

	st, err = client.ProxySecStatus("px-sec")
	require.NoError(t, err)
	require.Equal(t, "cancelled", st.Report.Stopped)
}
