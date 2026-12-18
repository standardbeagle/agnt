package proxy

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

// The on-demand style editor is served from the proxy's reserved /__devtool/
// subtree: the current hash is immutable-cacheable, an old hash still gets
// the current editor but is never cached under that name.
func TestStyleEditorAssetIsServed(t *testing.T) {
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		handleInstrumentationAsset(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}

	cur := get(scripts.StyleEditorAssetPath())
	if cur.Code != http.StatusOK {
		t.Fatalf("GET %s = %d, want 200", scripts.StyleEditorAssetPath(), cur.Code)
	}
	if !strings.Contains(cur.Header().Get("Cache-Control"), "immutable") {
		t.Errorf("current editor asset must be immutable-cacheable, got %q", cur.Header().Get("Cache-Control"))
	}
	if !strings.Contains(cur.Body.String(), "__register(publicApi)") {
		t.Error("served body is not the style editor")
	}

	old := get(scripts.StyleEditorAssetPrefix + "0000000000000000.js")
	if old.Code != http.StatusOK {
		t.Fatalf("an old editor hash = %d, want 200 (the current editor)", old.Code)
	}
	if got := old.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("an old editor hash must not be cached under its name, got %q", got)
	}

	if bad := get(scripts.StyleEditorAssetPrefix + "abc.css"); bad.Code != http.StatusNotFound {
		t.Errorf("a non-.js path under the editor prefix = %d, want 404", bad.Code)
	}
}
