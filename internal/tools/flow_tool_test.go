package tools

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
)

type fakeFlowClient struct {
	started  []string
	rec      *proxy.FlowRecording
	logs     []proxy.LogEntry
	logCalls int
}

func (f *fakeFlowClient) ProxyFlowStart(id, name string) (map[string]interface{}, error) {
	f.started = append(f.started, id+"/"+name)
	return map[string]interface{}{"success": true}, nil
}
func (f *fakeFlowClient) ProxyFlowStop(string) (*proxy.FlowRecording, error) { return f.rec, nil }
func (f *fakeFlowClient) ProxyFlowStatus(string) (map[string]interface{}, error) {
	return map[string]interface{}{"recording": false}, nil
}
func (f *fakeFlowClient) ProxyLogQueryFull(string, protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error) {
	f.logCalls++
	return f.logs, int64(len(f.logs)), 0, nil
}

// flowHandlerFor builds a handler whose licence grants caps (none: no licence).
func flowHandlerFor(fc *fakeFlowClient, caps ...license.Capability) *flowHandler {
	st := license.Status{State: license.StateMissing}
	if len(caps) > 0 {
		p := &license.Payload{Email: "test@example.com", IssuedAt: time.Now(), Expiry: time.Now().Add(24 * time.Hour)}
		for _, c := range caps {
			p.Capabilities = append(p.Capabilities, string(c))
		}
		st = license.Evaluate(p, time.Now())
	}
	return &flowHandler{lic: license.NewManagerForTest(st), clientFn: func() (flowClient, error) { return fc, nil }}
}

// Unlicensed: every gated action refuses before reaching the daemon; list is free.
func TestFlowTool_UnlicensedRefusesGatedActions(t *testing.T) {
	fc := &fakeFlowClient{}
	refuseAll(t, flowHandlerFor(fc), fc)
	// A Pro licence without whole_site (replaytest's capability only) is refused too.
	refuseAll(t, flowHandlerFor(fc, license.CapAdvancedTesting), fc)
}

func refuseAll(t *testing.T, h *flowHandler, fc *fakeFlowClient) {
	t.Helper()
	for _, action := range []string{"start", "status"} {
		res, _, _ := h.handle(context.Background(), FlowInput{Action: action, ProxyID: "dev", Name: "x", Before: "a", After: "b", Directory: t.TempDir()})
		if res == nil || !res.IsError || !strings.Contains(resultText(res), "part of agnt Pro (whole_site)") {
			t.Fatalf("%s: want licence refusal, got %+v", action, res)
		}
	}
	if len(fc.started) != 0 {
		t.Fatalf("unlicensed start reached the daemon: %v", fc.started)
	}
	res, out, _ := h.handle(context.Background(), FlowInput{Action: "list", Directory: t.TempDir()})
	if res != nil && res.IsError {
		t.Fatalf("list refused: %s", resultText(res))
	}
	if out.Summary != "no saved flow recordings" {
		t.Fatalf("list: %q", out.Summary)
	}
}

// Licensed: start reaches the daemon; stop saves, analyses and folds in the
// page's render storms; report and compare read the store.
func TestFlowTool_LicensedRecordsAndReports(t *testing.T) {
	dir := t.TempDir()
	t0 := time.Now()
	body := `{"user":"ann","plan":"pro"}`
	mk := func(name string, n int) *proxy.FlowRecording {
		r := &proxy.FlowRecording{Name: name, Start: t0}
		r.Calls = append(r.Calls, proxy.FlowCall{Kind: proxy.FlowKindNavigation, URL: "/a", Start: t0})
		for i := 0; i < n; i++ {
			r.Calls = append(r.Calls, proxy.FlowCall{Seq: i + 1, Kind: proxy.FlowKindCall, Method: "GET", URL: "/api/me", Page: "/a",
				Start: t0.Add(time.Duration(i+1) * 50 * time.Millisecond), Duration: 10 * time.Millisecond, Status: 200, Body: body, Size: int64(len(body))})
		}
		return r
	}
	fc := &fakeFlowClient{rec: mk("before", 3), logs: []proxy.LogEntry{{
		Type: proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "debug", URL: "/a", Data: map[string]interface{}{
			"data": map[string]interface{}{"kind": "react_render_storm", "component": "Row", "renders": float64(40), "window_ms": float64(1000), "unchanged_props": float64(39), "unstable_props": []interface{}{"onPick"}},
		}},
	}}}
	h := flowHandlerFor(fc, license.CapWholeSite)

	if res, _, _ := h.handle(context.Background(), FlowInput{Action: "start", ProxyID: "dev", Name: "before", Directory: dir}); res != nil && res.IsError {
		t.Fatalf("start: %s", resultText(res))
	}
	if len(fc.started) != 1 || fc.started[0] != "dev/before" {
		t.Fatalf("started: %v", fc.started)
	}
	res, out, _ := h.handle(context.Background(), FlowInput{Action: "stop", ProxyID: "dev", Directory: dir})
	if res != nil && res.IsError {
		t.Fatalf("stop: %s", resultText(res))
	}
	for _, want := range []string{"Duplicate call: GET /api/me ×3", "React render storm: <Row> ×40", "onPick", "saved: "} {
		if !strings.Contains(out.Summary, want) {
			t.Fatalf("stop summary lacks %q:\n%s", want, out.Summary)
		}
	}

	fc.rec, fc.logs = mk("after", 1), nil
	_, _, _ = h.handle(context.Background(), FlowInput{Action: "stop", ProxyID: "dev", Directory: dir})
	_, out, _ = h.handle(context.Background(), FlowInput{Action: "compare", Before: "before", After: "after", Directory: dir})
	for _, want := range []string{"API calls: 3 → 1", "[fixed] Duplicate call", "[fixed] React render storm"} {
		if !strings.Contains(out.Summary, want) {
			t.Fatalf("compare lacks %q:\n%s", want, out.Summary)
		}
	}
	names, _ := flowhistory.List(dir)
	if strings.Join(names, ",") != "after,before" {
		t.Fatalf("names: %v", names)
	}
}

// A recording running when the license ends is still saved and reported.
func TestFlowTool_StopSavesAfterTheLicenseEnds(t *testing.T) {
	for name, after := range map[string]*license.Manager{
		"expired": managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapWholeSite),
		"removed": license.NewManagerForTest(license.Status{State: license.StateMissing}),
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			t0 := time.Now()
			fc := &fakeFlowClient{rec: &proxy.FlowRecording{Name: "checkout", Start: t0, Calls: []proxy.FlowCall{
				{Kind: proxy.FlowKindNavigation, URL: "/cart", Start: t0},
				{Seq: 1, Kind: proxy.FlowKindCall, Method: "GET", URL: "/api/cart", Page: "/cart", Start: t0, Status: 200, Body: "{}", Size: 2},
			}}}
			h := flowHandlerFor(fc, license.CapWholeSite)
			if res, _, _ := h.handle(context.Background(), FlowInput{Action: "start", ProxyID: "dev", Name: "checkout", Directory: dir}); res != nil && res.IsError {
				t.Fatalf("start: %s", resultText(res))
			}
			h.lic = after
			res, out, _ := h.handle(context.Background(), FlowInput{Action: "stop", ProxyID: "dev", Directory: dir})
			if res != nil && res.IsError {
				t.Fatalf("stop refused: %s", resultText(res))
			}
			if out.Path == "" || !strings.Contains(out.Summary, "1 API call(s)") {
				t.Fatalf("stop reported nothing: %+v", out)
			}
			// What was recorded stays readable.
			for _, in := range []FlowInput{{Action: "report", Name: "checkout"}, {Action: "compare", Before: "checkout", After: "checkout"}} {
				in.Directory = dir
				res, out, _ := h.handle(context.Background(), in)
				if res != nil && res.IsError || out.Summary == "" {
					t.Fatalf("%s refused: %+v", in.Action, res)
				}
			}
			saved, err := flowhistory.Load(dir, "checkout")
			if err != nil || len(saved.Recording.Calls) != 2 {
				t.Fatalf("saved recording: %+v, %v", saved, err)
			}
		})
	}
}

// realFlowClient records on a real proxy, which lets go of a recording when it
// is stopped.
type realFlowClient struct{ ps *proxy.ProxyServer }

func (c realFlowClient) ProxyFlowStart(_, name string) (map[string]interface{}, error) {
	return nil, c.ps.StartFlow(name)
}
func (c realFlowClient) ProxyFlowStop(string) (*proxy.FlowRecording, error) { return c.ps.StopFlow() }
func (c realFlowClient) ProxyFlowStatus(string) (map[string]interface{}, error) {
	st := c.ps.FlowStatus()
	if st == nil {
		return map[string]interface{}{"recording": false, "status": nil}, nil
	}
	return map[string]interface{}{"recording": true, "status": map[string]interface{}{"name": st.Name, "calls": st.Calls}}, nil
}
func (c realFlowClient) ProxyLogQueryFull(string, protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error) {
	return nil, 0, 0, nil
}

// A recording that could not be saved is not lost: the next stop saves it, here
// or elsewhere, and no new recording starts over it.
func TestFlowTool_AFailedSaveKeepsTheRecording(t *testing.T) {
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "0123abcd:dev:localhost-3000", TargetURL: "http://127.0.0.1:1", ListenPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	projectA, projectB := t.TempDir(), t.TempDir()
	t.Setenv("AGNT_PROJECT_PATH", projectA)
	h := flowHandlerFor(nil, license.CapWholeSite)
	h.clientFn = func() (flowClient, error) { return realFlowClient{ps}, nil }
	blocked, dir := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(blocked, ".agnt"), nil, 0o600); err != nil { // a file in the directory's place
		t.Fatal(err)
	}
	call := func(in FlowInput) (string, bool) {
		if in.ProxyID == "" {
			in.ProxyID = "dev"
		}
		res, out, _ := h.handle(context.Background(), in)
		if res != nil && res.IsError {
			return resultText(res), false
		}
		return out.Summary, true
	}
	if msg, ok := call(FlowInput{Action: "start", Name: "checkout", Directory: blocked}); !ok {
		t.Fatal(msg)
	}
	for range 2 {
		if msg, ok := call(FlowInput{Action: "stop", Directory: blocked}); ok || !strings.Contains(msg, "The recording is kept") {
			t.Fatalf("stop: %v %s", ok, msg)
		}
	}
	if msg, ok := call(FlowInput{Action: "start", Name: "next", Directory: dir}); ok || !strings.Contains(msg, `"checkout"`) {
		t.Fatalf("start over an unsaved recording: %v %s", ok, msg)
	}
	if msg, ok := call(FlowInput{Action: "status"}); !ok || !strings.Contains(msg, `"checkout", is not saved yet`) {
		t.Fatalf("status: %v %s", ok, msg)
	}
	// A proxy of the same short name in another project is another proxy.
	t.Setenv("AGNT_PROJECT_PATH", projectB)
	if msg, _ := call(FlowInput{Action: "status"}); strings.Contains(msg, "checkout") {
		t.Fatalf("another project's recording: %s", msg)
	}
	t.Setenv("AGNT_PROJECT_PATH", projectA)
	// Another agent records on the proxy meanwhile. The retry, typed with the
	// full id this time, saves the old recording, says so, and leaves the new one.
	if err := ps.StartFlow("newer"); err != nil {
		t.Fatal(err)
	}
	msg, ok := call(FlowInput{Action: "stop", Directory: dir, ProxyID: "0123abcd:dev:localhost-3000"})
	if !ok || !strings.Contains(msg, `Saved the earlier recording "checkout"`) || !strings.Contains(msg, `"newer" is still running`) {
		t.Fatalf("retry: %v %s", ok, msg)
	}
	if msg, ok := call(FlowInput{Action: "stop", Directory: dir}); !ok || strings.Contains(msg, "earlier recording") {
		t.Fatalf("the newer one: %v %s", ok, msg)
	}
	if _, err := flowhistory.Load(dir, "newer"); err != nil {
		t.Fatal(err)
	}
	if _, err := flowhistory.Load(dir, "checkout"); err != nil {
		t.Fatal(err)
	}
	if msg, ok := call(FlowInput{Action: "start", Name: "next", Directory: dir}); !ok {
		t.Fatal(msg)
	}
}

// Two stops at once share one kept recording: one saves it, and the other,
// aimed at a directory it cannot use, does not bring it back.
func TestFlowTool_TwoStopsAtOnceSaveAKeptRecordingOnce(t *testing.T) {
	t.Setenv("AGNT_PROJECT_PATH", t.TempDir())
	dir, blocked := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(blocked, ".agnt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	h := flowHandlerFor(&fakeFlowClient{}, license.CapWholeSite)
	stop := func(d string) {
		_, _, _ = h.handle(context.Background(), FlowInput{Action: "stop", ProxyID: "dev", Directory: d})
	}
	second := make(chan struct{})
	var entered atomic.Bool
	h.clientFn = func() (flowClient, error) {
		// The first stop has found the recording and not saved it. The second gets
		// its chance here; it cannot finish while stops take turns.
		if entered.CompareAndSwap(false, true) {
			go func() {
				defer close(second)
				stop(dir)
			}()
			select {
			case <-second:
			case <-time.After(time.Second):
			}
		}
		return nil, errors.New("daemon gone")
	}
	rec := &proxy.FlowRecording{Name: "checkout", ProxyID: "dev", Start: time.Now()}
	h.unsaved = []unsavedFlow{{project: getProjectPath(), proxyID: "dev", saved: &flowhistory.Saved{Recording: rec}}}

	stop(blocked)
	select {
	case <-second:
	case <-time.After(30 * time.Second):
		t.Fatal("the second stop never ended")
	}
	if _, err := flowhistory.Load(dir, "checkout"); err != nil {
		t.Fatal(err)
	}
	if len(h.unsaved) != 0 {
		t.Fatal("a saved recording is kept as unsaved")
	}
}

// A stop keeps the recording of the same name it replaces, and says so.
func TestFlowTool_StopKeepsTheRecordingItReplaces(t *testing.T) {
	dir := t.TempDir()
	full := &proxy.FlowRecording{Name: "checkout", Calls: []proxy.FlowCall{{Kind: proxy.FlowKindNavigation, URL: "/cart"}}}
	fc := &fakeFlowClient{rec: full}
	h := flowHandlerFor(fc, license.CapWholeSite)
	stop := func() string {
		t.Helper()
		res, out, _ := h.handle(context.Background(), FlowInput{Action: "stop", ProxyID: "dev", Directory: dir})
		if res != nil && res.IsError {
			t.Fatal(resultText(res))
		}
		return out.Summary
	}
	if msg := stop(); strings.Contains(msg, "saved before") {
		t.Fatal(msg)
	}
	fc.rec = &proxy.FlowRecording{Name: "checkout"}
	if msg := stop(); !strings.Contains(msg, `"checkout" saved before is kept as "checkout.prev"`) {
		t.Fatal(msg)
	}
	old, err := flowhistory.Load(dir, "checkout.prev")
	if err != nil || len(old.Recording.Calls) != 1 {
		t.Fatalf("the replaced recording: %+v, %v", old, err)
	}
}

func TestFlowTool_StartRejectsBadName(t *testing.T) {
	fc := &fakeFlowClient{}
	h := flowHandlerFor(fc, license.CapWholeSite)
	res, _, _ := h.handle(context.Background(), FlowInput{Action: "start", ProxyID: "dev", Name: "../x", Directory: t.TempDir()})
	if res == nil || !res.IsError || len(fc.started) != 0 {
		t.Fatalf("bad name accepted: %+v %v", res, fc.started)
	}
}

func TestStormsFromLog_SkipsUntrustedAndOtherKinds(t *testing.T) {
	storm := map[string]interface{}{"data": map[string]interface{}{"kind": "react_render_storm", "component": "X", "renders": float64(22),
		"trigger": map[string]interface{}{"kind": "context", "detail": "CartContext", "same_value": true}}}
	got := StormsFromLog([]proxy.LogEntry{
		{Type: proxy.LogTypeCustom, Untrusted: true, Custom: &proxy.CustomLog{Data: storm}},
		{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{Data: map[string]interface{}{"data": map[string]interface{}{"kind": "other"}}}},
		{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{Data: storm}},
	})
	if len(got) != 1 || got[0].Component != "X" || got[0].Renders != 22 ||
		got[0].TriggerKind != "context" || got[0].TriggerDetail != "CartContext" || !got[0].SameValue {
		t.Fatalf("got %+v", got)
	}
}
