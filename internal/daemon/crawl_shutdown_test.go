package daemon

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// slowResetEnv has a reset hook that runs until it is let go or cut off.
type slowResetEnv struct {
	*fakeCrawlEnv
	started chan struct{} // one value per reset that started
	letGo   chan struct{}
	cut     atomic.Bool
}

func (e *slowResetEnv) RunScript(ctx context.Context, name string, budget time.Duration) error {
	if name != "reset" {
		return e.fakeCrawlEnv.RunScript(ctx, name, budget)
	}
	e.started <- struct{}{}
	select {
	case <-ctx.Done():
		e.cut.Store(true)
		return ctx.Err()
	case <-e.letGo:
		return e.fakeCrawlEnv.RunScript(ctx, name, budget)
	}
}

func slowReset(d *crawlDriver, env *fakeCrawlEnv) *slowResetEnv {
	e := &slowResetEnv{fakeCrawlEnv: env, started: make(chan struct{}, 4), letGo: make(chan struct{})}
	d.env = e
	return e
}

// savedCrawl is what run.json says of the run's end.
func savedCrawl(t *testing.T, r *crawlRun) crawlResult {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(r.dir, "run.json"))
	require.NoError(t, err)
	var saved crawlResult
	require.NoError(t, json.Unmarshal(data, &saved))
	return saved
}

// requireResetCutOff checks the record of a reset that the shutdown stopped.
func requireResetCutOff(t *testing.T, r *crawlRun) {
	t.Helper()
	saved := savedCrawl(t, r)
	require.Equal(t, "daemon shutdown", saved.StopReason)
	var resets []crawlsafe.Result
	for _, c := range saved.Checks {
		if c.ID == "reset" {
			resets = append(resets, c)
		}
	}
	require.Len(t, resets, 1, "%+v", saved.Checks)
	require.Equal(t, "fail", resets[0].Status)
	require.Contains(t, resets[0].Refusal, "cut off by the daemon's shutdown")
	var logged bool
	for _, e := range r.d.startupErrorStore.Query(StartupLogFilter{ProjectPath: r.project}) {
		logged = logged || e.EventType == "crawl_reset_cut_off"
	}
	require.True(t, logged, "the cut-off reset must be in the project's startup log")
}

func TestCrawlShutdown_CutsALongResetOff(t *testing.T) {
	d, fake := testCrawlDriver(t)
	resetDriver(t, d)
	env := slowReset(d, fake)
	d.run.d.crawlResetWindow = 20 * time.Millisecond
	mockResets := fake.resets

	require.NoError(t, d.run.d.Stop(t.Context()))

	require.True(t, env.cut.Load())
	require.Equal(t, mockResets+1, fake.resets, "the mock reset still runs")
	requireResetCutOff(t, d.run)
}

// The daemon stops while a DRIVE runs the reset: the window holds for that
// reset too, and its failure is recorded though no second reset runs.
func TestCrawlShutdown_CutsOffAResetInFlight(t *testing.T) {
	d, fake := testCrawlDriver(t)
	resetDriver(t, d)
	env := slowReset(d, fake)
	r := d.run
	r.d.crawlResetWindow = 20 * time.Millisecond
	mockResets := fake.resets

	drove := make(chan error, 1)
	go func() {
		_, err := r.d.crawlCommand(context.Background(), r.project, "DRIVE", r.id, proto.Request{Op: "bye"})
		drove <- err
	}()
	wait.For(t, "the DRIVE's reset to start", env.started)
	require.NoError(t, r.d.Stop(t.Context()))
	require.NoError(t, wait.For(t, "the DRIVE to return", drove))

	require.True(t, env.cut.Load())
	require.Empty(t, env.started, "no second reset")
	require.Equal(t, mockResets+1, fake.resets, "the mock reset still runs")
	requireResetCutOff(t, r)
}

// Neither reset ends before both have started, so resets run one after the
// other would not get there.
func TestCrawlShutdown_ResetsProjectsTogether(t *testing.T) {
	d1, fake1 := testCrawlDriver(t)
	d2, fake2 := testCrawlDriver(t)
	resetDriver(t, d1)
	resetDriver(t, d2)
	env1, env2 := slowReset(d1, fake1), slowReset(d2, fake2)
	daemon := d1.run.d
	d2.run.d = daemon // both projects run in the first daemon
	daemon.crawlRuns.Store(d2.run.id, d2.run)
	daemon.crawlProjects.Store(d2.run.project, d2.run)

	stopped := make(chan error, 1)
	go func() { stopped <- daemon.Stop(context.Background()) }()
	wait.For(t, "the first project's reset to start", env1.started)
	wait.For(t, "the second project's reset to start", env2.started)
	close(env1.letGo)
	close(env2.letGo)
	require.NoError(t, wait.For(t, "the daemon to stop", stopped))

	for _, r := range []*crawlRun{d1.run, d2.run} {
		saved := savedCrawl(t, r)
		require.Equal(t, "daemon shutdown", saved.StopReason)
		for _, c := range saved.Checks {
			require.NotEqual(t, "reset", c.ID, "%+v", c)
		}
	}
}

// After a SHUTDOWN command the hub takes the process manager down as soon as
// the host's callback returns, so the resets must be over before it runs.
func TestCrawlShutdown_CommandResetsBeforeTheHostCallback(t *testing.T) {
	d, fake := testCrawlDriver(t)
	resetDriver(t, d)
	env := slowReset(d, fake)
	r := d.run
	called := make(chan struct{})
	r.d.SetOnShutdown(func() { close(called) })

	c := daemonclient.NewClientWithPath(r.d.hub.SocketPath())
	defer c.Close()
	require.NoError(t, c.Shutdown())
	wait.For(t, "the reset to start", env.started)
	_, err := r.d.startCrawl(t.Context(), t.TempDir(), nil, 1, 0, false)
	require.ErrorContains(t, err, "daemon shutting down")
	select {
	case <-called:
		t.Fatal("the host callback ran during the reset")
	default:
	}

	close(env.letGo)
	wait.For(t, "the host callback", called)
	require.False(t, env.cut.Load())
	require.Equal(t, "daemon shutdown", savedCrawl(t, r).StopReason)
}
