//go:build chromee2e

package uiinventory_test

// The UI inventory end to end in a real Chrome: a small synthetic app with
// known answers is walked through a real proxy, and the stored inventory must
// hold exactly those answers. jsdom covers detection rules; only a browser has
// layout, rendered fonts, a renderer that enforces CSP, and long tasks.

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
	"github.com/standardbeagle/agnt/internal/uiinventory"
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
		u := be([]uint16(utf16(s)))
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

func utf16(s string) []uint16 {
	out := make([]uint16, len(s))
	for i := range s {
		out[i] = uint16(s[i])
	}
	return out
}

const appCSS = `body{margin:0;font:16px/24px 'Planted Sans',monospace;color:rgb(20,20,20)}
h1{font:700 32px/40px serif;margin:0}
button,input,a.cta{font:inherit}
button{border:0;color:rgb(255,255,255);padding:8px 14px;cursor:pointer}
.btn{background:rgb(37,99,235);border-radius:8px}.btn:hover{background:rgb(29,78,216)}
.near{background:rgb(37,99,235);border-radius:6px}
.danger{background:rgb(185,28,28);border-radius:0}
.cta{display:inline-block;background:rgb(21,128,61);color:rgb(255,255,255);padding:10px 20px;border-radius:99px;text-decoration:none}
input{border:1px solid rgb(120,120,120);padding:6px 8px;background:rgb(255,255,255)}
.card{width:300px;height:100px;border:1px solid rgb(210,210,210);border-radius:12px;padding:16px}`

// startApp serves the synthetic app. fixed selects the cleaned-up version.
func startApp(t *testing.T, fixed *atomic.Bool) *httptest.Server {
	t.Helper()
	face := `@font-face{font-family:'Planted Sans';src:url(/planted.ttf)}`
	page := func(w http.ResponseWriter, font bool, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if !font {
			fmt.Fprintf(w, `<!doctype html><title>App</title><style>%s</style><body>%s</body>`, appCSS, body)
			return
		}
		fmt.Fprintf(w, `<!doctype html><title>App</title><style>%s%s</style><body>%s</body>`, face, appCSS, body)
	}
	near := func() string {
		if fixed.Load() {
			return "btn"
		}
		return "near"
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/planted.ttf", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "font/ttf")
		_, _ = w.Write(plantedFont())
	})
	mux.HandleFunc("/{$}", func(w http.ResponseWriter, _ *http.Request) {
		page(w, true, `<h1>Shop</h1><shop-button><button class="btn" id="buy">Buy</button></shop-button>
			<promo-box><a class="cta" href="/products/7">Offers</a></promo-box><cart-bar><button class="`+near()+`">Cart</button></cart-bar>`)
	})
	mux.HandleFunc("/products/{id}", func(w http.ResponseWriter, _ *http.Request) {
		page(w, true, `<h1>Mug</h1><div class="card"><p>Holds tea</p></div>
			<shop-button><button class="btn">Buy</button></shop-button><shop-button><button class="btn">Save</button></shop-button>`)
	})
	mux.HandleFunc("/checkout", func(w http.ResponseWriter, _ *http.Request) {
		page(w, fixed.Load(), `<h1>Pay</h1><pay-form><input value="field-secret-one"><input type="password" value="field-secret-two">
			<button class="btn">Pay</button></pay-form>`)
	})
	mux.HandleFunc("/account", func(w http.ResponseWriter, _ *http.Request) {
		page(w, true, `<h1>You</h1><danger-zone><button class="danger">Close account</button><button class="danger" disabled>Locked</button></danger-zone>`)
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
	return srv
}

func chrome(t *testing.T) context.Context {
	t.Helper()
	if os.Getenv("SKIP_BROWSER_TESTS") != "" {
		t.Skip("SKIP_BROWSER_TESTS is set")
	}
	if _, err := exec.LookPath("google-chrome"); err != nil {
		if _, err := exec.LookPath("chromium"); err != nil {
			t.Skip("no Chrome on PATH; scripts/with-chrome.sh finds one")
		}
	}
	opts := slices.Concat(cdp.DefaultExecAllocatorOptions[:], chromecheck.SandboxOptions(), []cdp.ExecAllocatorOption{cdp.WindowSize(1280, 900)})
	alloc, stop := cdp.NewExecAllocator(context.Background(), opts...)
	t.Cleanup(stop)
	ctx, stop2 := cdp.NewContext(alloc)
	t.Cleanup(stop2)
	ctx, stop3 := context.WithTimeout(ctx, 3*time.Minute)
	t.Cleanup(stop3)
	return ctx
}

// TestMain starts Chrome once: where it cannot start, no test starts another.
func TestMain(m *testing.M) {
	chromecheck.Require(chromecheck.SandboxOptions()...)
	os.Exit(m.Run())
}

func startProxy(t *testing.T, target, project string) *proxy.ProxyServer {
	t.Helper()
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "inv", TargetURL: target, ListenPort: 0, MaxLogSize: 100, Path: project})
	require.NoError(t, err)
	lic := license.Evaluate(&license.Payload{Email: "t@example.com", IssuedAt: time.Now(), Expiry: time.Now().Add(time.Hour), Capabilities: []string{string(license.CapWholeSite)}}, time.Now())
	ps.SetInventoryBackend(uiinventory.NewBackend(project, license.NewManagerForTest(lic)))
	require.NoError(t, ps.Start(context.Background()))
	t.Cleanup(func() { _ = ps.Stop(context.Background()) })
	<-ps.Ready()
	return ps
}

// walk opens each page and waits until it has been measured.
func walk(t *testing.T, ctx context.Context, ps *proxy.ProxyServer, paths ...string) {
	t.Helper()
	for _, p := range paths {
		before := ps.InventoryStatus().Captures
		require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+p)))
		require.Eventually(t, func() bool { return ps.InventoryStatus().Captures > before }, 30*time.Second, 50*time.Millisecond, "no measurement of %s", p)
	}
}

func record(t *testing.T, ctx context.Context, ps *proxy.ProxyServer, project, name string, paths ...string) *uiinventory.Inventory {
	t.Helper()
	require.NoError(t, ps.StartInventory(name))
	walk(t, ctx, ps, paths...)
	_, err := ps.StopInventory()
	require.NoError(t, err)
	inv, err := uiinventory.Load(project, name)
	require.NoError(t, err)
	return inv
}

type owned struct {
	count int
	pages string
	comps string
}

func describe(v *uiinventory.Variant) owned {
	var pages, comps []string
	for _, u := range v.Pages {
		pages = append(pages, fmt.Sprintf("%s=%d", u.Page, u.N))
	}
	for _, o := range v.Components {
		comps = append(comps, fmt.Sprintf("%s=%d", o.Name, o.N))
	}
	return owned{v.Count, strings.Join(pages, " "), strings.Join(comps, " ")}
}

func TestE2E_InventoryKnownAnswers(t *testing.T) {
	var fixed atomic.Bool
	app := startApp(t, &fixed)
	project := t.TempDir()
	ps := startProxy(t, app.URL, project)
	ctx := chrome(t)

	pages := []string{"/", "/products/7", "/products/8", "/checkout", "/account"}
	inv := record(t, ctx, ps, project, "before", pages...)

	var tpls []string
	for _, p := range inv.Pages {
		tpls = append(tpls, p.Template)
		t.Logf("cost %-14s %4d elements %6.1f ms in %d pieces, longest %.1f ms", p.Template, p.Elements, p.CostMs, p.Slices, p.SliceMs)
	}
	assert.Equal(t, []string{"/", "/account", "/checkout", "/products/:id"}, tpls)

	// Fonts as drawn: the loaded face, serif headings, and the fallback.
	assert.ElementsMatch(t, []string{"Planted Sans", "serif", "monospace"}, inv.Families())

	// Five button styles at rest (the fallback font makes /checkout's its own),
	// with exact counts, pages and components. The green one is a link.
	styles := map[string]owned{}
	for _, v := range inv.Resting("button") {
		styles[v.Style["background-color"]+" radius "+v.Style["border-radius"]+" "+v.Style["font-family"]] = describe(v)
	}
	assert.Equal(t, map[string]owned{
		"rgb(37, 99, 235) radius 8px Planted Sans":  {3, "/=1 /products/:id=2", "shop-button=3"},
		"rgb(37, 99, 235) radius 8px monospace":     {1, "/checkout=1", "pay-form=1"},
		"rgb(37, 99, 235) radius 6px Planted Sans":  {1, "/=1", "cart-bar=1"},
		"rgb(21, 128, 61) radius 99px Planted Sans": {1, "/=1", "promo-box=1"},
		"rgb(185, 28, 28) radius  Planted Sans":     {1, "/account=1", "danger-zone=1"},
	}, styles)
	disabled := 0
	for i := range inv.Variants {
		v := &inv.Variants[i]
		if v.Kind == "button" && v.State == "disabled" {
			disabled++
			assert.Equal(t, owned{1, "/account=1", "danger-zone=1"}, describe(v))
		}
	}
	assert.Equal(t, 1, disabled)

	require.Len(t, inv.Resting("input"), 1)
	assert.Equal(t, owned{2, "/checkout=2", "pay-form=2"}, describe(inv.Resting("input")[0]))
	require.Len(t, inv.Resting("heading"), 1)
	assert.Equal(t, 4, inv.Resting("heading")[0].Count)
	require.Len(t, inv.Resting("surface"), 1)

	// One near-duplicate, with its exact difference.
	require.Len(t, inv.Near, 1)
	assert.Len(t, inv.Near[0].Diffs, 1)
	d := inv.Near[0].Diffs[0]
	assert.Equal(t, "border-radius", d.Prop)
	assert.ElementsMatch(t, []string{"8px", "6px"}, []string{d.A, d.B})

	// One fallback, on the one page that has it.
	var falls []string
	for _, f := range inv.Findings {
		if f.Kind == uiinventory.FindingFallback {
			falls = append(falls, f.Title)
		}
	}
	assert.Equal(t, []string{"Planted Sans falls back to monospace on /checkout"}, falls)

	// The hover rule is listed as declared, never as measured.
	var buy *uiinventory.Variant
	for _, v := range inv.Resting("button") {
		for _, s := range v.Samples {
			if s.Selector == "#buy" {
				buy = v
			}
		}
	}
	require.NotNil(t, buy)
	assert.Equal(t, "rgb(29, 78, 216)", buy.Declared["hover"]["background-color"])

	// No field value reached the disk.
	dir := filepath.Join(uiinventory.Dir(project), "before")
	ents, err := os.ReadDir(dir)
	require.NoError(t, err)
	for _, e := range ents {
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		require.NoError(t, err)
		assert.NotContains(t, string(data), "field-secret", e.Name())
	}

	// The catalogue renders under its own policy: the hash authorises the
	// stylesheet, so the redrawn button has the captured colour.
	var bg, shown string
	base := ps.ListenerOrigin() + "/__agnt/inventory/before/"
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(base+"buttons.html"), cdp.WaitVisible("#"+buy.ID),
		cdp.Evaluate(`getComputedStyle(document.querySelector('#`+buy.ID+` .stage > span')).backgroundColor`, &bg),
		cdp.Evaluate(`document.scripts.length + ' scripts, ' + document.querySelectorAll('[style]').length + ' styled'`, &shown)))
	assert.Equal(t, "rgb(37, 99, 235)", bg)
	assert.Equal(t, "0 scripts, 0 styled", shown)

	// "Show on the page" opens the app there and outlines the element.
	sample := ""
	for _, s := range buy.Samples {
		if s.Selector == "#buy" {
			sample = s.ID
		}
	}
	var found bool
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(base+"goto?e="+sample), cdp.Poll(`(() => {
		for (const w of [window, ...Array.from(document.querySelectorAll('iframe'), (f) => f.contentWindow)]) {
			const root = w && w.__devtoolGetMountRoot && w.__devtoolGetMountRoot();
			const m = root && root.getElementById ? root.getElementById('__devtool-inventory-marker') : w && w.document.getElementById('__devtool-inventory-marker');
			const b = w && w.document.getElementById('buy');
			if (m && b) { const r = m.getBoundingClientRect(), q = b.getBoundingClientRect(); return Math.abs(r.left + 6 - q.left) < 2 && Math.abs(r.top + 6 - q.top) < 2; }
		}
		return false;
	})()`, &found, cdp.WithPollingTimeout(20*time.Second))))
	assert.True(t, found)

	// The clean-up: one radius, and the font loaded on /checkout too.
	fixed.Store(true)
	after := record(t, ctx, ps, project, "after", pages...)
	assert.Len(t, after.Resting("button"), 3)
	cmp := uiinventory.Compare(inv, after)
	assert.Empty(t, cmp.Warnings)
	counts := map[string][2]int{}
	for _, c := range cmp.Counts {
		counts[c.Label] = [2]int{c.Before, c.After}
	}
	assert.Equal(t, [2]int{5, 3}, counts["button styles"])
	assert.Equal(t, [2]int{3, 2}, counts["font families"])
	assert.Equal(t, [2]int{1, 0}, counts["near-duplicate pairs"])
}

// Measuring must not stall the page: no long task over 50 ms while a
// 2000-element page is measured.
func TestE2E_InventoryDoesNotBlockThePage(t *testing.T) {
	var fixed atomic.Bool
	app := startApp(t, &fixed)
	project := t.TempDir()
	ps := startProxy(t, app.URL, project)
	ctx := chrome(t)
	content := `(document.querySelector('iframe') || {contentWindow: window}).contentWindow`
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(ps.ListenerOrigin()+"/big"),
		cdp.Poll(content+`.document.querySelectorAll('.card').length === 1000 && `+content+`.document.readyState === 'complete'`, nil, cdp.WithPollingTimeout(20*time.Second)),
		// Let the page's own load work finish before watching.
		cdp.Sleep(2*time.Second),
		cdp.Evaluate(`(() => { const w = `+content+`; w.__long = []; new w.PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' }); })()`, nil)))
	require.NoError(t, ps.StartInventory("big"))
	require.Eventually(t, func() bool { return ps.InventoryStatus().Captures > 0 }, 30*time.Second, 50*time.Millisecond)
	var long []int
	require.NoError(t, cdp.Run(ctx, cdp.Sleep(300*time.Millisecond), cdp.Evaluate(content+`.__long`, &long)))
	_, err := ps.StopInventory()
	require.NoError(t, err)
	inv, err := uiinventory.Load(project, "big")
	require.NoError(t, err)
	p := inv.Pages[0]
	t.Logf("%d elements: %.1f ms in %d pieces, longest %.1f ms; long tasks while measuring: %v", p.Elements, p.CostMs, p.Slices, p.SliceMs, long)
	assert.GreaterOrEqual(t, p.Elements, 2000)
	assert.Empty(t, long, "a task over 50 ms ran while the page was measured")
}

// Every step of starting an inventory is pressed with a real mouse at the
// centre of its control, and only where that control is the topmost element:
// a menu entry that is drawn but clipped or covered fails here. Nothing is
// recorded until Start is pressed, and without a licence not then either: the
// card says why.
func TestE2E_InventoryStartsFromThePanel(t *testing.T) {
	for _, licensed := range []bool{true, false} {
		t.Run(fmt.Sprintf("licensed=%v", licensed), func(t *testing.T) { startFromThePanel(t, licensed) })
	}
}

func startFromThePanel(t *testing.T, licensed bool) {
	var fixed atomic.Bool
	project := t.TempDir()
	ps := startProxy(t, startApp(t, &fixed).URL, project)
	if !licensed {
		ps.SetInventoryBackend(uiinventory.NewBackend(project, license.NewManagerForTest(license.Status{State: license.StateMissing})))
	}
	ctx := chrome(t)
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
	press("UI inventory", `e.classList.contains('__devtool-tool-btn') && e.textContent.trim() === 'UI inventory'`)
	assert.False(t, ps.InventoryStatus().Recording, "opening the card must not start a recording")
	press("Start", `e.tagName === 'BUTTON' && e.textContent.trim() === 'Start' && e.closest('#__devtool-inventory')`)
	if !licensed {
		var said string
		require.NoError(t, cdp.Run(ctx, cdp.Poll(`(() => {
			const all = (r) => [...r.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]);
			const a = all(document).find((e) => e.getAttribute('role') === 'alert' && e.closest('#__devtool-inventory') && e.getBoundingClientRect().width);
			return a ? a.textContent : '';
		})()`, &said, cdp.WithPollingTimeout(15*time.Second))))
		assert.Equal(t, uiinventory.ErrLicense.Error(), said)
		assert.False(t, ps.InventoryStatus().Recording)
		return
	}
	require.Eventually(t, func() bool { return ps.InventoryStatus().Captures == 1 }, 15*time.Second, 50*time.Millisecond)
}
