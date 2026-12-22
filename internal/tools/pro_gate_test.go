package tools

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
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
