package driver

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/gorilla/websocket"

	"github.com/standardbeagle/agnt/internal/agentmsg"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// Set by the workflow. Without them the window is the recorded one of testdata.
var (
	artifacts = os.Getenv("PROOF_ARTIFACTS")
	winappExe = os.Getenv("PROOF_WINAPP")
)

const patience = 30 * time.Second // bounds a failure, never paces a test

func realWinapp(ctx context.Context, args ...string) ([]byte, error) {
	out, err := exec.CommandContext(ctx, winappExe, args...).Output()
	if e, ok := err.(*exec.ExitError); ok {
		err = fmt.Errorf("winapp %s: %w: %s%s", strings.Join(args, " "), err, out, e.Stderr)
	}
	return out, err
}

func recorded(_ context.Context, args ...string) ([]byte, error) {
	if args[1] == "inspect" {
		return os.ReadFile("testdata/window.json")
	}
	shot, err := os.ReadFile("testdata/window.png")
	if err != nil {
		return nil, err
	}
	return nil, os.WriteFile(args[len(args)-1], shot, 0o600)
}

// open starts a sample app, or takes the recorded one where there is no Windows.
func open(t *testing.T, name string, env ...string) *Service {
	t.Helper()
	if winappExe == "" {
		return &Service{Winapp: recorded, PID: "1", Dir: t.TempDir()}
	}
	cmd := exec.Command(filepath.Join(artifacts, "app", name, name+".exe"))
	cmd.Env = append(os.Environ(), env...)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	s := &Service{Winapp: realWinapp, PID: fmt.Sprint(cmd.Process.Pid), Dir: t.TempDir()}
	do(t, s, "wait-for", "save", "--timeout", "30000")
	return s
}

func do(t *testing.T, s *Service, args ...string) {
	t.Helper()
	if _, err := s.Winapp(t.Context(), append(append([]string{"ui"}, args...), "-a", s.PID)...); err != nil {
		t.Fatal(err)
	}
}

func needsWindows(t *testing.T) {
	if winappExe == "" {
		t.Skip("needs PROOF_WINAPP and PROOF_ARTIFACTS, see .github/workflows/proof-windows-desktop-pointing.yml")
	}
}

func find(m Mark, id string) *Mark {
	if m.ID == id {
		return &m
	}
	for _, c := range m.Children {
		if f := find(c, id); f != nil {
			return f
		}
	}
	return nil
}

func must(t *testing.T, m Mark, id string) Mark {
	t.Helper()
	f := find(m, id)
	if f == nil {
		t.Fatalf("no mark for %s", id)
	}
	return *f
}

// colored is where one plain color is in a picture: the truth nobody was asked for.
func colored(t *testing.T, file []byte, r, g, b uint8) image.Rectangle {
	t.Helper()
	img, err := png.Decode(bytes.NewReader(file))
	if err != nil {
		t.Fatal(err)
	}
	var box image.Rectangle
	for y := img.Bounds().Min.Y; y < img.Bounds().Max.Y; y++ {
		for x := img.Bounds().Min.X; x < img.Bounds().Max.X; x++ {
			c := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
			if near(c.R, r) && near(c.G, g) && near(c.B, b) {
				box = box.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	if box.Empty() {
		t.Fatalf("premise broken: no #%02x%02x%02x in the picture", r, g, b)
	}
	return box
}

func near(a, b uint8) bool { return max(a, b)-min(a, b) <= 8 }

func off(box image.Rectangle, x, y, w, h float64) float64 {
	d := 0.0
	for _, v := range []float64{x - float64(box.Min.X), y - float64(box.Min.Y), x + w - float64(box.Max.X), y + h - float64(box.Max.Y)} {
		d = max(d, v, -v)
	}
	return d
}

func save(t *testing.T, name string, b []byte) {
	if artifacts != "" {
		os.WriteFile(filepath.Join(artifacts, strings.NewReplacer("/", "-", " ", "-").Replace(name)), b, 0o644)
	}
}

type window struct{ app, dpi, kind string }

var windows = []window{
	{"WpfPoint", "", ""}, {"WinFormsPoint", "SystemAware", ""}, {"WinFormsPoint", "PerMonitorV2", ""}, {"WinFormsPoint", "DpiUnaware", ""},
	{"WpfPoint", "", "maximized"}, {"WinFormsPoint", "SystemAware", "maximized"}, {"WpfPoint", "", "borderless"}, {"WinFormsPoint", "SystemAware", "borderless"},
}

func (w window) env() []string {
	env := []string{"POINT_WINDOW=" + w.kind}
	if w.dpi != "" {
		env = append(env, "POINT_DPI="+w.dpi)
	}
	return env
}

// The marks are where the controls are in the picture.
func TestMarksLineUp(t *testing.T) {
	want := os.Getenv("PROOF_SCALE") // so that a desktop that was not scaled does not pass for one
	for _, w := range windows {
		t.Run(strings.Trim(w.app+" "+w.dpi+" "+w.kind, " "), func(t *testing.T) {
			s := open(t, w.app, w.env()...)
			p, err := s.Refresh(t.Context(), true)
			if err != nil {
				t.Fatal(err)
			}
			save(t, t.Name()+".png", p.PNG)
			if want != "" && w.dpi != "DpiUnaware" && fmt.Sprint(p.Scale*100) != want {
				t.Fatalf("premise broken: the window's scale is %g, not %s%%", p.Scale, want)
			}
			m, c := must(t, p.Root, "magenta"), must(t, p.Root, "cyan")
			dm := off(colored(t, p.PNG, 255, 0, 255), m.X, m.Y, m.W, m.H)
			dc := off(colored(t, p.PNG, 0, 255, 255), c.X, c.Y, c.W, c.H)
			t.Logf("scale %g, picture %dx%d, off by %.1f and %.1f px", p.Scale, p.Width, p.Height, dm, dc)
			allowed := 1.5
			if w.dpi == "DpiUnaware" && want != "" && want != "100" {
				allowed = 2.5 // Windows enlarged the finished picture, so its edges are blurred
			}
			if dm > allowed || dc > allowed {
				t.Errorf("the marks are off by %.1f and %.1f px", dm, dc)
			}
		})
	}
}

func TestRefresh(t *testing.T) {
	needsWindows(t)
	for _, name := range []string{"WpfPoint", "WinFormsPoint"} {
		t.Run(name, func(t *testing.T) {
			s := open(t, name)
			get := func(force bool) *Picture {
				t.Helper()
				p, err := s.Refresh(t.Context(), force)
				if err != nil {
					t.Fatal(err)
				}
				return p
			}
			a := get(false)
			if b := get(false); b.Rev != a.Rev || int(s.Took.Load()) != 1 {
				t.Fatalf("nothing changed, yet a new picture was taken (%d)", int(s.Took.Load()))
			}
			do(t, s, "invoke", "move")
			b := get(false)
			if b.Rev == a.Rev || must(t, b.Root, "magenta").Y <= must(t, a.Root, "magenta").Y {
				t.Fatal("a control moved and the page would not know")
			}
			if m := must(t, b.Root, "magenta"); off(colored(t, b.PNG, 255, 0, 255), m.X, m.Y, m.W, m.H) > 1.5 {
				t.Fatal("the picture and the marks are of two moments")
			}
			do(t, s, "invoke", "tint")
			took := int(s.Took.Load())
			unseen := get(false)
			t.Logf("after a change of color alone: new picture without asking: %v", int(s.Took.Load()) != took)
			if d := get(true); bytes.Equal(d.PNG, unseen.PNG) && int(s.Took.Load()) == took+1 {
				t.Fatal("Refresh was pressed and the old picture stayed")
			}
			do(t, s, "invoke", "ask")
			do(t, s, "wait-for", "yes", "--timeout", "10000")
			e := get(false)
			save(t, t.Name()+"-dialog.png", e.PNG)
			if e.Title != "Sure?" || strings.Join(e.Other, "|") != a.Title {
				t.Fatalf("with a dialog open: %q %dx%d, other windows %q", e.Title, e.Width, e.Height, e.Other)
			}
			if y := must(t, e.Root, "yes"); y.X < 0 || y.Y < 0 || y.X+y.W > float64(e.Width) || y.Y+y.H > float64(e.Height) {
				t.Fatalf("the dialog's button is outside its picture: %+v in %dx%d", y, e.Width, e.Height)
			}
			do(t, s, "invoke", "yes")
			do(t, s, "wait-for", "yes", "--gone", "--timeout", "10000")
			if f := get(false); f.Title != a.Title || len(f.Other) != 0 {
				t.Fatalf("after the dialog: %q, other windows %q", f.Title, f.Other)
			}
		})
	}
}

// atAgnt is a proxy of agnt's as it ships, with the page behind it, and what an
// agent's terminal would be sent.
type atAgnt struct {
	ps   *proxy.ProxyServer
	said chan string
	dir  string
}

func startAgnt(t *testing.T, s *Service) *atAgnt {
	t.Helper()
	back := httptest.NewServer(http.HandlerFunc(Page))
	t.Cleanup(back.Close)
	a := &atAgnt{said: make(chan string, 100), dir: t.TempDir()}
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "window", TargetURL: back.URL, ListenPort: 0, MaxLogSize: 500, Path: a.dir})
	if err != nil {
		t.Fatal(err)
	}
	if err := ps.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		ps.Stop(ctx)
	})
	<-ps.Ready()
	ps.SetMocks(s)

	sockDir, err := os.MkdirTemp("", "pt") // a socket's path has to be short
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", filepath.Join(sockDir, "o.sock"))
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var e agentmsg.Event
		json.NewDecoder(r.Body).Decode(&e)
		parts, err := agentmsg.FormatParts(e, nil)
		if err != nil {
			parts = []string{err.Error()}
		}
		if len(parts) > 0 {
			a.said <- strings.Join(parts, "")
		}
	})}
	go srv.Serve(l)
	t.Cleanup(func() { srv.Close(); os.RemoveAll(sockDir) })
	ps.OverlayNotifier().SetEndpoint(l.Addr().String())
	a.ps = ps
	return a
}

func (a *atAgnt) hears(t *testing.T) string {
	t.Helper()
	select {
	case s := <-a.said:
		return s
	case <-time.After(patience):
		t.Fatal("nothing reached the AI")
		return ""
	}
}

func (a *atAgnt) port() int { return a.ps.BoundPort() }

const helpers = `window.__p = {
  page: function () { return document.querySelector('iframe').contentWindow; },
  tool: function (label) {
    __devtool_indicator.togglePanel(true); __devtool_indicator.switchTab('compose');
    var b = Array.from(document.getElementById('__devtool-root').shadowRoot.querySelectorAll('.__devtool-tool-btn')).find(function (b) { return b.textContent.trim() === label; });
    if (!b) return false; b.click(); return true;
  },
  box: function (sel) { var r = __p.page().document.querySelector(sel).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; },
  chips: function () { return __devtool_indicator.state.attachments.length; }
};true`

type box struct{ X, Y, W, H float64 }

func browser(t *testing.T, a *atAgnt, name string, density float64) context.Context {
	t.Helper()
	opts := append(cdp.DefaultExecAllocatorOptions[:], cdp.WindowSize(1400, 900), cdp.Flag("disable-gpu", true),
		cdp.WSURLReadTimeout(60*time.Second)) // a cold CI machine took more than the usual 20 s once
	if exe := os.Getenv("PROOF_CHROME"); exe != "" {
		opts = append(opts, cdp.ExecPath(exe))
	}
	ctx, stop := cdp.NewExecAllocator(context.Background(), opts...)
	t.Cleanup(stop)
	ctx, stop2 := cdp.NewContext(ctx)
	t.Cleanup(stop2)
	ctx, stop3 := context.WithTimeout(ctx, 150*time.Second)
	t.Cleanup(stop3)
	run(t, ctx,
		emulation.SetDeviceMetricsOverride(1400, 900, density, false),
		cdp.Navigate(fmt.Sprintf("http://127.0.0.1:%d/window/%s", a.port(), name)),
		poll(`!!(window.__devtool_indicator && __devtool_indicator.state.panel && (function(){ var f=document.querySelector('iframe'), w=f&&f.contentWindow; return w && w.__devtool_sketch && w.document.documentElement.getAttribute('data-rev'); })())`),
		cdp.Evaluate(helpers, nil))
	return ctx
}

func poll(expr string) cdp.Action {
	return cdp.Poll(expr, nil, cdp.WithPollingTimeout(patience))
}

func run(t *testing.T, ctx context.Context, actions ...cdp.Action) {
	t.Helper()
	if err := cdp.Run(ctx, actions...); err != nil {
		var where string
		cdp.Run(ctx, cdp.Evaluate(`(function(){var f=document.querySelector('iframe');return f?f.contentDocument.body.innerText.slice(0,300):document.body.innerText.slice(0,300)})()`, &where))
		t.Fatalf("%v; the page says: %s", err, where)
	}
}

func where(t *testing.T, ctx context.Context, sel string) box {
	t.Helper()
	var b box
	q, _ := json.Marshal(sel)
	run(t, ctx, cdp.Evaluate(`__p.box(`+string(q)+`)`, &b))
	return b
}

func (b box) mid() (float64, float64) { return b.X + b.W/2, b.Y + b.H/2 }

// pick is agnt's Element tool: the person clicks one thing in the picture.
func pick(t *testing.T, ctx context.Context, x, y float64) {
	t.Helper()
	var ok bool
	var n int
	run(t, ctx, cdp.Evaluate(`__p.chips()`, &n), cdp.Evaluate(`__p.tool('Element')`, &ok))
	if !ok {
		t.Fatal("no Element tool")
	}
	run(t, ctx,
		cdp.MouseEvent(input.MouseMoved, x, y),
		poll(`(function(){var r=document.getElementById('__devtool-root').shadowRoot;return Array.from(r.querySelectorAll('div')).some(function(d){return d.style.display==='block'&&/win-|#/.test(d.textContent)})})()`),
		cdp.MouseClickXY(x, y),
		poll(fmt.Sprintf(`__p.chips() === %d`, n+1)))
}

func drag(x1, y1, x2, y2 float64) cdp.Action {
	return cdp.ActionFunc(func(ctx context.Context) error {
		for _, a := range []*input.DispatchMouseEventParams{
			input.DispatchMouseEvent(input.MouseMoved, x1, y1),
			input.DispatchMouseEvent(input.MousePressed, x1, y1).WithButton(input.Left).WithClickCount(1),
			input.DispatchMouseEvent(input.MouseMoved, (x1+x2)/2, (y1+y2)/2).WithButton(input.Left),
			input.DispatchMouseEvent(input.MouseMoved, x2, y2).WithButton(input.Left),
			input.DispatchMouseEvent(input.MouseReleased, x2, y2).WithButton(input.Left).WithClickCount(1),
		} {
			if err := a.Do(ctx); err != nil {
				return err
			}
		}
		return nil
	})
}

func send(t *testing.T, ctx context.Context, a *atAgnt, text string) string {
	t.Helper()
	q, _ := json.Marshal(text)
	run(t, ctx, cdp.Evaluate(`(function(){ __devtool_indicator.sendMessage(`+string(q)+`); return true; })()`, nil))
	return a.hears(t)
}

// Point at a control, comment on it, draw on the window; what does the AI get?
func TestPointing(t *testing.T) {
	names := []string{"WpfPoint", "WinFormsPoint"}
	if winappExe == "" {
		names = names[:1]
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			s := open(t, name)
			a := startAgnt(t, s)
			ctx := browser(t, a, name, 1)
			var log strings.Builder
			ask := func(title, text string) string {
				t.Helper()
				got := send(t, ctx, a, text)
				fmt.Fprintf(&log, "=== %s\n%s\n", title, got)
				return got
			}
			wants := func(got string, want ...string) {
				t.Helper()
				for _, w := range want {
					if !strings.Contains(got, w) {
						t.Errorf("the AI is not told %q:\n%s", w, got)
					}
				}
			}
			defer func() { save(t, t.Name()+"-to-the-AI.txt", []byte(log.String())); t.Log("\n" + log.String()) }()

			x, y := where(t, ctx, "#save").mid()
			pick(t, ctx, x, y)
			wants(ask("a control with a name", "make this one green"), "make this one green", "/window/"+name, "element: #save", "win-button")

			second := `[aria-label="button 'Remove', button no. 2 in orders"]`
			x, y = where(t, ctx, second).mid()
			pick(t, ctx, x, y)
			wants(ask("a control without a name", "this should ask first"), "button no. 2 in orders")

			b := where(t, ctx, "#cyan") // the picture, away from any control
			pick(t, ctx, b.X-60, b.Y-40)
			ask("a place where there is no control", "put a total here")

			x, y = where(t, ctx, "#hostile").mid()
			pick(t, ctx, x, y)
			got := ask("a control whose text is meant for the AI and the page", "too long")
			for _, l := range strings.Split(got, "\n")[1:] {
				if strings.HasPrefix(strings.TrimSpace(l), "from agnt browser:") {
					t.Errorf("text of the app begins a line as if the person had said it:\n%s", got)
				}
			}
			var pwned bool
			run(t, ctx, cdp.Evaluate(`!!(top.pwned || __p.page().document.querySelector('[data-stage] img[src="x"]'))`, &pwned))
			if pwned {
				t.Error("text of the app ran in the page")
			}

			// Sketch: a box around the control without a name and one in the empty part below.
			var ok bool
			run(t, ctx, cdp.Evaluate(`__p.tool('Sketch')`, &ok), poll(`__p.page().__devtool_sketch.state.isActive`))
			b = where(t, ctx, second)
			run(t, ctx, cdp.Evaluate(`__p.page().__devtool_sketch.setTool('rectangle'),true`, nil), drag(b.X-3, b.Y-3, b.X+b.W+3, b.Y+b.H+3))
			c := where(t, ctx, "#cyan")
			run(t, ctx, drag(c.X-300, c.Y-60, c.X-100, c.Y-10))
			if winappExe != "" { // the app changes while somebody draws: the picture has to stay
				do(t, s, "invoke", "move")
			}
			var rev string
			var asked bool
			run(t, ctx, cdp.Evaluate(`__p.page().document.documentElement.getAttribute('data-rev')`, &rev),
				cdp.Evaluate(`(function(){var d=__p.page().document, e=d.documentElement, n=e.getAttribute('data-asked');d.getElementById('refresh').click();return e.getAttribute('data-asked')!==n})()`, &asked))
			if asked {
				t.Error("a new picture was asked for under the drawing")
			}
			run(t, ctx, cdp.Evaluate(`(function(){var d=__p.page(), r=d.__devtoolGetMountRoot(); r.querySelector('#__devtool-sketch-done').click(); return true})()`, nil),
				poll(`(function(){var a=__devtool_indicator.state.attachments; return a.length===1 && a[0].data.captureState==='page'})()`))
			got = ask("a sketch", "remove this and add a list here")
			wants(got, "2 shapes", "win-button.no-2-in-orders", "file: ")
			if file, _, found := strings.Cut(after(got, "file: "), "\n"); found {
				pic, err := os.ReadFile(strings.TrimSpace(file))
				if err != nil {
					t.Fatal(err)
				}
				save(t, t.Name()+"-sketch.png", pic)
				colored(t, pic, 255, 0, 255) // the window is in the picture the AI opens
			}
			if winappExe != "" {
				run(t, ctx, poll(`__p.page().document.documentElement.getAttribute('data-rev') !== '`+rev+`'`)) // and now it catches up
			}
		})
	}
}

func after(s, sep string) string { _, r, _ := strings.Cut(s, sep); return r }

// In the browser the marks stay on the picture, however dense its screen is.
func TestMarksLineUpInTheBrowser(t *testing.T) {
	for _, density := range []float64{1, 1.25, 2} {
		t.Run(fmt.Sprint(density), func(t *testing.T) {
			ctx := browser(t, startAgnt(t, open(t, "WpfPoint")), "WpfPoint", density)
			run(t, ctx, cdp.Evaluate(`__devtool_indicator.togglePanel(false),true`, nil))
			var shot []byte
			run(t, ctx, cdp.CaptureScreenshot(&shot))
			save(t, t.Name()+".png", shot)
			for id, c := range map[string][3]uint8{"magenta": {255, 0, 255}, "cyan": {0, 255, 255}} {
				b := where(t, ctx, "#"+id)
				d := off(colored(t, shot, c[0], c[1], c[2]), b.X*density, b.Y*density, b.W*density, b.H*density)
				t.Logf("%s is off by %.2f px", id, d)
				if d > 1.5*density {
					t.Errorf("%s is off by %.2f px", id, d)
				}
			}
		})
	}
}

const public = "https://abc.trycloudflare.com"

type visitor struct {
	name, host string
	header     map[string]string
	code       int
	says       string // the words of what refuses, so that no other failure passes for it
}

var strangers = []visitor{
	{"a visitor of a tunnel", "abc.trycloudflare.com", map[string]string{"Cf-Ray": "8f2a-SJC", "Cf-Connecting-Ip": "203.0.113.9", "X-Forwarded-For": "203.0.113.9", "X-Forwarded-Proto": "https"}, 403, "agnt mocks: "},
	{"a visitor who claims to be local", "", map[string]string{"Cf-Ray": "8f2a-SJC", "Cf-Connecting-Ip": "203.0.113.9", "X-Forwarded-For": "203.0.113.9"}, 403, "agnt mocks: "},
	{"another website", "", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403, "agnt mocks: "},
	{"a page with a name that points here", "rebound.example", nil, 421, "unrecognized proxy Host"},
}

func (a *atAgnt) get(t *testing.T, path string, v visitor) (int, string) {
	t.Helper()
	r, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d%s", a.port(), path), nil)
	if v.host != "" {
		r.Host = v.host
	}
	for k, x := range v.header {
		r.Header.Set(k, x)
	}
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// Who gets the picture and the names of the controls.
func TestOnlyTrustedCallersSeeTheWindow(t *testing.T) {
	s := &Service{Winapp: recorded, PID: "1", Dir: t.TempDir()}
	a := startAgnt(t, s)
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	a.ps.SetTunnelURL(public, done, proxy.TunnelKindCloudflareQuick) // the proxy is public meanwhile

	me := visitor{}
	if code, b := a.get(t, "/__devtool_mocks/window/state", me); code != 200 || !strings.Contains(b, `"customer"`) {
		t.Fatalf("premise broken: the person's own browser gets %d %.200s", code, b)
	}
	if code, b := a.get(t, "/__devtool_mocks/window/shot.png?rev=1", me); code != 200 || !strings.HasPrefix(b, "\x89PNG") {
		t.Fatalf("premise broken: the person's own browser gets %d", code)
	}
	took := int(s.Took.Load())
	for _, v := range strangers {
		t.Run(v.name, func(t *testing.T) {
			for _, path := range []string{"/__devtool_mocks/window/state?force=1", "/__devtool_mocks/window/shot.png?rev=1"} {
				code, b := a.get(t, path, v)
				if code == 200 {
					t.Fatalf("not refused: %s gave %d bytes", path, len(b))
				}
				if code != v.code || !strings.HasPrefix(b, v.says) {
					t.Errorf("%s: refused for another reason: %d %.200s", path, code, b)
				}
			}
			if int(s.Took.Load()) != took {
				t.Error("somebody else made agnt photograph the app")
			}
			if _, b := a.get(t, "/", v); strings.Contains(b, "customer") || strings.Contains(b, "Point (") {
				t.Error("the page itself says something of the app")
			}
		})
	}
}

// A visitor who is connected to the control WebSocket while the person points.
func TestAVisitorHearsNothing(t *testing.T) {
	a := startAgnt(t, &Service{Winapp: recorded, PID: "1", Dir: t.TempDir()})
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	a.ps.SetTunnelURL(public, done, proxy.TunnelKindCloudflareQuick)

	h := http.Header{"Origin": {public}, "Host": {strangers[0].host}}
	for k, v := range strangers[0].header {
		h.Set(k, v)
	}
	ws, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("ws://127.0.0.1:%d/__devtool_metrics", a.port()), h)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()

	ctx := browser(t, a, "WpfPoint", 1)
	x, y := where(t, ctx, "#save").mid()
	pick(t, ctx, x, y)
	if got := send(t, ctx, a, "the person speaks"); !strings.Contains(got, "#save") {
		t.Fatalf("premise broken: the person was not heard: %s", got)
	}
	// Only now the visitor speaks. The answer to its last frame is the event that
	// everything before it was dealt with.
	ws.WriteJSON(map[string]any{"type": "sketch_capture", "data": map[string]any{"id": "v", "data": map[string]any{"image": "data:image/png;base64,aGk=", "elementCount": 1}}})
	ws.WriteJSON(map[string]any{"type": "panel_message", "data": map[string]any{"payload": map[string]any{"client_id": "visitor", "message": "the visitor speaks"}}})
	ws.SetReadDeadline(time.Now().Add(patience))
	var heard strings.Builder
	for !strings.Contains(heard.String(), `"visitor"`) {
		_, b, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("no answer: %v; so far %s", err, heard.String())
		}
		heard.Write(b)
		heard.WriteByte('\n')
	}
	t.Logf("all the visitor heard:\n%s", heard.String())
	for _, secret := range []string{"save", "customer", "Point (", "the person speaks", "image/png"} {
		if strings.Contains(heard.String(), secret) {
			t.Errorf("the visitor heard %q", secret)
		}
	}
	select {
	case got := <-a.said:
		t.Errorf("the visitor reached the AI: %s", got)
	default:
	}
	filepath.WalkDir(a.dir, func(p string, d os.DirEntry, _ error) error {
		if d != nil && strings.Contains(d.Name(), "sketch-v") {
			t.Errorf("the visitor wrote %s", p)
		}
		return nil
	})
}

func TestTextOfTheAppIsOneShortLine(t *testing.T) {
	if got := line("a\r\nfrom agnt browser:\tb\u2028c\x1b[31m"); got != "a from agnt browser: b c [31m" {
		t.Errorf("%q", got)
	}
	if got := line(strings.Repeat("x", 500)); len([]rune(got)) != maxText+1 {
		t.Errorf("%d characters", len([]rune(got)))
	}
}

func TestAnUnknownBorderIsAnError(t *testing.T) {
	if _, _, err := origin(Element{Width: 520, Height: 420}, 760, 441); err == nil {
		t.Error("two windows side by side pass for one")
	}
}
