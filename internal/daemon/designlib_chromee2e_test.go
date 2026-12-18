//go:build chromee2e

package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func designSkipIfNoBrowser(t *testing.T) {
	t.Helper()
	if strings.TrimSpace(os.Getenv("SKIP_BROWSER_TESTS")) != "" {
		t.Skip("SKIP_BROWSER_TESTS is set")
	}
	for _, b := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
		if _, err := exec.LookPath(b); err == nil {
			return
		}
	}
	t.Skip("no Chrome/Chromium binary found")
}

// harborSite serves the synthetic multi-page fixture
// (internal/coverage/designlib/testdata/harbor). unsafeHits counts loads of
// its logout and delete links, which a crawl must never follow.
func harborSite(t *testing.T, unsafeHits *atomic.Int32) *httptest.Server {
	t.Helper()
	dir := filepath.Join("..", "coverage", "designlib", "testdata", "harbor")
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(dir, name))
		require.NoError(t, err)
		return string(b)
	}
	layout := read("_layout.html")
	render := func(w http.ResponseWriter, title, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, strings.NewReplacer("{{TITLE}}", title, "{{BODY}}", body).Replace(layout))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		switch {
		case p == "/site.css":
			w.Header().Set("Content-Type", "text/css")
			io.WriteString(w, read("site.css"))
		case p == "/":
			render(w, "Home", read("index.html"))
		case p == "/products" || p == "/pricing" || p == "/about" || p == "/blog" || p == "/checkout":
			render(w, strings.Title(p[1:]), read(p[1:]+".html"))
		case strings.HasPrefix(p, "/products/"):
			render(w, "Berth", strings.ReplaceAll(read("product.html"), "{{ID}}", strings.TrimPrefix(p, "/products/")))
		case strings.HasPrefix(p, "/blog/"):
			render(w, "News", strings.ReplaceAll(read("post.html"), "{{SLUG}}", strings.ReplaceAll(strings.TrimPrefix(p, "/blog/"), "-", " ")))
		case p == "/old-pricing":
			http.Redirect(w, r, "/pricing", http.StatusFound)
		case p == "/members":
			// A members page that signs the visitor out: the crawl's browser
			// must refuse the redirect before the logout is requested.
			http.Redirect(w, r, "/logout", http.StatusFound)
		case p == "/logout" || p == "/account/delete" || p == "/session":
			unsafeHits.Add(1)
			io.WriteString(w, "state changed")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// TestDesignLib_CrawlBuildsTheLibrary_RealChrome crawls the fixture through
// a real proxy in headless Chrome and checks the library against what the
// fixture's CSS plants.
func TestDesignLib_CrawlBuildsTheLibrary_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	_, c := designDaemon(t, &lib, &site)
	var unsafeHits atomic.Int32
	backend := harborSite(t, &unsafeHits)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("harbor", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}

	started := time.Now()
	r, err := c.DesignLibrary("CRAWL", scope, map[string]interface{}{"max_pages": 30})
	require.NoError(t, err)
	view := r["view"].(string)
	var status map[string]interface{}
	require.Eventually(t, func() bool {
		status, err = c.DesignLibrary("STATUS", scope, nil)
		require.NoError(t, err)
		return !status["crawl"].(map[string]interface{})["running"].(bool)
	}, 3*time.Minute, 500*time.Millisecond)
	took := time.Since(started)
	t.Logf("crawl took %s: %v", took, status)

	sumAny, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "all"})
	require.NoError(t, err)
	raw, _ := json.Marshal(sumAny["library"])
	var s designlib.Summary
	require.NoError(t, json.Unmarshal(raw, &s))

	// One page per route: /products/1..3 are one route, the three blog posts
	// three routes; ten routes in all, and the logout/delete links never.
	assert.Zero(t, unsafeHits.Load(), "the crawl followed a logout or delete link")
	var routes []string
	for _, ri := range s.Routes {
		routes = append(routes, ri.Route)
	}
	assert.ElementsMatch(t, []string{"/", "/about", "/blog", "/blog/pontoon-c-reopens", "/blog/regatta-weekend", "/blog/winter-covers", "/checkout", "/pricing", "/products", "/products/:id"}, routes)
	assert.NotEmpty(t, s.Gradients)
	var opened bool
	for _, family := range s.Components {
		for _, v := range family.Variants {
			opened = opened || (v.State == "open" && v.Name == "menu-panel")
		}
	}
	assert.True(t, opened, "missing open menu variant")
	require.NotNil(t, s.Crawl)
	require.Equal(t, "done", s.Crawl.Stopped, "crawl errors: %v", s.Crawl.Errors)
	assert.True(t, s.Complete, "a finished crawl of whole pages is complete; gaps: %v", s.Gaps)
	assert.Zero(t, s.Crawl.Failed, "%v", s.Crawl.Errors)
	assert.Positive(t, s.Crawl.Skipped["unsafe"])
	assert.Contains(t, s.Crawl.Redirects, "/old-pricing -> /pricing")
	// The crawl guard records every refusal, in arrival order; since crawl C1 the page's own
	// telemetry POST (/__devtool_beacon) is refused too and can come first.
	refusedLogout := false
	for _, b := range s.Crawl.Blocked {
		refusedLogout = refusedLogout || strings.HasSuffix(b, "/logout")
	}
	assert.True(t, refusedLogout, "the redirect to /logout was not refused: %v", s.Crawl.Blocked)
	// agnt's own routes are answered by the proxy and are never refusals.
	for _, b := range s.Crawl.Blocked {
		assert.NotContains(t, b, "/__devtool", "agnt's own route was refused: %v", s.Crawl.Blocked)
	}
	// 1rem resolves to the 16px spacing token: the site's name for it.
	for _, sp := range s.Spacing {
		if sp.Value == "16px" {
			assert.Equal(t, "--space-4", sp.Var)
		}
	}

	// Tokens keep the site's own names.
	var brand *designlib.Token
	for i := range s.Colors {
		if s.Colors[i].Value == "#2563eb" {
			brand = &s.Colors[i]
		}
	}
	require.NotNil(t, brand, "the brand colour is missing")
	assert.Equal(t, "--brand", brand.Var)
	assert.Equal(t, "brand", brand.Name)
	assert.GreaterOrEqual(t, brand.Pages, 7)
	assert.Equal(t, 4, s.SpacingGrid.Base, "spacing grid")
	for _, ri := range s.Routes {
		assert.NotContains(t, ri.Path, "__devtool_frame", "agnt's frame marker leaked into a path")
	}

	// Each planted drift is found, on /checkout only.
	found := map[string]designlib.Outlier{}
	for _, o := range s.Outliers {
		found[o.Kind+" "+o.Value] = o
	}
	for _, want := range []struct{ key, nearest string }{
		{"color #2463eb", "#2563eb"}, {"spacing 15px", "16px"}, {"radius 11px", "12px"},
	} {
		o, ok := found[want.key]
		if assert.True(t, ok, "drift %s not found; outliers %v", want.key, s.Outliers) {
			assert.Equal(t, want.nearest, o.Nearest)
			assert.Equal(t, []string{"/checkout"}, o.Routes)
			require.NotEmpty(t, o.Examples, want.key)
		}
	}
	// Nothing else is flagged: the fixture's deliberate values (white beside
	// the surface grey, the 12-14-16 type steps, 4px and 8px spacing) are
	// system values.
	var got []string
	for _, o := range s.Outliers {
		got = append(got, o.Kind+" "+o.Value)
	}
	sort.Strings(got)
	assert.Equal(t, []string{"color #2463eb", "radius 11px", "spacing 15px", "variant pay-btn"}, got, "outliers: %+v", s.Outliers)
	var variantDrift bool
	for _, o := range s.Outliers {
		variantDrift = variantDrift || (o.Kind == "variant" && o.Nearest == "btn-primary" && strings.Contains(o.Why, "#2463eb instead of #2563eb"))
	}
	assert.True(t, variantDrift, "the pay button is not reported as a drifted button variant: %v", s.Outliers)

	// Components: the button family has the primary, ghost and pay variants,
	// each with a real screenshot of a button-sized box.
	var buttons *designlib.Component
	for i := range s.Components {
		if s.Components[i].Kind == "button" && (buttons == nil || s.Components[i].Uses > buttons.Uses) {
			buttons = &s.Components[i]
		}
	}
	require.NotNil(t, buttons)
	require.GreaterOrEqual(t, len(buttons.Variants), 3)
	st, err := designlib.Open(dir)
	require.NoError(t, err)
	var primary bool
	for i, v := range buttons.Variants {
		if i >= 3 && v.Name != "btn-primary" {
			continue
		}
		require.True(t, v.Shot, "variant %s has no screenshot", v.Name)
		f, err := os.Open(st.ShotPath(v.FP))
		require.NoError(t, err)
		img, err := png.Decode(f)
		f.Close()
		require.NoError(t, err)
		if v.Name == "btn-primary" {
			primary = true
			assert.Equal(t, "#1d4ed8", v.States["hover"].BG)
			rgb := mostCommonOpaque(t, img)
			for channel, want := range [3]uint8{0x25, 0x63, 0xeb} {
				require.InDelta(t, want, rgb[channel], 8, "btn-primary screenshot dominant colour #%x", rgb)
			}
		}
		b := img.Bounds()
		assert.True(t, b.Dx() >= 40 && b.Dx() <= 260 && b.Dy() >= 24 && b.Dy() <= 60, "button shot %s is %dx%d", v.Name, b.Dx(), b.Dy())
	}
	require.True(t, primary, "missing btn-primary variant")
	var kinds []string
	for _, c := range s.Components {
		kinds = append(kinds, c.Kind)
	}
	for _, k := range []string{"card", "badge", "input", "table", "nav"} {
		assert.Contains(t, kinds, k)
	}

	// The library page renders through the proxy for the local browser.
	page := fetchLocal(t, view)
	for _, want := range []string{"#2463eb", "brand", "Off-system values", designlib.ShotsPath} {
		assert.Contains(t, page, want)
	}

	// A crawl cut short by its page budget says so, with the routes it left.
	_, err = c.DesignLibrary("CLEAR", scope, nil)
	require.NoError(t, err)
	_, err = c.DesignLibrary("CRAWL", scope, map[string]interface{}{"max_pages": 3, "no_shots": true, "start": []string{"/missing", "/"}})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		st, err := c.DesignLibrary("STATUS", scope, nil)
		require.NoError(t, err)
		return !st["crawl"].(map[string]interface{})["running"].(bool)
	}, 2*time.Minute, 300*time.Millisecond)
	part, err := c.DesignLibrary("SUMMARY", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, false, part["complete"])
	gaps := fmt.Sprint(part["gaps"])
	assert.Contains(t, gaps, "the crawl stopped at its page limit")
	assert.Contains(t, gaps, "routes found but not visited")
	// A 404 is a failed visit, never part of the library.
	assert.Contains(t, gaps, "1 pages failed to load: /missing: HTTP 404")
	pr, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "pages"})
	require.NoError(t, err)
	assert.NotContains(t, fmt.Sprint(pr["routes"]), "/missing")
	assert.Contains(t, fetchLocal(t, view), "Partial library.")

	// Re-crawl in full for the screenshots and the export below.
	_, err = c.DesignLibrary("CRAWL", scope, map[string]interface{}{"max_pages": 30})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		st, err := c.DesignLibrary("STATUS", scope, nil)
		require.NoError(t, err)
		return !st["crawl"].(map[string]interface{})["running"].(bool)
	}, 3*time.Minute, 500*time.Millisecond)

	// Screenshots of the library page, for review (AGNT_DESIGNLIB_SHOTS=dir).
	if out := os.Getenv("AGNT_DESIGNLIB_SHOTS"); out != "" {
		captureLibraryView(t, view, out)
		ov, err := c.DesignLibrary("SUMMARY", scope, nil)
		require.NoError(t, err)
		b, _ := json.MarshalIndent(ov, "", "  ")
		require.NoError(t, os.WriteFile(filepath.Join(out, "summary-overview.json"), b, 0o644))
		ol, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "outliers"})
		require.NoError(t, err)
		b, _ = json.MarshalIndent(ol, "", "  ")
		require.NoError(t, os.WriteFile(filepath.Join(out, "summary-outliers.json"), b, 0o644))
	}

	// Export: a DESIGN.md with the site's names, no off-system token.
	_, err = c.DesignLibrary("EXPORT", scope, map[string]interface{}{"name": "Harbor"})
	require.NoError(t, err)
	md, err := os.ReadFile(filepath.Join(dir, "DESIGN.md"))
	require.NoError(t, err)
	assert.Contains(t, string(md), `"brand": "#2563eb"`)
	assert.Contains(t, string(md), "Don't (colour, high): #2463eb")
	front := string(md)[:strings.Index(string(md)[4:], "---\n")+4]
	assert.NotContains(t, front, "#2463eb")
	if out := os.Getenv("AGNT_DESIGNLIB_SHOTS"); out != "" {
		require.NoError(t, os.WriteFile(filepath.Join(out, "DESIGN.md"), md, 0o644))
	}
}

func mostCommonOpaque(t *testing.T, img image.Image) [3]uint8 {
	t.Helper()
	counts := map[[3]uint8]int{}
	var best [3]uint8
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			r, g, b, a := img.At(x, y).RGBA()
			if a != 0xffff {
				continue
			}
			rgb := [3]uint8{uint8(r >> 8), uint8(g >> 8), uint8(b >> 8)}
			counts[rgb]++
			if counts[rgb] > counts[best] {
				best = rgb
			}
		}
	}
	require.NotEmpty(t, counts, "screenshot contains no opaque pixels")
	return best
}

func fetchLocal(t *testing.T, u string) string {
	t.Helper()
	resp, err := http.Get(u)
	require.NoError(t, err)
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	require.Equal(t, 200, resp.StatusCode, string(b))
	assert.Contains(t, resp.Header.Get("Content-Security-Policy"), "default-src 'none'")
	return string(b)
}

func captureLibraryView(t *testing.T, view, out string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(out, 0o755))
	opts := append(cdp.DefaultExecAllocatorOptions[:], cdp.WindowSize(1440, 900))
	if os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1" {
		opts = append(opts, cdp.NoSandbox)
	}
	alloc, cancel := cdp.NewExecAllocator(context.Background(), opts...)
	defer cancel()
	ctx, cancel2 := cdp.NewContext(alloc)
	defer cancel2()
	ctx, cancel3 := context.WithTimeout(ctx, 60*time.Second)
	defer cancel3()
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(view), cdp.Sleep(500*time.Millisecond)))
	for _, sec := range []string{"overview", "colors", "type", "spacing", "components", "offsystem"} {
		var buf []byte
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(fmt.Sprintf(`document.getElementById(%q).scrollIntoView()`, sec), nil),
			cdp.Sleep(200*time.Millisecond),
			cdp.CaptureScreenshot(&buf)))
		require.NoError(t, os.WriteFile(filepath.Join(out, "library-"+sec+".png"), buf, 0o644))
	}
	var full []byte
	require.NoError(t, cdp.Run(ctx, cdp.FullScreenshot(&full, 80)))
	require.NoError(t, os.WriteFile(filepath.Join(out, "library-full.jpg"), full, 0o644))
}

// Tailwind v4 compiles every hover: variant inside @media (hover: hover). The
// crawl's Chrome must report a hovering pointer, or the forced :hover capture
// never sees those rules (CSS state graph S0, TestS0_TailwindV4Compiled).
func TestDesignLib_CapturesTailwindV4HoverVariant_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	_, c := designDaemon(t, &lib, &site)
	fixture := filepath.Join("..", "coverage", "designlib", "testdata", "s0", "tailwind")
	backend := httptest.NewServer(http.FileServer(http.Dir(fixture)))
	t.Cleanup(backend.Close)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("tailwind", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}

	_, err = c.DesignLibrary("CRAWL", scope, map[string]interface{}{"max_pages": 2})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		status, err := c.DesignLibrary("STATUS", scope, nil)
		require.NoError(t, err)
		return !status["crawl"].(map[string]interface{})["running"].(bool)
	}, 2*time.Minute, 500*time.Millisecond)

	sumAny, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "all"})
	require.NoError(t, err)
	raw, _ := json.Marshal(sumAny["library"])
	var s designlib.Summary
	require.NoError(t, json.Unmarshal(raw, &s))

	var seen []string
	for _, family := range s.Components {
		for _, v := range family.Variants {
			h, ok := v.States["hover"]
			seen = append(seen, fmt.Sprintf("%s/%s base=%s hover=%s", family.Name, v.Name, v.Style.BG, h.BG))
			if ok && h.BG != "" && h.BG != v.Style.BG {
				return
			}
		}
	}
	t.Fatalf("no component captured the hover:bg-blue-700 background; variants: %v", seen)
}

func TestDesignLib_StatesReadCrossOriginSheet_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, c := designDaemon(t, &lib, &site)
	cssOrigin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		if r.URL.Path == "/remote.css" {
			io.WriteString(w, `@import "imported.css"; .btn:active{color:red}`)
			return
		}
		io.WriteString(w, ".btn:hover{background:blue}")
	}))
	t.Cleanup(cssOrigin.Close)
	href := cssOrigin.URL + "/remote.css"
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html><head><script>CSSStyleSheet.prototype.replaceSync = () => {throw Error("page override")}</script><link rel="stylesheet" href="%s"></head><body><button class="btn">Save</button></body></html>`, href)
	}))
	t.Cleanup(backend.Close)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("css-states", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	proxies := d.proxym.ListScoped(scope.Project(dir))
	require.Len(t, proxies, 1)
	base := strings.TrimRight(proxies[0].URL(), "/")
	store, err := d.designStore(dir)
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	v := &designVisitor{base: base, store: store, state: &designCrawlState{}}
	// The ordinary CRAWL command permits only the proxy origin. Use its
	// visitor and guard with the fixture's second loopback origin allowed,
	// and launch Chrome with that guard's resolver pins as the crawl does.
	guard := guardedCrawl(base, v.blockedNav, func(string) { cancel() })
	guard.origins[crawlOrigin(cssOrigin.URL)] = true
	pins, err := guard.browserPins(ctx, nil)
	require.NoError(t, err)
	sess := newCrawlBrowser(t.TempDir(), pins)
	v.sess = sess
	require.NoError(t, sess.Start(ctx))
	defer sess.Stop(context.Background())
	v.configureStates(ctx, d, dir)
	require.NoError(t, guard.install(sess))
	result := crawl.Run(ctx, []string{"/"}, crawl.Budget{MaxPages: 1}, v, nil)
	require.Len(t, result.Visits, 1)
	require.Empty(t, result.Visits[0].Error)
	sum := store.States()
	require.Contains(t, sum.Sheets.ViaText, cssOrigin.URL+"/imported.css")
	require.Contains(t, sum.Sheets.ViaText, href, "notes %v, sheets %+v", v.stateNotes, sum.Sheets)
	for _, family := range sum.Families {
		for _, dim := range family.Dims {
			if dim.ID == "self.pseudo.hover" && dim.BaseClass == "btn" {
				return
			}
		}
	}
	t.Fatalf("missing .btn:hover in %+v", sum)
}

func TestDesignLib_StatesIgnorePageOverrides_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, c := designDaemon(t, &lib, &site)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, `<!doctype html><html><head><style>.btn:hover{color:red}</style></head><body>
 <button class="btn">Save</button><script>
 window.__agnt_cssstates = {extract(){return {variants:[{family:'x',fp:'y',dims:[{id:'self.class.evil',kind:'class',values:['off','on']}]}]}}};
 CSSStyleSheet.prototype.replaceSync = function(){throw Error("page override")};
 </script></body></html>`)
	}))
	t.Cleanup(backend.Close)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("states-isolated", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	filter := protocol.DirectoryFilter{Directory: dir}
	_, err = c.DesignLibrary("CRAWL", filter, map[string]interface{}{"max_pages": 1})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		status, err := c.DesignLibrary("STATUS", filter, nil)
		require.NoError(t, err)
		return !status["crawl"].(map[string]interface{})["running"].(bool)
	}, 2*time.Minute, 500*time.Millisecond)
	store, err := d.designStore(dir)
	require.NoError(t, err)
	sum := store.States()
	found := false
	for _, f := range sum.Families {
		for _, dim := range f.Dims {
			require.NotEqual(t, "self.class.evil", dim.ID)
			if dim.ID == "self.pseudo.hover" && dim.BaseClass == "btn" {
				found = true
			}
		}
	}
	require.True(t, found, "missing .btn:hover in %+v", sum)
}
