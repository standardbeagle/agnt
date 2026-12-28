package tools

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/uiinventory"
	"github.com/standardbeagle/go-sdk/mcp"
)

type fakeInventoryClient struct {
	dir     string
	started []string
}

func (f *fakeInventoryClient) ProxyInventoryStart(id, name string) error {
	f.started = append(f.started, id+"/"+name)
	return nil
}

func (f *fakeInventoryClient) ProxyInventoryStop(_ string, discard bool) (*uiinventory.Summary, error) {
	if discard {
		return &uiinventory.Summary{Name: "one"}, nil
	}
	raw := json.RawMessage(`{"v":1,"path":"/","width":1280,"items":[
		{"kind":"button","style":{"padding":"8px"},"n":2,"samples":[{"sel":"#a","comp":"Button"}],"comps":{"Button":2}},
		{"kind":"button","style":{"padding":"9px"},"n":1,"samples":[{"sel":"#b","comp":"Cart"}],"comps":{"Cart":1}}]}`)
	name := strings.SplitN(f.started[len(f.started)-1], "/", 2)[1]
	inv, dir, err := uiinventory.Save(f.dir, &proxy.InventoryRecording{Name: name, Origin: "http://localhost:1", Captures: []json.RawMessage{raw}})
	if err != nil {
		return nil, err
	}
	return &uiinventory.Summary{Name: name, Dir: dir, URL: "http://localhost:1/__agnt/inventory/" + name + "/", Headline: inv.Headline()}, nil
}

func (f *fakeInventoryClient) ProxyInventoryStatus(string) (*proxy.InventoryStatusInfo, error) {
	return &proxy.InventoryStatusInfo{Recording: true, Name: "x", Pages: 2, Captures: 3}, nil
}

func inventoryHandlerFor(fc *fakeInventoryClient, caps ...license.Capability) *inventoryHandler {
	st := license.Status{State: license.StateMissing}
	if len(caps) > 0 {
		p := &license.Payload{Email: "test@example.com", IssuedAt: time.Now(), Expiry: time.Now().Add(time.Hour)}
		for _, c := range caps {
			p.Capabilities = append(p.Capabilities, string(c))
		}
		st = license.Evaluate(p, time.Now())
	}
	return &inventoryHandler{lic: license.NewManagerForTest(st), clientFn: func() (inventoryClient, error) { return fc, nil }}
}

// Registration generates the schemas, and panics on a type it cannot describe:
// that would take the whole MCP server down at startup.
func TestInventoryTool_Registers(t *testing.T) {
	RegisterInventoryTool(mcp.NewServer(&mcp.Implementation{Name: "t", Version: "1"}, nil), nil, nil)
}

func TestInventoryTool_UnlicensedRefusesGatedActions(t *testing.T) {
	for _, caps := range [][]license.Capability{nil, {license.CapAdvancedTesting}} {
		fc := &fakeInventoryClient{dir: t.TempDir()}
		h := inventoryHandlerFor(fc, caps...)
		for _, action := range []string{"start", "status"} {
			res, _, _ := h.handle(InventoryInput{Action: action, ProxyID: "dev", Name: "x", Before: "a", After: "b", Directory: fc.dir})
			if res == nil || !res.IsError || !strings.Contains(resultText(res), "Pro license (whole_site)") {
				t.Fatalf("%s: want licence refusal, got %+v", action, res)
			}
		}
		if len(fc.started) != 0 {
			t.Fatalf("unlicensed start reached the daemon: %v", fc.started)
		}
		if res, out, _ := h.handle(InventoryInput{Action: "list", Directory: fc.dir}); res != nil || out.Summary != "no saved UI inventories" {
			t.Fatalf("list is free: %+v %q", res, out.Summary)
		}
	}
}

// A licence that ends mid-recording strands nothing, and what it made stays readable.
func TestInventoryTool_StopAndReadingNeedNoLicence(t *testing.T) {
	fc := &fakeInventoryClient{dir: t.TempDir(), started: []string{"dev/one"}}
	h := inventoryHandlerFor(fc)
	for _, in := range []InventoryInput{
		{Action: "stop", ProxyID: "dev"},
		{Action: "stop", ProxyID: "dev", Discard: true},
		{Action: "show", Name: "one"},
		{Action: "compare", Before: "one", After: "one"},
	} {
		in.Directory = fc.dir
		if res, _, err := h.handle(in); err != nil || (res != nil && res.IsError) {
			t.Fatalf("%s without a licence: %v %s", in.Action, err, resultText(res))
		}
	}
}

func TestInventoryTool_RecordShowCompare(t *testing.T) {
	fc := &fakeInventoryClient{dir: t.TempDir()}
	h := inventoryHandlerFor(fc, license.CapWholeSite)
	do := func(in InventoryInput) InventoryOutput {
		t.Helper()
		in.Directory = fc.dir
		res, out, err := h.handle(in)
		if err != nil || (res != nil && res.IsError) {
			t.Fatalf("%s: %v %s", in.Action, err, resultText(res))
		}
		return out
	}
	want := func(out InventoryOutput, texts ...string) {
		t.Helper()
		for _, s := range texts {
			if !strings.Contains(out.Summary, s) {
				t.Fatalf("missing %q in:\n%s", s, out.Summary)
			}
		}
	}
	do(InventoryInput{Action: "start", ProxyID: "dev", Name: "one"})
	want(do(InventoryInput{Action: "status", ProxyID: "dev"}), "2 page(s), 3 measurement(s)")
	want(do(InventoryInput{Action: "stop", ProxyID: "dev"}), "catalogue: http://localhost:1/__agnt/inventory/one/", "2 button styles, 1 used once", "differ only in padding: 8px or 9px")
	want(do(InventoryInput{Action: "show", Name: "one", What: "Button 2"}), "drawn by Cart", "#b")
	want(do(InventoryInput{Action: "show", Name: "one", What: "cart"}), "Cart", "padding: 9px")
	do(InventoryInput{Action: "start", ProxyID: "dev", Name: "two"})
	do(InventoryInput{Action: "stop", ProxyID: "dev"})
	out := do(InventoryInput{Action: "compare", Before: "one", After: "two", Raw: true})
	want(out, "button styles: 2 → 2", "[unchanged]")
	if out.Comparison == nil {
		t.Fatal("raw compare has no data")
	}
	if res, _, _ := h.handle(InventoryInput{Action: "show", Name: "one", What: "nope", Directory: fc.dir}); res == nil || !res.IsError {
		t.Fatal("show of an unknown thing must fail")
	}
}

// The tool is for audits the user asked for; its text must say so.
func TestInventoryToolDescriptionIsOnRequestOnly(t *testing.T) {
	if !strings.Contains(inventoryToolDescription, "ONLY when the user asks") {
		t.Fatal("description no longer limits the tool to a request by the user")
	}
}
