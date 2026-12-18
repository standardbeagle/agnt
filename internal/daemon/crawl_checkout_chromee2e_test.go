//go:build chromee2e

package daemon

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"text/template"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/crawldrive"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func checkoutProject(t *testing.T) (*Daemon, string, string) {
	t.Helper()
	root, err := filepath.Abs("../..")
	require.NoError(t, err)
	fixture := filepath.Join(root, "testdata", "webapps", "crawl")
	binary := filepath.Join(t.TempDir(), "shop")
	build := exec.CommandContext(t.Context(), "go", "build", "-o", binary, "./testdata/webapps/crawl")
	build.Dir = root
	out, err := build.CombinedOutput()
	require.NoError(t, err, "%s", out)

	// Measure an independent empty database without adding a reset to the project log.
	baseline := exec.CommandContext(t.Context(), binary, "reset")
	baseline.Dir = t.TempDir()
	baseline.Env = append(baseline.Environ(), "DB=db.json")
	sum, err := baseline.Output()
	require.NoError(t, err)
	require.Regexp(t, "^sha256 [0-9a-f]{64}\\n$", string(sum))

	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := normalizePath(shortTempDir(t))
	require.NoError(t, os.CopyFS(filepath.Join(dir, "models"), os.DirFS(filepath.Join(fixture, "models"))))
	var key [16]byte
	rand.Read(key[:])
	data := map[string]any{"Binary": binary, "DB": filepath.Join(dir, "db.json"), "StripeKey": "sk_" + "test_" + fmt.Sprintf("%x", key)}
	// Reserve all four ports simultaneously so the kernel assigns distinct ports.
	var listeners []net.Listener
	for _, name := range []string{"Port", "ProxyPort", "StripePort", "PostmarkPort"} {
		ln, err := net.Listen("tcp4", "127.0.0.1:0")
		require.NoError(t, err)
		listeners = append(listeners, ln)
		data[name] = ln.Addr().(*net.TCPAddr).Port
	}
	for _, ln := range listeners {
		require.NoError(t, ln.Close())
	}
	tmpl, err := template.ParseFiles(filepath.Join(fixture, "agnt.kdl.tmpl"))
	require.NoError(t, err)
	var rendered bytes.Buffer
	require.NoError(t, tmpl.Option("missingkey=error").Execute(&rendered, data))
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), rendered.Bytes(), 0600))
	require.NoError(t, config.SetProjectAllowed(dir, true))
	cfg, err := config.LoadAllowedConfig(dir)
	require.NoError(t, err)

	enabled := func() bool { return true }
	dc := defaultTestDaemonConfig(t)
	dc.WholeSite, dc.Advanced = enabled, enabled
	d := NewForTest(t, dc)
	require.True(t, d.applyOutbox(dir, cfg))
	require.True(t, d.applyMocks(dir, cfg))
	app := cfg.Scripts["app"]
	require.NotNil(t, app)
	proc, failure := d.startScriptWithRetry(t.Context(), makeProcessID(dir, "app"), dir, dir, app.Command, app.Args, envMapToSlice(app.Env), nil, false)
	require.Nil(t, failure)
	t.Cleanup(func() {
		d.hub.ProcessManager().StopProcess(context.Background(), proc)
		if t.Failed() {
			output, _ := proc.CombinedOutput()
			t.Logf("shop output: %s", output)
		}
	})
	require.Eventually(t, func() bool {
		port, err := os.ReadFile(filepath.Join(dir, "port"))
		return err == nil && string(port) == app.Env["PORT"]
	}, 20*time.Second, 25*time.Millisecond)
	shop := cfg.Proxies["shop"]
	require.NotNil(t, shop)
	px, err := d.proxym.Create(t.Context(), proxy.ProxyConfig{ID: "shop", Path: dir, TargetURL: shop.URL, ListenPort: shop.ListenPort, StrictListenPort: true})
	require.NoError(t, err)
	d.applyDevOIDC(px, cfg, nil)
	require.NotNil(t, px.DevOIDCIssuer())
	return d, dir, string(sum)
}

func TestCrawlDriverPipeHelper(t *testing.T) {
	socket := os.Getenv("AGNT_TEST_CHECKOUT_SOCKET")
	if socket == "" {
		t.Skip("only run as statewalk's checkout driver")
	}
	c := daemonclient.NewClientWithPath(socket)
	code := crawldrive.Pipe(t.Context(), c, os.Getenv("AGNT_TEST_CHECKOUT_RUN"), os.Stdin, os.Stdout, os.Stderr)
	c.Close()
	os.Exit(code) // Keep Go's PASS line off the protocol stream.
}

func TestCrawlE2E_CheckoutModel(t *testing.T) {
	if _, err := exec.LookPath("statewalk"); err != nil {
		t.Skip("checkout requires statewalk on PATH:", err)
	}
	designSkipIfNoBrowser(t)
	d, dir, baseline := checkoutProject(t)
	socket := d.hub.SocketPath()
	c := daemonclient.NewClientWithPath(socket)
	defer c.Close()
	filter := protocol.DirectoryFilter{Directory: dir}
	start, err := c.CrawlStart(filter, "shop", 42, 0)
	require.NoError(t, err)
	id, _ := start["run_id"].(string)
	require.NotEmpty(t, id)
	runDir := filepath.Join(dir, ".agnt", "crawl", "runs", id)
	ended := false
	defer func() {
		if !ended {
			_, err := c.CrawlEnd(filter, id)
			assert.NoError(t, err)
		}
		if t.Failed() {
			var record struct{ Scenarios []crawlScenario }
			b, err := os.ReadFile(filepath.Join(runDir, "run.json"))
			if err != nil {
				t.Log(err)
				return
			}
			if err := json.Unmarshal(b, &record); err != nil {
				t.Log(err)
				return
			}
			for _, s := range record.Scenarios {
				t.Logf("reset %d %v stages %v", s.Number, s.Steps, s.Stages)
			}
		}
	}()
	require.Equal(t, "breakable", start["state"], "crawl checks: %+v", start["checks"])
	active, ok := d.crawlRuns.Load(id)
	require.True(t, ok)
	browser := active.(*crawlRun).browser
	require.NotNil(t, browser)
	browserCtx := browser.session.Context()
	require.NotNil(t, browserCtx)
	pid := cdp.FromContext(browserCtx).Browser.Process().Pid
	mocks := d.mocksFor(dir)
	require.ErrorContains(t, mocks.Reset(1), "a crawl owns the mocks")

	model := filepath.Join(dir, "models", "checkout.kdl")
	features := t.TempDir()
	gen := exec.CommandContext(t.Context(), "statewalk", "gen", model, "--out", features)
	gen.Dir = dir
	output, err := gen.CombinedOutput()
	require.NoError(t, err, "%s", output)
	t.Logf("%s", output)
	self, err := os.Executable()
	require.NoError(t, err)
	driver := "'" + strings.ReplaceAll(self, "'", "'\\''") + "' -test.run=^TestCrawlDriverPipeHelper$"
	// Passing the directory would also execute pairs.feature.
	cmd := exec.CommandContext(t.Context(), "statewalk", "run", model,
		filepath.Join(features, "transitions.feature"), filepath.Join(features, "refusals.feature"),
		"--driver", driver, "--adapter", "ui", "--refusals", "--json",
		"--coverage", filepath.Join(features, "coverage.json"), "--deadline", "300")
	cmd.Dir = dir
	cmd.Env = append(cmd.Environ(), "AGNT_TEST_CHECKOUT_SOCKET="+socket, "AGNT_TEST_CHECKOUT_RUN="+id)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	result, runErr := cmd.Output()
	end, err := c.CrawlEnd(filter, id)
	ended = err == nil
	assert.NoError(t, err)
	assert.Equal(t, "done", end["state"])
	assert.Empty(t, end["stop_reason"], "%v", end["checks"])
	assert.Eventually(t, func() bool { _, alive := platform.ProcessStartTime(pid); return !alive }, 5*time.Second, 50*time.Millisecond)
	assert.NoDirExists(t, browser.profile)
	release, err := mocks.Lease("after-checkout", time.Minute)
	if assert.NoError(t, err) {
		release()
	}

	checkCheckoutReport(t, result, runErr, stderr.String())
	checkCheckoutArtifacts(t, runDir, dir, baseline)
}

func checkCheckoutReport(t *testing.T, result []byte, runErr error, stderr string) {
	t.Helper()
	var report struct {
		Summary   struct{ Scenarios, Passed, Failed, Errors, NotChecked int }
		Scenarios []struct {
			Name, Outcome string
			Failure       json.RawMessage
		}
		Coverage struct {
			Transitions        struct{ NoSurface, Total int }
			MissingTransitions []string
			Pairs              struct{ Covered, Total int }
			Refusals           struct{ Covered, Total, NoRoute, CodesChecked, CodesUnchecked int }
			Items              struct {
				Transitions []struct{ Status string }
				Refusals    []struct{ Machine, Action, State, Role, Status string }
			}
		}
	}
	if err := json.Unmarshal(result, &report); err != nil {
		t.Fatalf("statewalk run %v: %v\n%s\n%s", runErr, err, result, stderr)
	}
	for _, scenario := range report.Scenarios {
		if scenario.Outcome == "error" || scenario.Outcome == "fail" {
			t.Errorf("%s %s: %s", scenario.Outcome, scenario.Name, scenario.Failure)
		}
	}
	if runErr != nil {
		t.Errorf("statewalk: %v\n%s", runErr, stderr)
		if len(report.Scenarios) == 0 {
			t.Logf("%s", result)
		}
	}
	t.Logf("statewalk summary %+v, refusals %+v", report.Summary, report.Coverage.Refusals)
	assert.Positive(t, report.Summary.Scenarios)
	assert.Len(t, report.Scenarios, report.Summary.Scenarios)
	assert.Zero(t, report.Summary.Errors)
	assert.Zero(t, report.Summary.Failed)
	cov := report.Coverage
	tr := cov.Transitions
	// Statewalk 1.2.1-dev includes no_surface in transitions.covered.
	// Count the disjoint item statuses to avoid counting those moves twice.
	var covered, noSurface int
	for _, item := range cov.Items.Transitions {
		switch item.Status {
		case "covered":
			covered++
		case "no_surface":
			noSurface++
		}
	}
	t.Logf("transitions %d covered + %d no surface of %d, pairs %d/%d", covered, noSurface, tr.Total, cov.Pairs.Covered, cov.Pairs.Total)
	assert.Positive(t, tr.Total)
	assert.Len(t, cov.Items.Transitions, tr.Total)
	assert.Equal(t, tr.NoSurface, noSurface)
	assert.Equal(t, tr.Total, covered+noSurface)
	assert.Empty(t, cov.MissingTransitions)
	assert.Positive(t, cov.Refusals.Total)
	assert.Len(t, cov.Items.Refusals, cov.Refusals.Total)
	for _, item := range cov.Items.Refusals {
		if item.Status != "covered" && item.Status != "no_route" {
			t.Errorf("refusal %+v", item)
		}
	}
}

func checkCheckoutArtifacts(t *testing.T, runDir, dir, baseline string) {
	t.Helper()
	read := func(path string) []byte {
		t.Helper()
		b, err := os.ReadFile(path)
		require.NoError(t, err)
		return b
	}
	var record struct{ Scenarios []crawlScenario }
	require.NoError(t, json.Unmarshal(read(filepath.Join(runDir, "run.json")), &record))
	require.NotEmpty(t, record.Scenarios)
	for _, s := range record.Scenarios {
		assert.Contains(t, s.Stages, "closed", "scenario %d", s.Number)
	}
	resets := string(read(filepath.Join(dir, "resets.log")))
	if assert.Equal(t, strings.Repeat(baseline, len(record.Scenarios)+1), resets) {
		t.Logf("%d resets matched the empty database for %d scenarios", strings.Count(resets, "\n"), len(record.Scenarios))
	}
	seeds := strings.Split(strings.TrimSuffix(string(read(filepath.Join(dir, "seeds.log"))), "\n"), "\n")
	assert.Len(t, seeds, len(record.Scenarios))
	for _, seed := range seeds {
		assert.Regexp(t, "^sha256 [0-9a-f]{64}$", seed)
		assert.NotEqual(t, baseline, seed+"\n")
	}

	var captures []crawlCapture
	require.NoError(t, json.Unmarshal(read(filepath.Join(runDir, "captures", "captures.json")), &captures))
	found := map[string]bool{}
	for _, cap := range captures {
		ui := cap.Machine + "." + cap.State
		assert.Equal(t, coverage.TargetKey(cap.Route, cap.Persona, "one-cart-item", ui), cap.Key)
		assert.Contains(t, cap.Key, "|u="+ui+"|")
		assert.FileExists(t, filepath.Join(runDir, "captures", cap.File))
		found[ui] = true
	}
	for _, ui := range []string{"Order.Paid", "Order.Declined", "Order.Authenticating", "Account.Verified", "Session.In"} {
		assert.True(t, found[ui], "missing capture %s", ui)
	}
}
