package mocks

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func injectedSet(t *testing.T, pro bool) *Injected {
	t.Helper()
	s, err := Open(Options{NoListen: true, Advanced: func() bool { return pro }})
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s.Injected()
}

func fixed(value string) []InjectedResponse {
	return []InjectedResponse{{Value: json.RawMessage(value)}}
}

func TestInjected_RefusesWhatCannotAct(t *testing.T) {
	in := injectedSet(t, true)
	for want, f := range map[string]InjectedFault{
		"not one of":                       {Type: "http_error"},
		"needs exception":                  {Type: "exception"},
		"latency_ms between 1 and 120000":  {Type: "latency"},
		"between 1 and 120000":             {Type: "latency", LatencyMs: 120_001},
		"do not apply to a latency fault":  {Type: "latency", LatencyMs: 1, Message: "x"},
		"only to a latency fault":          {Type: "lost_response", LatencyMs: 5},
		"probability must be":              {Type: "lost_response", Probability: 1.5},
		"max_hits must not be negative":    {Type: "lost_response", MaxHits: -1},
		"message is at most 500 character": {Type: "lost_response", Message: strings.Repeat("x", 501)},
	} {
		_, _, err := in.AddFault(t.Context(), "Shop.IPay", "", f)
		assert.ErrorContains(t, err, want)
	}
	for want, r := range map[string][]InjectedResponse{
		"at least one response": nil,
		"delay_ms must be":      {{DelayMs: 120_001}},
		"not JSON":              fixed("{"),
		"an app takes at most":  fixed(`"` + strings.Repeat("x", 2<<20) + `"`),
	} {
		_, err := in.Answer(t.Context(), "Shop.IPay", "Pay", r)
		assert.ErrorContains(t, err, want)
	}
	_, err := in.Answer(t.Context(), "", "Pay", fixed("1"))
	assert.ErrorContains(t, err, "name a service")
	_, err = in.Answer(t.Context(), "Shop.IPay", "", fixed("1"))
	assert.ErrorContains(t, err, "needs member")
	assert.Empty(t, in.requests, "nothing refused is kept")
}

func TestInjected_IsBounded(t *testing.T) {
	in := injectedSet(t, true)
	for range 20 {
		_, _, err := in.AddFault(t.Context(), "Shop.IPay", "", InjectedFault{Type: "lost_response"})
		require.NoError(t, err)
	}
	_, _, err := in.AddFault(t.Context(), "Shop.IPay", "", InjectedFault{Type: "lost_response"})
	assert.ErrorContains(t, err, "already has 20 faults")

	big := fixed(`"` + strings.Repeat("x", 1_900_000) + `"`)
	for i := range 17 {
		_, err = in.Answer(t.Context(), "Shop.IRead", fmt.Sprint("M", i), big)
		require.NoError(t, err)
	}
	_, err = in.Answer(t.Context(), "Shop.IRead", "M17", big)
	assert.ErrorContains(t, err, "the most is 33554432")
	_, err = in.Answer(t.Context(), "Shop.IRead", "M3", big)
	assert.NoError(t, err, "replacing an answer takes no more room")
}

// A crawl that holds the mocks holds these too.
func TestInjected_KeepsToTheLease(t *testing.T) {
	in := injectedSet(t, true)
	release, err := in.set.Lease("crawl", time.Minute)
	require.NoError(t, err)
	_, err = in.Answer(t.Context(), "Shop.IPay", "Pay", fixed("1"))
	assert.ErrorContains(t, err, "a crawl owns the mocks")
	release()
	_, err = in.Answer(t.Context(), "Shop.IPay", "Pay", fixed("1"))
	assert.NoError(t, err)
}

// An app that stops in the middle does not hold the daemon.
func TestInjected_AnAppThatStallsIsLetGo(t *testing.T) {
	oldHello, oldApp := helloPatience, appPatience
	helloPatience, appPatience = 50*time.Millisecond, 50*time.Millisecond
	t.Cleanup(func() { helloPatience, appPatience = oldHello, oldApp })
	in := injectedSet(t, true)

	app, daemon := net.Pipe()
	defer app.Close()
	_, err := AcceptApp(daemon)
	assert.ErrorContains(t, err, "no hello from the app")

	// It says hello and never lists its services.
	app, daemon = net.Pipe()
	defer app.Close()
	lines := bufio.NewReader(app)
	go fmt.Fprintln(app, `{"op":"hello","launch":"L","pid":7,"app":"Shop"}`)
	a, err := AcceptApp(daemon)
	require.NoError(t, err)
	go lines.ReadString('\n')
	assert.ErrorContains(t, in.Serve(a, "T", func(AppInfo) { t.Error("connected") }), "did not list its services")

	// It is connected and stops reading (a debugger has paused it).
	app, daemon = net.Pipe()
	defer app.Close()
	lines = bufio.NewReader(app)
	go fmt.Fprintln(app, `{"op":"hello","launch":"L","pid":7,"app":"Shop"}`)
	a, err = AcceptApp(daemon)
	require.NoError(t, err)
	served := make(chan error, 1)
	go func() { served <- in.Serve(a, "T", func(AppInfo) {}) }()
	_, err = lines.ReadString('\n')
	require.NoError(t, err)
	fmt.Fprintln(app, `{"id":1,"services":[]}`)
	assert.ErrorContains(t, <-served, "it did not read for")
	assert.Empty(t, in.Apps())
	_, err = in.Answer(context.Background(), "Shop.IPay", "Pay", fixed("1"))
	assert.NoError(t, err)
}

// pipeApp connects a stand-in app and returns its end, once the daemon said ready.
func pipeApp(t *testing.T, in *Injected, pid int) (net.Conn, *bufio.Reader) {
	t.Helper()
	app, daemon := net.Pipe()
	t.Cleanup(func() { app.Close(); daemon.Close() })
	_ = app.SetDeadline(time.Now().Add(30 * time.Second)) // bounds a failure
	lines := bufio.NewReader(app)
	go fmt.Fprintf(app, `{"op":"hello","launch":"L","pid":%d,"app":"Shop"}`+"\n", pid)
	a, err := AcceptApp(daemon)
	require.NoError(t, err)
	go func() { _ = in.Serve(a, "T", func(AppInfo) {}) }()
	nextRequest(t, lines)
	fmt.Fprintln(app, `{"id":1,"services":[]}`)
	for {
		r := nextRequest(t, lines)
		fmt.Fprintf(app, `{"id":%d,"ok":true}`+"\n", r.ID)
		if r.Op == opReady {
			return app, lines
		}
	}
}

func nextRequest(t *testing.T, lines *bufio.Reader) (r injectedRequest) {
	t.Helper()
	line, err := lines.ReadBytes('\n')
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(line, &r))
	return r
}

type answerResult struct {
	replies []AppReply
	err     error
}

func answerLater(in *Injected, ctx context.Context) chan answerResult {
	done := make(chan answerResult, 1)
	go func() {
		replies, err := in.Answer(ctx, "Shop.IPay", "Pay", fixed("1"))
		done <- answerResult{replies, err}
	}()
	return done
}

// A reply that has come counts, also when the time was used up by another app
// or the app has left since.
func TestInjected_AReplyThatCameIsNeverLost(t *testing.T) {
	over, cancel := context.WithCancel(t.Context())
	cancel()
	gone := make(chan struct{})
	close(gone)
	for range 100 { // select picks among what is ready at random
		w := &appWait{app: &AppConn{gone: gone}, reply: make(chan string, 1)}
		w.settled.Store(true)
		w.reply <- "no such member"
		text, answered := w.await(over)
		require.True(t, answered)
		require.Equal(t, "no such member", text)
	}
}

// What a paused app says once it runs again is logged: nobody waits for it then.
func TestInjected_ALateRefusalIsLogged(t *testing.T) {
	warned := make(chan string, 1)
	s, err := Open(Options{NoListen: true, Warn: func(_, text string) { warned <- text }})
	require.NoError(t, err)
	t.Cleanup(s.Close)
	paused, lines := pipeApp(t, s.Injected(), 1)
	ctx, cancel := context.WithCancel(t.Context())
	done := answerLater(s.Injected(), ctx)
	id := nextRequest(t, lines).ID
	cancel()
	got := <-done
	require.NoError(t, got.err, "the app may still take it")
	assert.Contains(t, got.replies[0].Error, "did not reply in time")
	fmt.Fprintf(paused, `{"id":%d,"error":"too late"}`+"\n", id)
	assert.Contains(t, wait.For(t, "the warning", warned), `did not take the answer for Shop.IPay.Pay: "too late"`)
}

// An app that attaches while another is asked has been sent the change, so the
// other's refusal does not take it back.
func TestInjected_ARefusalKeepsWhatALaterAppTook(t *testing.T) {
	in := injectedSet(t, true)
	first, lines := pipeApp(t, in, 1)
	done := answerLater(in, t.Context())
	id := nextRequest(t, lines).ID
	pipeApp(t, in, 2)
	fmt.Fprintf(first, `{"id":%d,"error":"no such member"}`+"\n", id)
	got := <-done
	require.NoError(t, got.err)
	assert.Equal(t, "no such member", got.replies[0].Error)
	assert.Len(t, in.requests, 1)
}

// One change waits for the one before it no longer than it may take itself, and
// the end of the mocks ends the wait.
func TestInjected_ChangesDoNotPileUp(t *testing.T) {
	in := injectedSet(t, true)
	_, lines := pipeApp(t, in, 1)
	first := answerLater(in, t.Context())
	nextRequest(t, lines)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := in.Answer(ctx, "Shop.IPay", "Refund", fixed("1"))
	assert.ErrorContains(t, err, "an earlier change still waits")
	in.set.Close()
	assert.Contains(t, (<-first).replies[0].Error, "connection ended")
}

// An app keeps its faults when the mocks are replaced, so an id is never reused.
func TestInjected_FaultIDsAreNeverReused(t *testing.T) {
	a, _, err := injectedSet(t, true).AddFault(t.Context(), "Shop.IPay", "", InjectedFault{Type: "lost_response"})
	require.NoError(t, err)
	b, _, err := injectedSet(t, true).AddFault(t.Context(), "Shop.IPay", "", InjectedFault{Type: "lost_response"})
	require.NoError(t, err)
	assert.NotEqual(t, a, b)
}
