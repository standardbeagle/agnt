//go:build chromee2e

package daemon

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/css"
	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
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
	require.NotEmpty(t, s.Fonts, "a crawl reads the fonts as drawn")
	assert.Equal(t, "Inter", s.Fonts[0].Asked)
	assert.Contains(t, []string{"measured", "generic"}, s.Fonts[0].How)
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
	require.False(t, s.Crawl.StatesRendered)
	require.Equal(t, "disabled", s.Crawl.StatesSkipped)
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
	checkHarborStates(t, st)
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
		scale := designlib.PreviewScale
		assert.True(t, b.Dx() >= 40*scale && b.Dx() <= 260*scale && b.Dy() >= 24*scale && b.Dy() <= 60*scale, "button shot %s is %dx%d", v.Name, b.Dx(), b.Dy())
	}
	require.True(t, primary, "missing btn-primary variant")
	// Stored variant shot CSS sizes match the 2x PNG bounds divided by PreviewScale.
	for _, c := range st.Summary().Components {
		if c.Family == buttons.Family {
			for _, v := range c.Variants {
				if v.Shot {
					assert.Greater(t, v.ShotWidth, 0, "variant %s missing CSS shot width", v.Name)
					assert.Greater(t, v.ShotHeight, 0, "variant %s missing CSS shot height", v.Name)
				}
			}
		}
	}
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
	assert.Equal(t, false, part["page_inventory_complete"])
	gaps := fmt.Sprint(part["gaps"])
	assert.Contains(t, gaps, "the crawl stopped at its page limit")
	assert.Contains(t, gaps, "routes found but not visited")
	// A 404 is a failed visit, never part of the library.
	assert.Contains(t, gaps, "1 page failed to load: /missing: HTTP 404")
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
	assert.Contains(t, string(md), "Don't (color, high): #2463eb")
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
	require.NoError(t, cdp.Run(ctx, cdp.Navigate(view),
		cdp.Evaluate(`document.querySelectorAll("iframe").forEach(function(f){f.loading="eager"})`, nil), cdp.Sleep(1500*time.Millisecond)))
	for _, sec := range []string{"overview", "differences", "colors", "type", "spacing", "components", "offsystem"} {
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
	sess := newCrawlBrowser(crawlTestProfile(t), pins)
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

const cdnSheet = "https://cdn.test/remote.css"
const cdnLink = `<link rel="stylesheet" href="` + cdnSheet + `">`

func crawlCDNPage(t *testing.T, head string, enabled bool) (designlib.StatesSummary, []string, *crawlAssets) {
	t.Helper()
	fixture := &assetPage{}
	if enabled {
		fixture.cdn = func(w http.ResponseWriter, r *http.Request) {
			if r.Host != "cdn.test" || r.URL.Path != "/remote.css" || r.Method != "GET" {
				t.Errorf("unexpected CDN request %s %s%s", r.Method, r.Host, r.URL.Path)
			}
			w.Header().Set("Content-Type", "text/css")
			io.WriteString(w, ".btn:hover{background:blue}")
		}
	}
	return fixture.crawl(t, head)
}

type assetPage struct {
	cdn, app http.HandlerFunc
	fetcher  assetFetcher
	paths    sync.Map
	color    string
}

func (fixture *assetPage) crawl(t *testing.T, head string) (designlib.StatesSummary, []string, *crawlAssets) {
	t.Helper()
	designSkipIfNoBrowser(t)
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, c := designDaemon(t, &lib, &site)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fixture.app != nil && r.URL.Path != "/" {
			fixture.app(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html><head>%s</head><body><button class="btn">Save</button></body></html>`, head)
	}))
	t.Cleanup(backend.Close)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("cdn-states", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	proxies := d.proxym.ListScoped(scope.Project(dir))
	require.Len(t, proxies, 1)
	base := strings.TrimRight(proxies[0].URL(), "/")
	store, err := d.designStore(dir)
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	v := &designVisitor{base: base, store: store, state: &designCrawlState{}}
	guard := guardedCrawl(base, v.blockedNav, func(string) { cancel() })
	guard.targetOrigin = crawlOrigin(proxies[0].TargetURL.String())
	if fixture.fetcher != nil {
		guard.assets = newCrawlAssets(fixture.fetcher)
	}
	if fixture.cdn != nil {
		cdn := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fixture.paths.Store(r.URL.Path, true)
			fixture.cdn(w, r)
		}))
		t.Cleanup(cdn.Close)
		tlsCfg := cdn.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
		tlsCfg.ServerName = "example.com" // httptest certificate name
		guard.assets = newCrawlAssets(proxy.NewStaticAssetFetcher(proxy.StaticAssetFetcherConfig{
			TLSConfig: tlsCfg,
			Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
				if host != "cdn.test" {
					return nil, fmt.Errorf("unexpected host %s", host)
				}
				// TEST-NET ranges are denied. Use the public_routes test pin.
				return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
			},
			Dial: func(ctx context.Context, network, addr string) (net.Conn, error) {
				if addr != "93.184.216.34:443" {
					return nil, fmt.Errorf("unexpected pin %s", addr)
				}
				return (&net.Dialer{}).DialContext(ctx, network, cdn.Listener.Addr().String())
			},
		}))
	}
	pins, err := guard.browserPins(ctx, nil)
	require.NoError(t, err)
	sess := newCrawlBrowser(crawlTestProfile(t), pins)
	v.sess = sess
	require.NoError(t, sess.Start(ctx))
	defer sess.Stop(context.Background())
	v.configureStates(ctx, d, dir)
	require.NoError(t, guard.install(sess))
	result := crawl.Run(ctx, []string{"/"}, crawl.Budget{MaxPages: 1}, v, nil)
	require.Len(t, result.Visits, 1)
	require.Empty(t, result.Visits[0].Error)
	require.NoError(t, cdp.Run(sess.Context(), cdp.Evaluate(`(()=>{const doc=document.querySelector("#__devtool_content_frame").contentDocument;return doc.defaultView.getComputedStyle(doc.querySelector(".btn")).color})()`, &fixture.color)))
	v.mu.Lock()
	blocked := append([]string(nil), v.blocked...)
	v.mu.Unlock()
	return store.States(), blocked, guard.assets
}

func TestDesignLib_FetchesCDNStylesheetThroughGuard_RealChrome(t *testing.T) {
	sum, blocked, assets := crawlCDNPage(t, cdnLink, true)
	log, fetched, _, _, _, _ := assets.report()
	require.Positive(t, fetched, "%+v", log)
	require.Contains(t, log, designlib.AssetFetch{Status: 200, URL: cdnSheet, Type: "stylesheet", Bytes: len(".btn:hover{background:blue}")})
	require.NotContains(t, strings.Join(blocked, " "), "cdn.test")
	require.Contains(t, sum.Sheets.ViaText, cdnSheet)
	requireButtonHover(t, sum)
}

func requireButtonHover(t *testing.T, sum designlib.StatesSummary) {
	t.Helper()
	for _, family := range sum.Families {
		for _, dim := range family.Dims {
			if dim.ID == "self.pseudo.hover" && dim.BaseClass == "btn" {
				return
			}
		}
	}
	t.Fatalf("missing .btn:hover in %+v", sum)
}

func TestDesignLib_StaticAssetsOff_RefusesCDN_RealChrome(t *testing.T) {
	sum, blocked, _ := crawlCDNPage(t, cdnLink, false)
	require.Contains(t, blocked, cdnSheet)
	require.NotContains(t, sum.Sheets.ViaText, cdnSheet)
}

func TestDesignLib_CDNPostStillRefused_RealChrome(t *testing.T) {
	_, blocked, assets := crawlCDNPage(t, `<script>fetch('https://cdn.test/x', {method:'POST'}).catch(()=>{})</script>`, true)
	require.Contains(t, blocked, "https://cdn.test/x")
	log, _, _, _, _, _ := assets.report()
	require.Empty(t, log)
}

func (fixture *assetPage) requirePaths(t *testing.T, paths ...string) {
	t.Helper()
	for _, path := range paths {
		_, seen := fixture.paths.Load(path)
		require.True(t, seen, "missing CDN request %s", path)
	}
}

func TestDesignLib_CDNImportChainResolvesAgainstSheet_RealChrome(t *testing.T) {
	fixture := &assetPage{cdn: func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		switch r.URL.Path {
		case "/css/main.css":
			io.WriteString(w, `@import "parts/b.css";`)
		case "/css/parts/b.css":
			io.WriteString(w, `@font-face{font-family:F;src:url(../../fonts/f.woff2)} .btn{font-family:F} .btn:hover{color:red}`)
		case "/fonts/f.woff2":
			w.Header().Set("Content-Type", "font/woff2")
			w.Header().Set("Access-Control-Allow-Origin", "*")
			io.WriteString(w, "fixture")
		default:
			http.NotFound(w, r)
		}
	}}
	sum, _, _ := fixture.crawl(t, `<link rel="stylesheet" href="https://cdn.test/css/main.css">`)
	fixture.requirePaths(t, "/css/main.css", "/css/parts/b.css", "/fonts/f.woff2")
	requireButtonHover(t, sum)
	require.Contains(t, sum.Sheets.Refs, designlib.SheetRef{Sheet: "https://cdn.test/css/parts/b.css", Authored: "../../fonts/f.woff2", Resolved: "https://cdn.test/fonts/f.woff2"})
}

func TestDesignLib_CDNRedirectHandedToBrowser_RealChrome(t *testing.T) {
	fixture := &assetPage{cdn: func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/old.css":
			http.Redirect(w, r, "https://cdn.test/new/main.css", http.StatusMovedPermanently)
		case "/new/main.css":
			w.Header().Set("Content-Type", "text/css")
			io.WriteString(w, `.btn{background:url(icon.png)}`)
		case "/new/icon.png":
			w.Header().Set("Content-Type", "image/png")
			png.Encode(w, image.NewRGBA(image.Rect(0, 0, 1, 1)))
		default:
			http.NotFound(w, r)
		}
	}}
	_, _, assets := fixture.crawl(t, `<link rel="stylesheet" href="https://cdn.test/old.css">`)
	fixture.requirePaths(t, "/old.css", "/new/main.css", "/new/icon.png")
	log, _, _, _, _, _ := assets.report()
	require.GreaterOrEqual(t, len(log), 2)
	require.Equal(t, "https://cdn.test/old.css", log[0].URL)
	require.Equal(t, 301, log[0].Status)
	require.Equal(t, "https://cdn.test/new/main.css", log[1].URL)
	require.Equal(t, 200, log[1].Status)
}

type unexpectedAssetFetcher struct{ t *testing.T }

func (f unexpectedAssetFetcher) Fetch(_ context.Context, raw string) (proxy.StaticAsset, error) {
	f.t.Errorf("unexpected static asset fetch %s", raw)
	return proxy.StaticAsset{}, fmt.Errorf("unexpected static asset fetch")
}

func TestDesignLib_SameOriginProxiedAssetUntouched_RealChrome(t *testing.T) {
	fixture := &assetPage{fetcher: unexpectedAssetFetcher{t}, app: func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cdn/proxied.css" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/css")
		io.WriteString(w, `.btn:hover{color:red}`)
	}}
	sum, _, _ := fixture.crawl(t, `<link rel="stylesheet" href="/cdn/proxied.css">`)
	requireButtonHover(t, sum)
}

func TestDesignLib_SRISheetStillLoads_RealChrome(t *testing.T) {
	const sheet = "/* café */\r\n.btn{color:rgb(12,34,56)}\r\n"
	hash := sha512.Sum384([]byte(sheet))
	fixture := &assetPage{cdn: func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		io.WriteString(w, sheet)
	}}
	fixture.crawl(t, fmt.Sprintf(`<link rel="stylesheet" href="%s" integrity="sha384-%s" crossorigin>`, cdnSheet, base64.StdEncoding.EncodeToString(hash[:])))
	require.Equal(t, "rgb(12, 34, 56)", fixture.color)
}

func TestDesignLib_TargetOriginAssetRoutedThroughProxy_RealChrome(t *testing.T) {
	var proxied atomic.Bool
	fixture := &assetPage{fetcher: unexpectedAssetFetcher{t}, app: func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/site.css":
			w.Header().Set("Content-Type", "text/css")
			fmt.Fprintf(w, `.btn{background:url(http://%s/img/dot.png)}`, r.Host)
		case "/img/dot.png":
			proxied.Store(r.Header.Get("X-Forwarded-Host") != "")
			w.Header().Set("Content-Type", "image/png")
			png.Encode(w, image.NewRGBA(image.Rect(0, 0, 1, 1)))
		default:
			http.NotFound(w, r)
		}
	}}
	_, blocked, _ := fixture.crawl(t, `<link rel="stylesheet" href="/site.css">`)
	require.Empty(t, blocked)
	require.True(t, proxied.Load(), "backend did not receive /img/dot.png through the proxy")
}

// crawlTestProfile is a Chrome profile directory for one test. Chrome can
// still be flushing it after Stop returns, which fails t.TempDir's strict
// cleanup, so it is removed with retries instead.
func crawlTestProfile(t *testing.T) string {
	t.Helper()
	profile, err := os.MkdirTemp("", "agnt-crawl-test-*")
	require.NoError(t, err)
	t.Cleanup(func() {
		for i := 0; i < 50 && os.RemoveAll(profile) != nil; i++ {
			time.Sleep(100 * time.Millisecond)
		}
	})
	return profile
}

// The second frame starts after the first loads, so the two requests for
// shared.css cannot be coalesced into a single in-flight request.
func stateFrameBrowser(t *testing.T, body, allowedOrigin string) (context.Context, *designVisitor, *stateSheets) {
	t.Helper()
	designSkipIfNoBrowser(t)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Referrer-Policy", "unsafe-url")
		if r.URL.Path == "/" {
			fmt.Fprint(w, `<!doctype html><iframe id=__devtool_content_frame src="/content" onload="if(!document.getElementById('other')){const el=document.createElement('iframe');el.id='other';el.src='/other';document.body.append(el)}"></iframe>`)
			return
		}
		fmt.Fprint(w, "<!doctype html>"+body)
	}))
	t.Cleanup(app.Close)
	v := &designVisitor{base: app.URL, state: &designCrawlState{}}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	t.Cleanup(cancel)
	guard := guardedCrawl(app.URL, v.blockedNav, func(string) { cancel() })
	if allowedOrigin != "" {
		guard.origins[crawlOrigin(allowedOrigin)] = true
	}
	pins, err := guard.browserPins(ctx, nil)
	require.NoError(t, err)
	v.sess = newCrawlBrowser(crawlTestProfile(t), pins)
	require.NoError(t, v.sess.Start(ctx))
	t.Cleanup(func() { v.sess.Stop(context.Background()) })
	require.NoError(t, guard.install(v.sess))
	nav, stop := context.WithTimeout(v.sess.Context(), designNavTimeout)
	t.Cleanup(stop)
	require.NoError(t, cdp.Run(nav, css.Enable()))
	v.cssEnabled = true
	headers := listenStateSheets(nav)
	require.NoError(t, cdp.Run(nav, cdp.Navigate(app.URL)))
	stateCrawls.Store(v, &stateCrawl{rules: designlib.StateRuleIndex{}})
	t.Cleanup(func() { stateCrawls.Delete(v) })
	return nav, v, headers
}

func TestDesignLib_StatesCrossFrameTextNotLeaked_RealChrome(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Vary", "Referer")
		if strings.HasSuffix(r.Referer(), "/other") {
			fmt.Fprint(w, ".btn{color:blue}.btn:active{color:red}")
		} else {
			fmt.Fprint(w, ".btn{color:red}.btn:hover{color:blue}")
		}
	}))
	t.Cleanup(origin.Close)
	href := origin.URL + "/shared.css"
	ctx, v, headers := stateFrameBrowser(t, `<link rel="stylesheet" href="`+href+`"><button class="btn">OK</button>`, origin.URL)
	// Confirm that both different responses applied and CDP saw both headers.
	require.Eventually(t, func() bool {
		var ready bool
		err := cdp.Run(ctx, cdp.Evaluate(`(()=>{const color=id=>{const win=document.getElementById(id)?.contentWindow;
   const b=win?.document.querySelector(".btn");return b&&win.getComputedStyle(b).color};
   return color("__devtool_content_frame")==="rgb(255, 0, 0)"&&color("other")==="rgb(0, 0, 255)"})()`, &ready))
		headers.mu.Lock()
		defer headers.mu.Unlock()
		frames := map[string]bool{}
		for _, h := range headers.headers {
			if h.SourceURL == href {
				frames[string(h.FrameID)] = true
			}
		}
		return err == nil && ready && len(frames) == 2
	}, 10*time.Second, 50*time.Millisecond)
	obs := designlib.PageObs{V: 1, URL: "/", Components: []designlib.PageComponent{{Family: "btn", FP: "v", Sel: ".btn"}}}
	page := v.extractStates(ctx, obs, headers)
	require.Empty(t, page.Failure)
	require.Contains(t, page.Sheets.ViaText, href)
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	st.AddWithStates(obs, time.Now(), page)
	sum := st.States()
	require.Len(t, sum.Families, 1)
	require.Len(t, sum.Families[0].Dims, 1)
	require.Equal(t, "self.pseudo.hover", sum.Families[0].Dims[0].ID)
}

func TestDesignLib_StatesBudgetRefundOnFailure_RealChrome(t *testing.T) {
	ctx, v, headers := stateFrameBrowser(t, `<style>.btn:hover{color:red}</style><button class=btn>OK</button>`, "")
	var world stateWorld
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(world.create)))
	v.indexedRules = designlib.MaxStateRules - 1
	failed := v.evaluateStates(ctx, world, `(()=>{throw Error("intentional evaluation failure")})()`, "/bad", designlib.StateRuleIndex{})
	require.Equal(t, "evaluate failed", failed.Failure)
	require.Equal(t, designlib.MaxStateRules-1, v.indexedRules)
	next := v.extractStates(ctx, designlib.PageObs{V: 1, URL: "/next"}, headers)
	require.Empty(t, next.Failure)
	require.Equal(t, 1, next.Counts["rules"])
	require.Zero(t, next.Counts["notIndexed"])
	require.Equal(t, designlib.MaxStateRules, v.indexedRules)
}

// Use the actual family and fingerprints selected by the multi-route crawl.
// Harbor's site.css has only two state rules. In particular, the placeholder
// pseudo-element is static, the disclosure summary is a box, and the primary
// link is a button. Include the empty variants so unexpected evidence fails too.
func checkHarborStates(t *testing.T, reopened *designlib.Store) {
	t.Helper()
	type dim struct {
		ID, Kind, Anchor, Confidence string
		Values                       []string
	}
	type variant struct {
		Anchors   []string
		Dims      []dim
		Witnesses []string
	}
	type family struct {
		Dims     []dim
		Variants map[string]variant
	}
	static := func(name string, anchors ...string) family {
		return family{Variants: map[string]variant{name: {Anchors: anchors}}}
	}
	primary := []dim{
		{"self.pseudo.focus", "pseudo", "self", "high", []string{"off", "on"}},
		{"self.pseudo.hover", "pseudo", "self", "high", []string{"off", "on"}},
	}
	// Keys are the family FNVs of the reviewed structures in design-lib.js.
	// Use variant names within a family to avoid platform font/height hashes.
	want := map[string]family{
		"e60a90c0": static("site-header", "site-header"),
		"e3d556c4": static("site-nav", "site-nav"),
		"01bd7f60": static("site-footer", "site-footer"),
		"69dac823": {Variants: map[string]variant{"logo": {Anchors: []string{"logo"}}}}, // nav and footer links below
		"e9c66f69": static("card", "card"),
		"ce3f0de0": static("summary", "summary"),
		"a9d419d2": static("btn-ghost", "btn", "btn-ghost"), // details summary
		"7f263ed4": static("menu-panel", "menu-panel"),
		"704ba614": {Variants: map[string]variant{"badge": {Anchors: []string{"badge"}}, "promo": {Anchors: []string{"promo"}}}},
		"3c55f0ed": static("input", "input"), // text
		"d0f3ee3a": static("input", "input"), // date
		"ba474689": static("table", "table"),
		"75cbb6e7": {Dims: primary, Variants: map[string]variant{
			"btn-ghost": {Anchors: []string{"btn", "btn-ghost"}},
			"pay-btn":   {Anchors: []string{"pay-btn"}},
			"btn-primary": {Anchors: []string{"btn", "btn-primary"}, Dims: primary, Witnesses: []string{
				".btn-primary:focus self.pseudo.focus=on",
				".btn-primary:hover self.pseudo.hover=on",
			}},
		}},
	}
	want["69dac823"].Variants["link #64748b"] = variant{}
	want["69dac823"].Variants["link #2563eb"] = variant{}
	// The crawl opens the account menu, so its items are a link variant too.
	want["69dac823"].Variants["menu-item"] = variant{Anchors: []string{"menu-item"}}

	names := map[string]string{}
	merged, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	for _, page := range reopened.Pages() {
		require.NotNil(t, page.States, page.Route)
		require.Empty(t, page.States.Sheets.Unread, page.Route)
		merged.AddWithStates(page.Obs, page.VisitedAt, page.States)
		for _, c := range page.Obs.Components {
			name := c.Name
			if name == "link" {
				name += " " + c.Style.Color
			}
			names[c.FP] = name
		}
	}
	states := reopened.States()
	require.Equal(t, merged.States(), states)
	require.True(t, states.Complete, "%v", states.Cuts)
	require.Empty(t, states.Cuts)
	for _, key := range []string{"notIndexed", "witnessesCut", "mergeRecordsCut", "dimsCut", "valuesCut", "rejectedDims", "classCountsCut", "refsCut"} {
		require.Zero(t, states.Counts[key], key)
	}
	require.Empty(t, states.FailedPages)
	require.Empty(t, states.Unresolved)
	require.Empty(t, states.Global)
	require.Zero(t, states.UnresolvedVariants)
	dimensions := func(ds []designlib.Dimension) []dim {
		var result []dim
		for _, d := range ds {
			require.Equal(t, 1, d.Rules, d.ID)
			result = append(result, dim{d.ID, d.Kind, d.Anchor, d.Confidence, d.Values})
		}
		return result
	}
	got := map[string]family{}
	for _, f := range states.Families {
		require.NotContains(t, got, f.Family)
		actual := family{Dims: dimensions(f.Dims), Variants: map[string]variant{}}
		for _, v := range f.Variants {
			name := names[v.FP]
			require.NotEmpty(t, name, v.FP)
			require.NotContains(t, actual.Variants, name, f.Family)
			item := variant{Anchors: v.Anchors, Dims: dimensions(v.Dims)}
			for _, w := range v.Witnesses {
				require.Empty(t, w.At)
				require.Empty(t, w.PseudoElement)
				var assignments []string
				for _, a := range w.All {
					assignments = append(assignments, a.ID+"="+a.Value)
				}
				item.Witnesses = append(item.Witnesses, w.Selector+" "+strings.Join(assignments, " "))
			}
			sort.Strings(item.Witnesses)
			actual.Variants[name] = item
		}
		got[f.Family] = actual
	}
	require.Equal(t, want, got)
}

func TestDesignLib_StatesLookupVisitedAndBounded_RealChrome(t *testing.T) {
	ctx, _, _ := stateFrameBrowser(t, `<style>.btn{}</style>`, "")
	var world stateWorld
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(world.create)))
	// A real CSSOM sheet can recur through adoption or imports. Supply a
	// cycle explicitly because Chrome also breaks cycles during loading.
	var lookup stateLookup
	require.NoError(t, cdp.Run(ctx, world.evaluate(`(()=>{
	const root=document.styleSheets[0];
	const sheets=[root];
	for (let i=0;i<150;i++) {
		const sheet=new CSSStyleSheet();
		Object.defineProperties(sheet,{
			href:{value:"https://example.test/"+i+"/"+"x".repeat(i===0?2049:2000)},
			cssRules:{get(){throw new DOMException("unread","SecurityError")}}
		});
		sheets.push(sheet);
	}
	Object.defineProperty(root,"cssRules",{value:sheets.map(styleSheet=>({styleSheet}))});
	return `+unreadStateSheets+`;
	})()`, &lookup)))
	require.NotEmpty(t, lookup.URLs)
	require.Equal(t, 150, len(lookup.URLs)+lookup.Cut)
	require.Greater(t, lookup.Cut, 1)
	for _, u := range lookup.URLs {
		require.LessOrEqual(t, len(u), 2048)
	}
	raw, err := json.Marshal(lookup)
	require.NoError(t, err)
	require.LessOrEqual(t, len(raw), 256<<10)
}

func TestDesignLib_StatesClosedShadowSheet_RealChrome(t *testing.T) {
	ctx, v, headers := stateFrameBrowser(t, `<style>.btn:hover{color:red}</style><div id=host></div><button class=btn></button>
    <script>document.querySelector('#host').attachShadow({mode:'closed'}).innerHTML='<style>.btn:active{color:blue}</style>'</script>`, "")
	page := v.extractStates(ctx, designlib.PageObs{V: 1, URL: "/"}, headers)
	require.Empty(t, page.Failure)
	require.Equal(t, 1, page.Sheets.Read)
	require.Len(t, page.Sheets.Unread, 1)
	require.Contains(t, page.Sheets.Unread[0], "not reachable: inline:style#")
	require.Equal(t, 1, page.Counts["unread"])
}

// The same visitor and its rule index span three client-side routes. The
// shared sheet remains readable even after the second route fills the index.
func TestDesignLib_StatesRuleCeilingAcrossRoutes_RealChrome(t *testing.T) {
	ctx, v, headers := stateFrameBrowser(t, `<style>.btn:focus{}</style><style id="route"></style><button class=btn></button>`, "")
	store, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	for _, tc := range []struct {
		path                string
		n, indexed, skipped int
	}{
		{"/first", 24999, 25000, 0},
		{"/second", 25001, 50000, 1},
		{"/third", 1, 50000, 1},
	} {
		var world stateWorld
		var count int
		script := fmt.Sprintf(`(()=>{
			history.replaceState(null, "", %q);
			const sheet = document.querySelector('#route');
			sheet.textContent = Array.from({length:%d}, (_,i) => {
				if (i === 24999) return ".btn:hover{}";
				if (i === 25000) return ".btn:disabled{}";
				return "." + location.pathname.slice(1) + i + "{}";
			}).join("");
			return sheet.sheet.cssRules.length;
		})()`, tc.path, tc.n)
		require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(world.create)))
		require.NoError(t, cdp.Run(ctx, world.evaluate(script, &count)))
		require.Equal(t, tc.n, count)
		obs := designlib.PageObs{V: 1, URL: tc.path, Components: []designlib.PageComponent{{Family: "button", FP: "v", Sel: ".btn"}}}
		page := v.extractStates(ctx, obs, headers)
		require.Empty(t, page.Failure)
		require.Equal(t, tc.indexed, v.indexedRules)
		require.Equal(t, tc.skipped, page.Counts["notIndexed"])
		require.Len(t, page.RuleKeys, tc.n+1-tc.skipped)
		store.AddWithStates(obs, time.Now(), page)
	}
	sum := store.States()
	require.False(t, sum.Complete)
	require.Len(t, sum.RuleKeys, 50000)
	require.Equal(t, 2, sum.Counts["notIndexed"])
	require.Len(t, sum.Families[0].Dims, 2)
	require.Equal(t, "self.pseudo.focus", sum.Families[0].Dims[0].ID)
	require.Equal(t, "self.pseudo.hover", sum.Families[0].Dims[1].ID)
}

func TestDesignLib_StatesIgnoreBrowserDimensions_RealChrome(t *testing.T) {
	ctx, v, _ := stateFrameBrowser(t, `<button></button>`, "")
	var world stateWorld
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(world.create)))
	p := v.evaluateStates(ctx, world, `({spent:0,ruleKeys:[],counts:{rules:0},variants:[
		{family:"button",fp:"v",examples:1,dims:[{id:"self.pseudo.hover",anchor:"self",kind:"pseudo",row:4,values:["off","on"],rules:1}]}
	]})`, "/", designlib.StateRuleIndex{})
	require.Empty(t, p.Failure)
	require.Len(t, p.Variants, 1)
	require.Empty(t, p.Variants[0].Dims)
}

func TestDesignLib_StatesDisclosureSheetAndDiscoveryFailure_RealChrome(t *testing.T) {
	ctx, v, headers := stateFrameBrowser(t, `<details open><summary>More</summary>Text</details><style>button:hover{color:red}</style>`, "")
	obs := designlib.PageObs{V: 1, URL: "/"}
	store, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	for _, failed := range []bool{false, true} {
		// Simulate failed pre-navigation enable followed by a successful retry.
		state, _ := stateCrawls.Load(v)
		state.(*stateCrawl).headerDiscoveryFailed = failed
		page := v.extractStates(ctx, obs, headers)
		require.Empty(t, page.Failure)
		require.Empty(t, page.Sheets.Unread)
		require.Len(t, page.GlobalWitnesses, 1)
		store.AddWithStates(obs, time.Now(), page)
		sum := store.States()
		require.Equal(t, !failed, sum.Complete, "%v", sum.Cuts)
		if failed {
			require.Contains(t, sum.Cuts, "1 headerDiscoveryCut")
		}
	}
}
