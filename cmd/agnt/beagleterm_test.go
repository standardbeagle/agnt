package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/standardbeagle/go-cli-server/script"

	"github.com/standardbeagle/agnt/internal/beagleterm"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/overlay"
)

func TestBeagleOptionsFromConfig(t *testing.T) {
	if got, want := beagleOptionsFromConfig(nil), (beagleterm.Options{BrowserPanel: true, Activity: true, Notify: true}); got != want {
		t.Fatalf("defaults = %+v, want %+v", got, want)
	}
	cfg, err := config.ParseAgntConfig("beagleterm {\n    browser-panel false\n    activity false\n    notify false\n    mailbox \"lead\"\n    process-panes true\n}\n")
	if err != nil {
		t.Fatal(err)
	}
	want := beagleterm.Options{Mailbox: "lead", ProcessPanes: true}
	if got := beagleOptionsFromConfig(cfg.BeagleTerm); got != want {
		t.Fatalf("options = %+v, want %+v", got, want)
	}
}

func TestBeagleProxyURLs(t *testing.T) {
	proj := "/work/app"
	list := map[string]interface{}{"proxies": []interface{}{
		map[string]interface{}{"id": script.MakeProcessID(proj, "api"), "url": "http://127.0.0.1:4001"},
		map[string]interface{}{"id": script.MakeProcessID(proj, "web"), "url": "http://127.0.0.1:4000"},
		map[string]interface{}{"id": script.MakeProcessID("/other", "web"), "url": "http://127.0.0.1:9999"},
		map[string]interface{}{"id": script.MakeProcessID(proj, "nourl")},
	}}
	got := beagleProxyURLs(list, proj, []string{"web", "missing", "nourl", "api"})
	want := []string{"http://127.0.0.1:4000", "http://127.0.0.1:4001"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if got := beagleProxyURLs(nil, proj, []string{"web"}); got != nil {
		t.Fatalf("nil list must give no URLs, got %v", got)
	}
}

func TestBeagleProcessPaneArgv(t *testing.T) {
	got := beagleProcessPaneArgv("/bin/agnt", "/tmp/d.sock", "app-1234:web")
	want := []string{"/bin/agnt", "--socket", "/tmp/d.sock", "monitor", "--types", "process", "--process", "app-1234:web"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// TestNewBeagleBridge_Modes covers the enabled setting: off never detects,
// auto stays quiet outside BeagleTerm, on says why it is unavailable, and a
// BeagleTerm terminal without beaglectl is reported in every mode but off.
func TestNewBeagleBridge_Modes(t *testing.T) {
	cases := []struct {
		name       string
		kdl        string
		detected   bool
		detectErr  bool
		wantBridge bool
		wantNotice string
	}{
		{name: "auto outside", kdl: "", wantNotice: ""},
		{name: "auto inside", kdl: "", detected: true, wantBridge: true},
		{name: "on outside", kdl: "beagleterm {\n    enabled true\n}\n", wantNotice: "not a BeagleTerm terminal"},
		{name: "off inside", kdl: "beagleterm {\n    enabled false\n}\n", detected: true},
		{name: "auto, no beaglectl", kdl: "", detectErr: true, wantNotice: "beaglectl was not found"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.kdl != "" {
				if err := os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(tc.kdl), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			getenv := func(k string) string {
				switch {
				case k == beagleterm.EnvProcessID && (tc.detected || tc.detectErr):
					return "p1"
				}
				return ""
			}
			look := func(n string) (string, error) {
				if tc.detected && n == "beaglectl" {
					return "/fake/beaglectl", nil
				}
				return "", os.ErrNotExist
			}
			detectCalls := 0
			prev := beagleDetect
			beagleDetect = func() (beagleterm.Info, bool, error) {
				detectCalls++
				return beagleterm.Detect(getenv, look)
			}
			t.Cleanup(func() { beagleDetect = prev })

			var mu sync.Mutex
			var notes []string
			restore := setUserNotifier(overlay.NotifierFunc(func(n overlay.Notification) {
				mu.Lock()
				notes = append(notes, n.Text)
				mu.Unlock()
			}))
			defer restore()

			b := newBeagleBridge(dir)
			if (b != nil) != tc.wantBridge {
				t.Fatalf("bridge = %v, want bridge %v", b, tc.wantBridge)
			}
			closeBeagleBridge(b)
			if strings.Contains(tc.kdl, "enabled false") && detectCalls != 0 {
				t.Fatal("enabled false must not even detect")
			}
			mu.Lock()
			defer mu.Unlock()
			joined := strings.Join(notes, "\n")
			if tc.wantNotice == "" && joined != "" {
				t.Fatalf("unexpected notice: %q", joined)
			}
			if tc.wantNotice != "" && !strings.Contains(joined, tc.wantNotice) {
				t.Fatalf("notices %q do not mention %q", joined, tc.wantNotice)
			}
		})
	}
}
