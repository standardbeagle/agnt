//go:build chromee2e

package daemon

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/require"
)

type plantedDrift struct {
	ID, Route, Class, What, Got, Want string
}

// larkfieldSite serves the spacing fixture; drift=false serves the same pages
// without the planted slips.
func larkfieldSite(t *testing.T, drift bool) *httptest.Server {
	t.Helper()
	dir := filepath.Join("..", "coverage", "designlib", "testdata", "larkfield")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.Trim(r.URL.Path, "/")
		if name == "" {
			name = "index"
		}
		if strings.HasSuffix(name, ".css") {
			w.Header().Set("Content-Type", "text/css")
			if name == "drift.css" && !drift {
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

func crawlLarkfield(t *testing.T, name string, drift bool) designlib.Summary {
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
	}
	return s
}

func TestDesignLib_SpacingDrift_RealChrome(t *testing.T) {
	designSkipIfNoBrowser(t)
	var truth []plantedDrift
	raw, err := os.ReadFile(filepath.Join("..", "coverage", "designlib", "testdata", "larkfield", "truth.json"))
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(raw, &truth))

	clean := crawlLarkfield(t, "clean", false)
	for _, o := range clean.Outliers {
		t.Errorf("false alarm on the clean site: %s %s, %s", o.Kind, o.Value, o.Why)
	}
	s := crawlLarkfield(t, "drift", true)
	for _, o := range s.Outliers {
		t.Logf("reported: %s %q -> %q (%s) %v: %s", o.Kind, o.Value, o.Nearest, o.Confidence, o.Routes, o.Why)
	}
	for _, p := range truth {
		if !reportsDrift(s, p) {
			t.Errorf("missed %s on %s: %s is %s, elsewhere %s", p.ID, p.Route, p.What, p.Got, p.Want)
		}
	}
}

// reportsDrift wants the right place, the wrong value and the right one.
func reportsDrift(s designlib.Summary, p plantedDrift) bool {
	for _, o := range s.Outliers {
		b, _ := json.Marshal(o)
		text := string(b)
		for _, r := range o.Routes {
			if r == p.Route && strings.Contains(text, p.Got) && strings.Contains(text, p.Want) {
				return true
			}
		}
	}
	return false
}
