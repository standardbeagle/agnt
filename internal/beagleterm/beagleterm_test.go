package beagleterm

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func lookIn(found ...string) func(string) (string, error) {
	return func(name string) (string, error) {
		for _, f := range found {
			if f == name {
				return "/abs/" + strings.TrimPrefix(name, "/"), nil
			}
		}
		return "", errors.New("not found")
	}
}

func TestDetect(t *testing.T) {
	cases := []struct {
		name    string
		env     map[string]string
		look    []string
		want    bool
		wantErr bool
		wantCtl string
	}{
		{name: "not in beagleterm", env: map[string]string{}, look: []string{"beaglectl"}},
		{name: "beaglectl on PATH", env: map[string]string{EnvProcessID: "p1"}, look: []string{"beaglectl"}, want: true, wantCtl: "/abs/beaglectl"},
		{name: "via BROWSER", env: map[string]string{EnvProcessID: "p1", "BROWSER": "/opt/bt/beaglectl"}, look: []string{"/opt/bt/beaglectl"}, want: true, wantCtl: "/abs/opt/bt/beaglectl"},
		{name: "BROWSER is not beaglectl", env: map[string]string{EnvProcessID: "p1", "BROWSER": "/usr/bin/firefox"}, look: []string{"/usr/bin/firefox"}, wantErr: true},
		{name: "home install", env: map[string]string{EnvProcessID: "p1", "HOME": "/h"}, look: []string{"/h/.beagle-term/" + ctlName()}, want: true, wantCtl: "/abs/h/.beagle-term/" + ctlName()},
		{name: "in beagleterm, no beaglectl", env: map[string]string{EnvProcessID: "p1"}, wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			info, ok, err := Detect(env(tc.env), lookIn(tc.look...))
			if ok != tc.want || (err != nil) != tc.wantErr {
				t.Fatalf("Detect = ok %v err %v; want ok %v err %v", ok, err, tc.want, tc.wantErr)
			}
			if ok && (info.Ctl != tc.wantCtl || info.ProcessID != "p1") {
				t.Fatalf("info = %+v, want ctl %q pid p1", info, tc.wantCtl)
			}
		})
	}
}

type recorder struct {
	mu    sync.Mutex
	calls [][]string
	err   error
	block chan struct{}
}

func (r *recorder) run(ctx context.Context, ctl string, args ...string) ([]byte, error) {
	if r.block != nil {
		select {
		case <-r.block:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, append([]string{ctl}, args...))
	return nil, r.err
}

func (r *recorder) got() [][]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([][]string(nil), r.calls...)
}

func newTestBridge(r *recorder, opts Options, onErr func(string, error)) *Bridge {
	return NewBridge(&Client{Info: Info{ProcessID: "p1", Ctl: "bctl"}, Run: r.run}, opts, onErr)
}

func closeNow(t *testing.T, b *Bridge) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	b.Close(ctx)
}

func TestBridgeCommands(t *testing.T) {
	r := &recorder{}
	b := newTestBridge(r, Options{BrowserPanel: true, Activity: true, Notify: true, Mailbox: "%3", ProcessPanes: true}, nil)
	b.OpenPanel("http://127.0.0.1:12345/")
	b.Activity(true)
	b.Activity(true) // deduplicated
	b.Alert("\n  first line\nsecond", 2)
	b.OpenPane([]string{"agnt", "monitor", "--process", "web dev"})
	closeNow(t, b)

	want := [][]string{
		{"bctl", "open", "--panel", "http://127.0.0.1:12345/"},
		{"bctl", "activity", "report", "--state", "working"},
		{"bctl", "activity", "report", "--notify", "first line", "--notify-title", "agnt: 2 alerts"},
		{"bctl", "msg", "send", "%3", "[agnt] \n  first line\nsecond"},
		{"bctl", "tmux", "split-window", "-d", "agnt monitor --process 'web dev'"},
		{"bctl", "activity", "report", "--state", "idle"}, // Close reports idle
	}
	if got := r.got(); !reflect.DeepEqual(got, want) {
		t.Fatalf("calls:\n got %q\nwant %q", got, want)
	}
}

func TestBridgeOptionsGateEachSurface(t *testing.T) {
	r := &recorder{}
	b := newTestBridge(r, Options{}, nil)
	b.OpenPanel("http://x")
	b.Activity(true)
	b.Alert("boom", 1)
	b.OpenPane([]string{"x"})
	closeNow(t, b)
	if got := r.got(); len(got) != 0 {
		t.Fatalf("disabled bridge made calls: %q", got)
	}
}

func TestBridgeReportsFirstFailurePerKind(t *testing.T) {
	r := &recorder{err: errors.New("no server")}
	var mu sync.Mutex
	kinds := map[string]int{}
	b := newTestBridge(r, Options{BrowserPanel: true, Notify: true}, func(kind string, err error) {
		mu.Lock()
		kinds[kind]++
		mu.Unlock()
	})
	b.OpenPanel("http://a")
	b.OpenPanel("http://b")
	b.Alert("x", 1)
	b.Alert("y", 1)
	closeNow(t, b)
	mu.Lock()
	defer mu.Unlock()
	if kinds["open"] != 1 || kinds["notify"] != 1 {
		t.Fatalf("each failing kind must be reported exactly once, got %v", kinds)
	}
}

func TestBridgeNeverBlocksCaller(t *testing.T) {
	r := &recorder{block: make(chan struct{})}
	var full sync.Once
	fullCh := make(chan struct{})
	b := newTestBridge(r, Options{Notify: true}, func(kind string, err error) {
		if kind == "queue" {
			full.Do(func() { close(fullCh) })
		}
	})
	done := make(chan struct{})
	go func() {
		for i := 0; i < queueDepth*2; i++ {
			b.Alert("x", 1)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Alert blocked while beaglectl hung")
	}
	select {
	case <-fullCh:
	case <-time.After(5 * time.Second):
		t.Fatal("dropping on a full queue was not reported")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	b.Close(ctx) // must return on ctx even with the worker stuck
	close(r.block)
}

func TestShellJoin(t *testing.T) {
	got := ShellJoin([]string{"agnt", "monitor", "--process", "it's", ""})
	want := `agnt monitor --process 'it'\''s' ''`
	if got != want {
		t.Fatalf("ShellJoin = %q, want %q", got, want)
	}
}

func TestSummarize(t *testing.T) {
	if got := Summarize("\n\n  hello world  \nmore", 0); got != "hello world" {
		t.Fatalf("got %q", got)
	}
	if got := Summarize("abcdef", 4); got != "abc…" {
		t.Fatalf("got %q", got)
	}
}

func TestBridgeTextNeverReadsAsFlag(t *testing.T) {
	r := &recorder{}
	b := newTestBridge(r, Options{Notify: true, Mailbox: "lead"}, nil)
	b.Alert("--typed boom", 1)
	closeNow(t, b)
	for _, c := range r.got() {
		for i, a := range c[1:] {
			if strings.HasPrefix(a, "--typed") {
				t.Fatalf("alert text reached beaglectl as flag-shaped arg %d: %q", i, c)
			}
		}
	}
}
