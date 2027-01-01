package tools

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-sdk/mcp"
)

// refusals asks every gated tool for something Pro and returns what each says.
func refusals(t *testing.T, lic *license.Manager) map[string]string {
	t.Helper()
	ctx := context.Background()
	out := map[string]string{}
	res, _, _ := (&flowHandler{lic: lic}).handle(ctx, FlowInput{Action: "start", ProxyID: "dev", Name: "x"})
	out["flow"] = resultText(res)
	res, _, _ = newReplaytestHandler(lic, nil).handle(ctx, ReplaytestInput{Action: "record", Name: "x", Directory: t.TempDir()})
	out["replaytest"] = resultText(res)
	res, _, _ = makeDesignLibraryHandler(lic, nil)(ctx, nil, DesignLibraryInput{Action: "crawl"})
	out["design_library"] = resultText(res)
	res, _, _ = makeMocksHandler(lic, nil)(ctx, nil, MocksInput{Action: "run", ID: "webhook-duplicate"})
	out["mocks"] = resultText(res)
	res, _, _ = makeCrawlHandler(lic, nil)(ctx, nil, CrawlInput{Action: "verify"})
	out["crawl"] = resultText(res)
	return out
}

// Every tool names the state of the license in the license's own words.
func TestProGate_EveryToolSaysTheSame(t *testing.T) {
	for name, lic := range map[string]*license.Manager{
		"missing": license.NewManagerForTest(license.Status{State: license.StateMissing}),
		"expired": managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapWholeSite, license.CapAdvancedTesting, license.CapComponentExtract),
	} {
		want := map[string]string{"missing": "no license installed", "expired": "expired more than 14 days ago"}[name]
		for tool, got := range refusals(t, lic) {
			for _, w := range []string{want, "part of agnt Pro (", "`agnt license status` shows what is installed"} {
				if !strings.Contains(got, w) {
					t.Errorf("%s, %s: %q does not say %q", tool, name, got, w)
				}
			}
		}
	}
}

// A license file that cannot be read is a disk problem in every tool, not a
// missing license.
func TestProGate_EveryToolNamesADiskProblem(t *testing.T) {
	state := t.TempDir()
	t.Setenv("XDG_STATE_HOME", state)
	if err := os.MkdirAll(filepath.Join(state, "agnt", "license.lk"), 0o700); err != nil { // a directory in its place
		t.Fatal(err)
	}
	for tool, got := range refusals(t, license.NewManager()) {
		if !strings.Contains(got, "could not read the installed license") || strings.Contains(got, "agnt activate") {
			t.Errorf("%s: %q", tool, got)
		}
	}
}

// The flow tool used to swallow the license's notice.
func TestFlowTool_PassesTheLicenseNoticeOn(t *testing.T) {
	dir := t.TempDir()
	fc := &fakeFlowClient{rec: &proxy.FlowRecording{Name: "a", Start: time.Now()}}
	h := flowHandlerFor(fc)
	h.lic = managerWith(t, time.Now().Add(-2*24*time.Hour), license.CapWholeSite)
	for _, in := range []FlowInput{{Action: "start", ProxyID: "dev", Name: "a"}, {Action: "stop", ProxyID: "dev"}} {
		in.Directory = dir
		res, out, _ := h.handle(context.Background(), in)
		if res != nil && res.IsError {
			t.Fatalf("%s: %s", in.Action, resultText(res))
		}
		if !strings.Contains(out.LicenseWarning, "expired") || !strings.Contains(out.Summary, "License: ") {
			t.Fatalf("%s: warning %q, summary %q", in.Action, out.LicenseWarning, out.Summary)
		}
	}
	if _, err := flowhistory.Load(dir, "a"); err != nil {
		t.Fatal(err)
	}
}

// All tools of one agnt share one license manager, and it gives the notice that
// a license ends soon once a day. Whichever tool gets it passes it on, also when
// its action fails. want is what the manager says, asked through a twin, so this
// holds with and without such a notice.
func TestProGate_TheSharedNoticeIsNeverLost(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	for name, left := range map[string]time.Duration{"ends soon": 5 * 24 * time.Hour, "in grace": -2 * 24 * time.Hour} {
		shared := func() *license.Manager {
			p := &license.Payload{Email: "a@example.com", Plan: "team", SeatID: "seat_1", IssuedAt: time.Now().Add(-24 * time.Hour * 100),
				Expiry: time.Now().Add(left), Capabilities: []string{string(license.CapWholeSite), string(license.CapAdvancedTesting)}}
			return license.NewManagerForTest(license.Evaluate(p, time.Now()))
		}
		want, err := shared().Check(license.CapWholeSite)
		if err != nil {
			t.Fatal(err)
		}
		if want == "" && name == "in grace" {
			t.Fatal("premise broken: no notice in grace")
		}
		for _, in := range []FlowInput{
			{Action: "start", ProxyID: "dev", Name: "ok"},
			{Action: "start", ProxyID: "dev", Name: "../bad"},
			{Action: "stop", ProxyID: "dev"},
		} {
			in.Directory = t.TempDir()
			h := flowHandlerFor(&fakeFlowClient{rec: &proxy.FlowRecording{Name: "ok", Start: time.Now()}})
			h.lic = shared()
			res, out, _ := h.handle(context.Background(), in)
			said := out.Summary
			if res != nil {
				said += resultText(res)
			}
			if out.LicenseWarning != want || !strings.Contains(said, want) {
				t.Errorf("%s, flow %s %s: warning %q, want %q; said %q", name, in.Action, in.Name, out.LicenseWarning, want, said)
			}
		}
		h := newReplaytestHandler(shared(), nil)
		res, out, _ := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "none"}) // fails: nothing is recording
		if out.LicenseWarning != want || !strings.Contains(resultText(res), want) {
			t.Errorf("%s, replaytest: warning %q, want %q", name, out.LicenseWarning, want)
		}
	}
}

// paidLibraryProject is a project with a saved library and a real daemon whose
// license check is licensed.
func paidLibraryProject(t *testing.T, licensed func() bool) (project string, client *daemonclient.Client, dt *DaemonTools) {
	t.Helper()
	project = t.TempDir()
	t.Chdir(project)
	store, err := designlib.Open(project)
	require.NoError(t, err)
	for _, url := range []string{"/", "/pricing"} {
		obs := designlib.PageObs{V: 1, URL: url, Title: "Shop"}
		require.NoError(t, obs.Validate())
		store.Add(obs, time.Now())
	}
	require.NoError(t, store.Save())
	socket := shortDemoSock(t)
	daemon.NewForTest(t, daemon.DaemonConfig{SocketPath: socket, MaxClients: 10, WriteTimeout: 5 * time.Second,
		DesignLibrary: licensed, WholeSite: func() bool { return true }, Advanced: func() bool { return true }})
	client = daemonclient.NewClient(daemonclient.WithSocketPath(socket))
	require.NoError(t, client.Connect())
	t.Cleanup(func() { _ = client.Close() })
	_, err = client.SessionRegister("saved", "-", project, "test", nil)
	require.NoError(t, err)
	dt = NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: socket}, "")
	t.Cleanup(func() { _ = dt.Close() })
	return project, client, dt
}

// said is all a client may show of a result: its text, or the structured output
// when it has none.
func said(t *testing.T, res *mcp.CallToolResult, out any) string {
	t.Helper()
	if res != nil {
		return resultText(res)
	}
	raw, err := json.Marshal(out)
	require.NoError(t, err)
	return string(raw)
}

// With an ended license, answers about the free store say that the library is
// there, why it is not shown, and what reads it.
func TestDesignLibraryTool_NamesTheSavedLibrary(t *testing.T) {
	_, _, dt := paidLibraryProject(t, func() bool { return false })
	handler := makeDesignLibraryHandler(managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapComponentExtract, license.CapWholeSite), dt)
	for _, in := range []DesignLibraryInput{{Action: "status"}, {Action: "states"}, {Action: "states", Family: "button"}, {Action: "recheck", Finding: "some-id"}} {
		res, out, err := handler(t.Context(), nil, in)
		require.NoError(t, err)
		got := said(t, res, out)
		for _, want := range []string{"your saved library (2 pages)", "summary", "export", "expired more than 14 days ago"} {
			require.Contains(t, got, want, "%+v", in)
		}
	}
	// With the license nothing of the kind is said.
	_, _, dt = paidLibraryProject(t, func() bool { return true })
	res, out, err := makeDesignLibraryHandler(managerWith(t, time.Now().Add(100*24*time.Hour), license.CapComponentExtract), dt)(t.Context(), nil, DesignLibraryInput{Action: "status"})
	require.NoError(t, err)
	require.NotContains(t, said(t, res, out), "saved library")
	require.EqualValues(t, 2, out.Result["pages"])
}

// The license ends while the tool waits for a crawl it started. The answer names
// the library, and the crawl's own error when it failed.
// It starts a real Chrome, which can take over 5 s the first time on a machine.
func TestDesignLibraryTool_LicenseEndsDuringTheWait(t *testing.T) {
	t.Run("the crawl runs", func(t *testing.T) { licenseEndsDuringTheWait(t, false) })
	t.Run("the crawl fails", func(t *testing.T) { licenseEndsDuringTheWait(t, true) })
}

func licenseEndsDuringTheWait(t *testing.T, fails bool) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	priv, pub, err := license.GenerateKeypair()
	require.NoError(t, err)
	key, err := lk.PublicKeyFromB32String(pub)
	require.NoError(t, err)
	t.Cleanup(license.SetVerifyKeyForTest(key))
	blob, err := license.Mint(priv, &license.Payload{Email: "a@example.com", Plan: "team", IssuedAt: time.Now().Add(-time.Hour), Expiry: time.Now().Add(100 * 24 * time.Hour),
		Capabilities: []string{string(license.CapComponentExtract), string(license.CapWholeSite)}})
	require.NoError(t, err)
	require.NoError(t, license.Save(blob))

	// The daemon allows the crawl, and the license is gone right after.
	var licensed, endNext atomic.Bool
	licensed.Store(true)
	project, client, dt := paidLibraryProject(t, func() bool {
		ok := licensed.Load()
		if ok && endNext.Swap(false) {
			if err := license.Remove(); err != nil {
				t.Error(err)
			}
			licensed.Store(false)
		}
		return ok
	})
	site := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(site.Close)
	_, err = client.ProxyStart("px", site.URL, 0, 0, project)
	require.NoError(t, err)
	prev := designLibraryPoll
	designLibraryPoll = 20 * time.Millisecond
	t.Cleanup(func() { designLibraryPoll = prev })

	if fails { // no place for the browser's profile
		t.Setenv("TMPDIR", filepath.Join(project, "missing"))
		t.Setenv("TMP", filepath.Join(project, "missing"))
	}
	endNext.Store(true)
	res, out, err := makeDesignLibraryHandler(license.NewManager(), dt)(t.Context(), nil, DesignLibraryInput{Action: "crawl", Wait: new(60)})
	require.NoError(t, err)
	require.False(t, licensed.Load(), "premise broken: the license did not end")
	got := said(t, res, out)
	for _, want := range []string{"your saved library (", "no license installed", "export"} {
		require.Contains(t, got, want)
	}
	if fails {
		require.Contains(t, got, "design_library crawl failed: ")
		require.Contains(t, got, filepath.Join(project, "missing"), "the crawl's own error")
	}
}

// A notice that comes once a day is in the text of every failure too.
func TestProGate_FailuresCarryTheNoticeInTheirText(t *testing.T) {
	t.Setenv("AGNT_PROJECT_PATH", "")
	_, _, dt := paidLibraryProject(t, func() bool { return true })
	grace := func() *license.Manager {
		return managerWith(t, time.Now().Add(-2*24*time.Hour), license.CapWholeSite, license.CapAdvancedTesting, license.CapComponentExtract)
	}
	type answer struct {
		res     *mcp.CallToolResult
		warning string
	}
	answers := map[string]answer{}
	r, ro, _ := newReplaytestHandler(grace(), nil).handle(t.Context(), ReplaytestInput{Action: "record", Name: "x", ProxyID: "px"})
	answers["replaytest without a directory"] = answer{r, ro.LicenseWarning}
	d, do, _ := makeDesignLibraryHandler(grace(), dt)(t.Context(), nil, DesignLibraryInput{Action: "crawl"})
	answers["design_library without a proxy"] = answer{d, do.LicenseWarning}
	m, mo, _ := makeMocksHandler(grace(), dt)(t.Context(), nil, MocksInput{Action: "run", ID: "webhook-duplicate"})
	answers["mocks without a mocks block"] = answer{m, mo.LicenseWarning}
	c, co, _ := makeCrawlHandler(grace(), dt)(t.Context(), nil, CrawlInput{Action: "verify", ProxyID: "missing"})
	answers["crawl of a proxy that is not there"] = answer{c, co.LicenseWarning}
	for name, a := range answers {
		t.Run(name, func(t *testing.T) {
			require.NotNil(t, a.res)
			require.True(t, a.res.IsError)
			require.Contains(t, a.warning, "expired")
			require.Equal(t, 1, strings.Count(resultText(a.res), "License: "), resultText(a.res))
		})
	}
}
