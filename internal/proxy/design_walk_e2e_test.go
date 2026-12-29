//go:build chromee2e

package proxy

// Recording a design library in a real Chrome: a small synthetic app with known
// answers, part of it behind a sign-in, is walked through a real proxy, and the
// saved library must hold exactly those answers. jsdom covers the reading
// rules; only a browser has layout, drawn fonts and long tasks.

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// plantedFont builds a TrueType font whose every ASCII character is one wide
// box, so "did this font render" has an answer that no installed font changes.
func plantedFont() []byte {
	be := func(vs ...any) []byte {
		var b bytes.Buffer
		for _, v := range vs {
			_ = binary.Write(&b, binary.BigEndian, v)
		}
		return b.Bytes()
	}
	box := be(int16(1), int16(50), int16(0), int16(850), int16(700), uint16(3), uint16(0), [4]byte{1, 1, 1, 1},
		int16(50), int16(800), int16(0), int16(-800), int16(0), int16(0), int16(700), int16(0))
	cmap := be(uint16(0), uint16(1), uint16(3), uint16(1), uint32(12),
		uint16(4), uint16(32), uint16(0), uint16(4), uint16(4), uint16(1), uint16(0),
		uint16(0x7e), uint16(0xffff), uint16(0), uint16(0x20), uint16(0xffff), uint16(0), uint16(1), uint16(4), uint16(0))
	// Segment 1 uses a glyph array: every code in 0x20-0x7e is glyph 1.
	for range 0x7e - 0x20 + 1 {
		cmap = append(cmap, 0, 1)
	}
	binary.BigEndian.PutUint16(cmap[14:], uint16(len(cmap)-12))
	var names, strs []byte
	for i, s := range []string{"Planted Sans", "Regular", "planted", "Planted Sans", "1", "PlantedSans"} {
		id := []uint16{1, 2, 3, 4, 5, 6}[i]
		u := be([]uint16(widened(s)))
		names = append(names, be(uint16(3), uint16(1), uint16(0x409), id, uint16(len(u)), uint16(len(strs)))...)
		strs = append(strs, u...)
	}
	tables := []struct {
		tag  string
		data []byte
	}{
		{"OS/2", be(uint16(4), int16(900), uint16(400), uint16(5), uint16(0), [10]int16{650, 700, 0, 140, 650, 700, 0, 480, 50, 250}, int16(0),
			[10]byte{}, [4]uint32{1}, [4]byte{'T', 'E', 'S', 'T'}, uint16(0x40), uint16(0x20), uint16(0x7e), int16(800), int16(-200), int16(0), uint16(900), uint16(200),
			[2]uint32{1}, int16(500), int16(700), uint16(0), uint16(0x20), uint16(0))},
		{"cmap", cmap},
		{"glyf", append(append([]byte{}, box...), box...)},
		{"head", be(uint32(0x10000), uint32(0x10000), uint32(0), uint32(0x5F0F3CF5), uint16(3), uint16(1000), int64(0), int64(0), int16(50), int16(0), int16(850), int16(700), uint16(0), uint16(8), int16(2), int16(1), int16(0))},
		{"hhea", be(uint32(0x10000), int16(800), int16(-200), int16(0), uint16(900), int16(50), int16(50), int16(850), int16(1), int16(0), [5]int16{}, int16(0), uint16(2))},
		{"hmtx", be(uint16(900), int16(50), uint16(900), int16(50))},
		{"loca", be(uint32(0), uint32(len(box)), uint32(2*len(box)))},
		{"maxp", be(uint32(0x10000), uint16(2), uint16(4), uint16(1), [2]uint16{}, uint16(1), [8]uint16{})},
		{"name", append(append(be(uint16(0), uint16(6), uint16(6+72)), names...), strs...)},
		{"post", be(uint32(0x30000), uint32(0), int16(-100), int16(50), [5]uint32{})},
	}
	dir := be(uint32(0x10000), uint16(len(tables)), uint16(128), uint16(3), uint16(len(tables)*16-128))
	var body []byte
	off := 12 + 16*len(tables)
	for _, t := range tables {
		padded := append([]byte{}, t.data...)
		for len(padded)%4 != 0 {
			padded = append(padded, 0)
		}
		sum := uint32(0)
		for i := 0; i < len(padded); i += 4 {
			sum += binary.BigEndian.Uint32(padded[i:])
		}
		dir = append(dir, be([]byte(t.tag), sum, uint32(off+len(body)), uint32(len(t.data)))...)
		body = append(body, padded...)
	}
	return append(dir, body...)
}

func widened(s string) []uint16 {
	out := make([]uint16, len(s))
	for i := range s {
		out[i] = uint16(s[i])
	}
	return out
}

const walkAppCSS = `body{margin:0;font:16px/24px 'Planted Sans',monospace;color:rgb(20,20,20)}
h1{font:700 32px/40px serif;margin:0}
button,input,a.cta{font:inherit}
button{border:0;color:rgb(255,255,255);padding:8px 14px;cursor:pointer}
.btn{background:rgb(37,99,235);border-radius:8px}.btn:hover{background:rgb(29,78,216)}
.near{background:rgb(37,99,235);border-radius:7px}
.danger{background:rgb(185,28,28);border-radius:0}
.cta{display:inline-block;background:rgb(21,128,61);color:rgb(255,255,255);padding:10px 20px;border-radius:99px;text-decoration:none}
input{border:1px solid rgb(120,120,120);padding:6px 8px;background:rgb(255,255,255)}
.card{width:300px;height:100px;border:1px solid rgb(210,210,210);border-radius:12px;padding:16px}`

// walkApp serves the synthetic app. fixed selects the cleaned-up version.
// /account answers only a browser that has signed in.
func walkApp(t *testing.T, fixed *atomic.Bool) string {
	t.Helper()
	const face = `@font-face{font-family:'Planted Sans';src:url(/planted.ttf)}`
	page := func(w http.ResponseWriter, font bool, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		css := walkAppCSS
		if font {
			css = face + css
		}
		fmt.Fprintf(w, `<!doctype html><title>App of Ann Smith</title><style>%s</style><body>%s</body>`, css, body)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/planted.ttf", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "font/ttf")
		_, _ = w.Write(plantedFont())
	})
	mux.HandleFunc("/{$}", func(w http.ResponseWriter, _ *http.Request) {
		cart := "near"
		if fixed.Load() {
			cart = "btn"
		}
		page(w, true, `<h1>Shop</h1><shop-button><button class="btn" id="buy">Buy</button></shop-button>
			<promo-box><a class="cta" href="/products/7">Offers</a></promo-box><cart-bar><button class="`+cart+`">Cart</button></cart-bar>`)
	})
	mux.HandleFunc("/products/{id}", func(w http.ResponseWriter, _ *http.Request) {
		page(w, true, `<h1>Mug</h1><div class="card"><p>Holds tea</p></div>
			<shop-button><button class="btn">Buy</button></shop-button><shop-button><button class="btn">Save</button></shop-button>`)
	})
	mux.HandleFunc("/checkout", func(w http.ResponseWriter, _ *http.Request) {
		page(w, fixed.Load(), `<h1>Pay</h1><pay-form><input value="field-secret-one"><input type="password" value="field-secret-two">
			<button class="btn">Pay</button></pay-form>`)
	})
	mux.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			http.SetCookie(w, &http.Cookie{Name: "signed-in", Value: "yes", Path: "/", HttpOnly: true})
			http.Redirect(w, r, "/account", http.StatusSeeOther)
			return
		}
		page(w, true, `<h1>Sign in</h1><form method="post"><input name="p" type="password"></form>`)
	})
	mux.HandleFunc("/account", func(w http.ResponseWriter, r *http.Request) {
		if _, err := r.Cookie("signed-in"); err != nil {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		page(w, true, `<h1>You</h1><danger-zone><button class="danger">Close account</button></danger-zone>`)
	})
	mux.HandleFunc("/big", func(w http.ResponseWriter, _ *http.Request) {
		var b strings.Builder
		for i := range 1000 {
			fmt.Fprintf(&b, `<div class="card" style="height:auto"><p>Row %d</p></div>`, i)
		}
		page(w, true, b.String())
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv.URL
}

func walkChrome(t *testing.T) context.Context {
	t.Helper()
	skipIfNoBrowser(t)
	opts := append(append(cdp.DefaultExecAllocatorOptions[:len(cdp.DefaultExecAllocatorOptions):len(cdp.DefaultExecAllocatorOptions)], chromecheck.SandboxOptions()...), cdp.WindowSize(1280, 900))
	alloc, stop := cdp.NewExecAllocator(context.Background(), opts...)
	t.Cleanup(stop)
	ctx, stop2 := cdp.NewContext(alloc)
	t.Cleanup(stop2)
	ctx, stop3 := context.WithTimeout(ctx, 3*time.Minute)
	t.Cleanup(stop3)
	return ctx
}

func walkServer(t *testing.T, target string, mayRecord func() error) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{ID: "walk", TargetURL: target, ListenPort: 0, MaxLogSize: 100, Path: t.TempDir()})
	require.NoError(t, err)
	ps.SetDesignLibrary(&DesignLibraryHooks{Name: "Shop", Project: ps.Path, MayRecord: mayRecord,
		Open:    func() (*designlib.Store, error) { return designlib.Open(ps.Path) },
		Library: func(string) (*designlib.Store, error) { return designlib.Open(ps.Path) }})
	require.NoError(t, ps.Start(context.Background()))
	t.Cleanup(func() { _ = ps.Stop(context.Background()) })
	<-ps.Ready()
	return ps
}

func recordWalk(t *testing.T, ctx context.Context, ps *ProxyServer, name string, paths ...string) *designlib.Summary {
	t.Helper()
	require.NoError(t, ps.StartDesignWalk(name))
	for _, p := range paths {
		before := ps.DesignWalkStatus().Readings
		require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+p)))
		require.Eventually(t, func() bool { return ps.DesignWalkStatus().Readings > before }, 30*time.Second, 50*time.Millisecond, "no reading of %s", p)
	}
	_, err := ps.StopDesignWalk()
	require.NoError(t, err)
	st, err := designlib.OpenSaved(ps.Path, name)
	require.NoError(t, err)
	return st.Summary()
}

func TestE2E_DesignWalkKnownAnswers(t *testing.T) {
	var fixed atomic.Bool
	ps := walkServer(t, walkApp(t, &fixed), func() error { return nil })
	ctx := walkChrome(t)
	content := `(document.querySelector('iframe') || {contentWindow: window}).contentWindow`

	// A person signs in; nothing is being recorded yet.
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+"/login"),
		cdp.Poll(`!!`+content+`.document.querySelector('form')`, nil, cdp.WithPollingTimeout(20*time.Second)),
		cdp.Evaluate(content+`.document.querySelector('form').submit()`, nil),
		cdp.Poll(`!!`+content+`.document.querySelector('.danger')`, nil, cdp.WithPollingTimeout(20*time.Second))))

	pages := []string{"/", "/products/7", "/products/8", "/checkout", "/account"}
	sum := recordWalk(t, ctx, ps, "before", pages...)
	var routes []string
	for _, r := range sum.Routes {
		routes = append(routes, r.Route)
	}
	assert.ElementsMatch(t, []string{"/", "/account", "/checkout", "/products/:id"}, routes, "the page behind the sign-in is among them")

	// Fonts as drawn: the loaded face, serif headings, and the one fallback.
	drawn := map[string][]string{}
	for _, f := range sum.Fonts {
		drawn[f.DrawnText()+" for "+f.Asked] = f.Routes
		assert.Equal(t, f.Fallback != "", f.Drawn == "monospace", "%+v", f)
	}
	assert.Len(t, drawn, 3, "%v", drawn)
	assert.Equal(t, []string{"/checkout"}, drawn["monospace for Planted Sans"], "%v", drawn)
	assert.Contains(t, drawn, "Planted Sans for Planted Sans")
	assert.Contains(t, drawn, "serif for serif")

	type use struct {
		uses   int
		owners string
	}
	buttons := map[string]use{}
	var buy string
	for _, c := range sum.Components {
		if c.Kind != "button" {
			continue
		}
		for _, v := range c.Variants {
			var owners []string
			for _, o := range v.Owners {
				owners = append(owners, fmt.Sprintf("%s=%d", o.Name, o.N))
			}
			buttons[v.Style.BG+" "+v.Style.Radius] = use{v.Uses, strings.Join(owners, " ")}
			if v.Style.BG == "#2563eb" && v.Style.Radius == "8px" {
				buy = v.FP
				assert.Equal(t, "#1d4ed8", v.States["hover"].BG, "the hover rule, read without hovering")
			}
		}
	}
	assert.Equal(t, map[string]use{
		"#2563eb 8px":  {4, "shop-button=3 pay-form=1"},
		"#2563eb 7px":  {1, "cart-bar=1"},
		"#15803d 99px": {1, "promo-box=1"},
		"#b91c1c 0px":  {1, "danger-zone=1"},
	}, buttons)

	// One near-duplicate: the cart button's corner.
	var near []string
	for _, o := range sum.Outliers {
		if o.Kind == "variant" {
			near = append(near, o.Why)
		}
	}
	require.Len(t, near, 1)
	assert.Contains(t, near[0], "its radius is 7px instead of 8px")

	// No field value and no title reached the disk.
	require.NoError(t, filepath.WalkDir(designlib.Dir(ps.Path), func(path string, e os.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		assert.NotContains(t, string(data), "field-secret", path)
		assert.NotContains(t, string(data), "Ann Smith", path)
		return err
	}))

	// "Show on the live page" opens the app and outlines the element.
	var on bool
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+designlib.LivePath+buy+"?library=before"), cdp.Poll(`(() => {
		const f = document.getElementById('app'), m = document.getElementById('mark'), b = f && f.contentDocument && f.contentDocument.querySelector('.btn');
		if (!b || !m || m.hidden) return false;
		const r = m.getBoundingClientRect(), q = b.getBoundingClientRect(), o = f.getBoundingClientRect();
		return Math.abs(r.left + 6 - q.left - o.left) < 2 && Math.abs(r.top + 6 - q.top - o.top) < 2;
	})()`, &on, cdp.WithPollingTimeout(20*time.Second))))
	assert.True(t, on)

	// The clean-up: one radius, and the font loaded on /checkout too.
	fixed.Store(true)
	after := recordWalk(t, ctx, ps, "after", pages...)
	cmp := designlib.Compare("before", sum, "after", after)
	assert.Contains(t, cmp.Counts, designlib.CompareCount{Label: "button styles", Before: 4, After: 3})
	assert.Zero(t, after.FontFallbacks())
	status := map[string]int{}
	for _, f := range cmp.Findings {
		status[f.Status]++
	}
	assert.GreaterOrEqual(t, status["fixed"], 2, "%+v", cmp.Findings)
	assert.Zero(t, status["new"], "%+v", cmp.Findings)
}

// Reading must not stall the page a person uses: no long task over 50 ms
// while a 2000-element page is read.
func TestE2E_DesignWalkDoesNotBlockThePage(t *testing.T) {
	var fixed atomic.Bool
	ps := walkServer(t, walkApp(t, &fixed), func() error { return nil })
	ctx := walkChrome(t)
	content := `(document.querySelector('iframe') || {contentWindow: window}).contentWindow`
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+"/big"),
		cdp.Poll(content+`.document.querySelectorAll('.card').length === 1000 && `+content+`.document.readyState === 'complete'`, nil, cdp.WithPollingTimeout(20*time.Second)),
		// Negative check: the page's own load work is over before watching.
		cdp.Sleep(2*time.Second),
		cdp.Evaluate(`(() => { const w = `+content+`; w.__long = []; new w.PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' }); })()`, nil)))
	require.NoError(t, ps.StartDesignWalk("big"))
	require.Eventually(t, func() bool { return ps.DesignWalkStatus().Readings > 0 }, 30*time.Second, 50*time.Millisecond)
	var long []int
	require.NoError(t, cdp.Run(ctx, cdp.Sleep(300*time.Millisecond), cdp.Evaluate(content+`.__long`, &long)))
	assert.Empty(t, long, "a task over 50 ms ran while the page was read")
}

// Every step of starting a recording is pressed with a real mouse at the
// centre of its control, and only where that control is the topmost element: a
// menu entry that is drawn but clipped or covered fails here. Nothing is
// recorded until Start is pressed, and without a licence not then either: the
// card says why.
func TestE2E_DesignWalkStartsFromThePanel(t *testing.T) {
	for _, licensed := range []bool{true, false} {
		t.Run(fmt.Sprintf("licensed=%v", licensed), func(t *testing.T) { walkFromThePanel(t, licensed) })
	}
}

func walkFromThePanel(t *testing.T, licensed bool) {
	var fixed atomic.Bool
	refused := errors.New("recording is part of agnt Pro")
	ps := walkServer(t, walkApp(t, &fixed), func() error {
		if licensed {
			return nil
		}
		return refused
	})
	ctx := walkChrome(t)
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+"/")))
	press := func(what, find string) {
		t.Helper()
		// The topmost element at the centre, through open shadow roots.
		js := `(() => {
			const all = (r) => [...r.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]);
			const el = all(document).find((e) => ` + find + `);
			if (!el) return null;
			const b = el.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
			let top = document.elementFromPoint(x, y);
			while (top && top.shadowRoot && top.shadowRoot.elementFromPoint(x, y) && top.shadowRoot.elementFromPoint(x, y) !== top) top = top.shadowRoot.elementFromPoint(x, y);
			return b.width && el.contains(top) ? [x, y] : null;
		})()`
		var at, was []float64
		require.Eventually(t, func() bool {
			was, at = at, nil
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(js, &at)))
			return len(at) == 2 && len(was) == 2 && at[0] == was[0] && at[1] == was[1] // settled
		}, 15*time.Second, 100*time.Millisecond, "%s cannot be pressed", what)
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(at[0], at[1])))
	}
	press("the agnt button", `e.getAttribute('aria-label') === 'Toggle agnt developer panel'`)
	press("Tools", `e.classList.contains('__devtool-tools-btn')`)
	press("Design library", `e.classList.contains('__devtool-tool-btn') && e.textContent.trim() === 'Design library'`)
	assert.False(t, ps.DesignWalkStatus().Recording, "opening the card must not start a recording")
	press("Start", `e.tagName === 'BUTTON' && e.textContent.trim() === 'Start' && e.closest('#__devtool-design-library')`)
	if !licensed {
		var said string
		require.NoError(t, cdp.Run(ctx, cdp.Poll(`(() => {
			const all = (r) => [...r.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]);
			const a = all(document).find((e) => e.getAttribute('role') === 'alert' && e.closest('#__devtool-design-library') && e.getBoundingClientRect().width);
			return a ? a.textContent : '';
		})()`, &said, cdp.WithPollingTimeout(15*time.Second))))
		assert.Equal(t, refused.Error(), said)
		assert.False(t, ps.DesignWalkStatus().Recording)
		return
	}
	require.Eventually(t, func() bool { return ps.DesignWalkStatus().Readings == 1 }, 15*time.Second, 50*time.Millisecond)
}
