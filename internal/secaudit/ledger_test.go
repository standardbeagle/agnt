package secaudit

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// startTracked starts a run under key whose run function calls body with the
// env and then waits for cancel. It returns the env and a stop func.
func startTracked(t *testing.T, key, project string, report *APIReport) (RunEnv, func()) {
	t.Helper()
	envc := make(chan RunEnv, 1)
	done, err := StartRun(key, RunMeta{ProjectPath: project}, func(ctx context.Context, env RunEnv) *APIReport {
		envc <- env
		<-ctx.Done()
		return report
	}, nil)
	require.NoError(t, err)
	env := <-envc
	return env, func() { CancelRun(key, time.Second); <-done }
}

func TestAttribute_TiesOutputToTheProbeRequest(t *testing.T) {
	key := "ledger-" + t.Name()
	env, stop := startTracked(t, key, "/proj/a", &APIReport{Findings: []Finding{{Check: "sql-injection", Where: "/api/items", Method: "GET", Status: StatusFound}}})
	defer stop()
	noTraffic := func(string, time.Time, time.Time) bool { return false }

	// Nothing in flight: not a probe's doing.
	require.False(t, Attribute("/proj/a", time.Now(), noTraffic).Probe)

	end := env.Track("GET", "/api/items?q=%27")
	a := Attribute("/proj/a", time.Now(), noTraffic)
	require.True(t, a.Probe, "in-flight request not attributed")
	require.False(t, a.Ambiguous)
	require.Equal(t, "GET /api/items?q=%27", a.Request)
	require.Equal(t, key, a.RunKey)

	require.False(t, Attribute("/proj/other", time.Now(), noTraffic).Probe, "another project's output was attributed")
	require.False(t, Attribute("", time.Now(), noTraffic).Probe)

	a = Attribute("/proj/a", time.Now(), func(string, time.Time, time.Time) bool { return true })
	require.True(t, a.Probe)
	require.True(t, a.Ambiguous, "overlapping real traffic must make it ambiguous")

	// A request that failed is still the cause within the grace; a 2xx is not.
	end(500, false)
	require.True(t, Attribute("/proj/a", time.Now(), noTraffic).Probe, "a failed request's late log line not attributed")
	require.False(t, Attribute("/proj/a", time.Now().Add(attributionGrace+time.Second), noTraffic).Probe, "attributed after the grace")
	end2 := env.Track("GET", "/api/ok")
	end2(200, false)
	end3 := env.Track("GET", "/api/ok2")
	_ = end3
	end3(204, false)

	AttachServerOutput(key, "GET /api/items?q=%27", "output", "Error: SQLITE_ERROR near \"'\": syntax error", time.Now())
	NoteUnattributed(key)
	stop()
	st := RunStatusOf(key)
	require.Len(t, st.Report.ServerOutput, 1)
	require.Len(t, st.Report.Findings[0].ServerOutput, 1, "server output not linked to the finding about that path")
	require.Contains(t, st.Report.Limits[len(st.Report.Limits)-1], "could not be tied to a probe request")
}

func TestAttribute_OnlyFailedOrOpenRequests(t *testing.T) {
	key := "ledger-" + t.Name()
	env, stop := startTracked(t, key, "/proj/b", &APIReport{})
	defer stop()
	end := env.Track("GET", "/fine")
	end(200, false)
	require.False(t, Attribute("/proj/b", time.Now(), nil).Probe, "a 200 response was blamed for server output")
	end = env.Track("GET", "/gone")
	end(0, true)
	require.True(t, Attribute("/proj/b", time.Now(), nil).Probe, "a request with no answer was not blamed")
}

func TestIsProbeLabel(t *testing.T) {
	key := "label-" + t.Name()
	env, stop := startTracked(t, key, "/p", &APIReport{})
	require.NotEmpty(t, env.Nonce)
	require.True(t, IsProbeLabel(key, env.Nonce))
	require.False(t, IsProbeLabel(key, "guess"), "any value hid traffic")
	require.False(t, IsProbeLabel(key, ""))
	require.False(t, IsProbeLabel("other-proxy", env.Nonce), "another proxy's run label accepted")
	stop()
	require.True(t, IsProbeLabel(key, env.Nonce), "a page fetch landing just after the end must still count")
	v, _ := runs.Load(key)
	r := v.(*activeRun)
	r.mu.Lock()
	r.doneAt = time.Now().Add(-attributionGrace - time.Second)
	r.mu.Unlock()
	require.False(t, IsProbeLabel(key, env.Nonce), "an old run's label still hides traffic")
}

// The run's nonce is what the client sends.
func TestRun_UsesTheRunNonce(t *testing.T) {
	var mu sync.Mutex
	var seen string
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = r.Header.Get(ProbeLabelHeader)
		mu.Unlock()
	}))
	defer srv.Close()
	Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/a?x=1"}}, Config{Nonce: "run-nonce-123", Budget: Budget{MaxRequests: 3}})
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, "run-nonce-123", seen)
}
