//go:build chromee2e

package daemon

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/require"
)

type plantedDrift struct {
	ID, Route, Class, What, Got, Want string
}

// larkfieldSite serves the spacing fixture; drift=false serves the same pages
// without the planted slips.
func larkfieldSite(t *testing.T, drift *atomic.Bool) *httptest.Server {
	t.Helper()
	dir := filepath.Join("..", "coverage", "designlib", "testdata", "larkfield")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.Trim(r.URL.Path, "/")
		if name == "" {
			name = "index"
		}
		if strings.HasSuffix(name, ".css") {
			w.Header().Set("Content-Type", "text/css")
			if name == "drift.css" && !drift.Load() {
				return
			}
		} else {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			name += ".html"
		}
		b, err := os.ReadFile(filepath.Join(dir, filepath.Base(name)))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, string(b))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func crawlLarkfield(t *testing.T, name string, drift *atomic.Bool) (designlib.Summary, string) {
	t.Helper()
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	_, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart(name, larkfieldSite(t, drift).URL, 0, 0, dir)
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}
	r, err := c.DesignLibrary("CRAWL", scope, map[string]interface{}{"max_pages": 30})
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		st, err := c.DesignLibrary("STATUS", scope, nil)
		require.NoError(t, err)
		return !st["crawl"].(map[string]interface{})["running"].(bool)
	}, 3*time.Minute, 300*time.Millisecond)
	out, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "all"})
	require.NoError(t, err)
	raw, err := json.MarshalIndent(out["library"], "", " ")
	require.NoError(t, err)
	var s designlib.Summary
	require.NoError(t, json.Unmarshal(raw, &s))
	require.Len(t, s.Routes, 7, "gaps: %v", s.Gaps)
	if shots := os.Getenv("AGNT_DESIGNLIB_SHOTS"); shots != "" {
		captureLibraryView(t, r["view"].(string), filepath.Join(shots, name))
		require.NoError(t, os.WriteFile(filepath.Join(shots, name, "library.json"), raw, 0o644))
		savePages(t, r["view"].(string), filepath.Join(shots, name, "served"))
	}
	return s, r["view"].(string)
}

func TestDesignLib_SpacingDrift_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var truth []plantedDrift
	raw, err := os.ReadFile(filepath.Join("..", "coverage", "designlib", "testdata", "larkfield", "truth.json"))
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(raw, &truth))

	var clean, drift atomic.Bool
	drift.Store(true)
	cs, _ := crawlLarkfield(t, "clean", &clean)
	for _, o := range cs.Outliers {
		t.Errorf("false alarm on the clean site: %s %s, %s", o.Kind, o.Value, o.Why)
	}
	for _, g := range cs.Differences {
		t.Errorf("false alarm on the clean site: %s %s, %+v", g.Selector, g.Prop, g.Versions)
	}
	s, view := crawlLarkfield(t, "drift", &drift)
	for _, g := range s.Differences {
		for _, v := range g.Versions {
			t.Logf("reported: %s %s %s -> %q (%s) %v copy=%v fix=%q", g.Selector, g.Prop, v.Value, v.Instead, v.Sides, v.Routes, v.HasCopy, v.Fix)
			if !v.HasCopy {
				t.Errorf("no saved copy of %s %s %s", g.Selector, g.Prop, v.Value)
			}
			if !plantedVersion(truth, g, v) {
				t.Errorf("not planted: %s %s %s", g.Selector, g.Prop, v.Value)
			}
		}
	}
	var priceCard string
	for _, p := range truth {
		fp := reportsDrift(s, p)
		if fp == "" {
			t.Errorf("missed %s on %s: %s is %s, elsewhere %s", p.ID, p.Route, p.What, p.Got, p.Want)
		}
		if p.ID == "card-step" {
			priceCard = fp
		}
	}
	require.NotEmpty(t, priceCard)
	checkLiveMerge(t, strings.TrimSuffix(view, designlib.ViewPath)+designlib.LivePath+priceCard, &drift)
}

// checkLiveMerge drives the live page: it previews the merge on the running
// app, and notices when the app's own CSS has been merged.
func checkLiveMerge(t *testing.T, url string, drift *atomic.Bool) {
	t.Helper()
	opts := append(cdp.DefaultExecAllocatorOptions[:], cdp.WindowSize(1000, 800)) // narrower than the crawl's 1280: .price-card's rule is for wide windows
	if os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1" {
		opts = append(opts, cdp.NoSandbox)
	}
	alloc, cancel := cdp.NewExecAllocator(context.Background(), opts...)
	defer cancel()
	ctx, cancel2 := cdp.NewContext(alloc)
	defer cancel2()
	ctx, cancel3 := context.WithTimeout(ctx, 60*time.Second)
	defer cancel3()
	said := func(text string) cdp.Action {
		return cdp.Poll(`document.getElementById("said").textContent.indexOf(`+strconv.Quote(text)+`)>=0`, nil, cdp.WithPollingTimeout(15*time.Second))
	}
	padding := `(function(){var f=document.getElementById("app");return f.contentWindow.getComputedStyle(f.contentDocument.querySelector(".price-card")).paddingTop})()`
	shot := func(name string) cdp.Action {
		return cdp.ActionFunc(func(ctx context.Context) error {
			dir := os.Getenv("AGNT_DESIGNLIB_SHOTS")
			if dir == "" {
				return nil
			}
			var buf []byte
			if err := cdp.CaptureScreenshot(&buf).Do(ctx); err != nil {
				return err
			}
			return os.WriteFile(filepath.Join(dir, name), buf, 0o644)
		})
	}
	var before, preview, status, since string
	err := cdp.Run(ctx, cdp.Navigate(url), said("20px. The usual is 24px"), cdp.Evaluate(padding, &before), shot("live-as-is.png"),
		cdp.Click("#pick button:nth-child(2)"), said("Preview:"), cdp.Evaluate(padding, &preview), shot("live-preview.png"),
		// Negative check: over several looks, the preview is never taken for a
		// merge, although .card has a transition.
		cdp.Evaluate(`window.saidSince=[];new MutationObserver(function(){saidSince.push(document.getElementById("said").textContent)}).observe(document.getElementById("said"),{childList:true,characterData:true,subtree:true});1`, nil),
		cdp.Sleep(1800*time.Millisecond), cdp.Evaluate(`saidSince.join("\n")`, &since),
		cdp.Text("#said", &status))
	require.NoError(t, err, status)
	require.Equal(t, "20px", before)
	require.Equal(t, "24px", preview)
	require.Empty(t, since, "the page changed its mind about a preview")
	drift.Store(false)
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`document.getElementById("app").contentWindow.location.reload()`, nil), said("Merged in your code"), shot("live-merged.png")))
}

// reportsDrift wants the right place, the wrong value and the right one, and
// returns the version that says so.
func reportsDrift(s designlib.Summary, p plantedDrift) string {
	for _, g := range s.Differences {
		for _, v := range g.Versions {
			if plantedVersion([]plantedDrift{p}, g, v) {
				return v.FP
			}
		}
	}
	return ""
}

func plantedVersion(truth []plantedDrift, g designlib.SpacingGroup, v designlib.SpacingVersion) bool {
	for _, p := range truth {
		for _, c := range v.Changes {
			if g.Split {
				// Without a usual value both sides are shown; the other
				// one is no slip of its own.
				for _, o := range g.Versions {
					if o.Value == p.Got && slices.Contains(o.Routes, p.Route) && (c.Got == p.Got || c.Got == p.Want) {
						return true
					}
				}
			} else if c.Got == p.Got && c.Want == p.Want && slices.Contains(v.Routes, p.Route) {
				return true
			}
		}
	}
	return false
}

// savePages keeps the library page with every copy and live page it links to,
// as served, so the result can be looked at without a daemon.
func savePages(t *testing.T, view, out string) {
	t.Helper()
	base := strings.TrimSuffix(view, designlib.ViewPath)
	save := func(path, file string) string {
		resp, err := http.Get(base + path)
		require.NoError(t, err)
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Equal(t, 200, resp.StatusCode, path)
		require.NoError(t, os.MkdirAll(filepath.Dir(filepath.Join(out, file)), 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(out, file), b, 0o644))
		return string(b)
	}
	page := save(designlib.ViewPath, "index.html")
	for _, path := range regexp.MustCompile(`"(`+designlib.ViewPath+`(?:snapshot|live)/[0-9a-f]{8}(?:\?merged=1)?)"`).FindAllStringSubmatch(page, -1) {
		name := strings.TrimPrefix(path[1], designlib.ViewPath)
		save(path[1], strings.Replace(name, "?merged=1", "-merged", 1)+".html")
	}
}
