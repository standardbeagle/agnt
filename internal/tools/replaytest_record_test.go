package tools

import (
	"io"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/stretchr/testify/require"
)

func TestReplaytestPendingSaveSurvivesExpiry(t *testing.T) {
	call := proxy.ReplayCall{Method: "POST", URL: "/items", RequestBody: "[request body not captured: chunked]"}
	f := &fakeLogClient{target: "http://app", dropped: 7, capture: &proxy.ReplayRecording{
		Name: "items", Calls: []proxy.ReplayCall{call, call}, CallsDropped: 3, BodiesDropped: 1, InFlight: 4,
	}}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	now := time.Unix(100, 0)
	h.now = func() time.Time { return now }
	in := ReplaytestInput{Name: "items", ProxyID: "px", Directory: t.TempDir()}
	res, _, _ := h.handleRecord(in)
	require.False(t, res.IsError)
	f.dropped += 5
	save := h.saveRecording
	h.saveRecording = func(*replaytest.Store, *replaytest.Scenario) error { return io.ErrShortWrite }
	res, _, _ = h.handleStop(in)
	require.True(t, res.IsError)
	require.Contains(t, resultText(res), "retry stop")
	now = now.Add(recordingMaxAge)
	res, _, _ = h.handleRecord(in)
	require.True(t, res.IsError, "expired recording replaced an unsaved capture")
	res, _, _ = h.handleStop(in)
	require.True(t, res.IsError)
	require.Contains(t, resultText(res), io.ErrShortWrite.Error())
	h.saveRecording = save
	res, _, _ = h.handleStop(in)
	require.False(t, res.IsError)
	require.Equal(t, 1, f.replayStops)
	sc, err := replaytest.NewStore(in.Directory).LoadScenario(in.Name)
	require.NoError(t, err)
	require.Len(t, sc.Recordings, 1)
	require.Equal(t, &replaytest.RecordingCompleteness{
		LogEntriesDropped: 5, CallsDropped: 3, BodiesDropped: 1, RequestBodiesUnavailable: 2, InFlight: 4,
	}, sc.Completeness)
}

type interruptedReplayStop struct{ *fakeLogClient }

func (interruptedReplayStop) ProxyReplayStop(string, string) (*proxy.ReplayRecording, error) {
	return nil, io.ErrUnexpectedEOF
}

func TestReplaytestStopInterruptedAfterLogPull(t *testing.T) {
	f := &fakeLogClient{target: "http://app", capture: &proxy.ReplayRecording{Name: "a"}}
	var client replaytestLogClient = interruptedReplayStop{f}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return client, nil })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	res, _, _ := h.handleRecord(in)
	require.False(t, res.IsError)
	res, _, _ = h.handleStop(in)
	require.True(t, res.IsError)
	require.Contains(t, resultText(res), io.ErrUnexpectedEOF.Error())
	require.Equal(t, 1, f.pullCalls)
	require.Len(t, f.execCodes, 1, "interrupted stop disabled browser capture")
	client = f
	res, _, _ = h.handleStop(in)
	require.False(t, res.IsError)
	require.Equal(t, 1, f.replayStops)
	require.Len(t, f.execCodes, 2)
}
