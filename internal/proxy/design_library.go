package proxy

import (
	"net/http"
	"os"
	"strings"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// designLibSource is how the proxy reaches its project's design library: the
// daemon owns the store (the crawl writes it); the proxy only renders it.
type designLibSource struct {
	open    func() (*designlib.Store, error)
	allowed func() bool // the Pro check (component_extract), made per request
	name    string
}

// SetDesignLibrary mounts the project's design library at
// designlib.ViewPath. allowed is checked on every request, so a licence
// installed or removed while the proxy runs takes effect at once. nil open
// unmounts it.
func (ps *ProxyServer) SetDesignLibrary(open func() (*designlib.Store, error), allowed func() bool, name string) {
	if open == nil {
		ps.designLib.Store(nil)
		return
	}
	ps.designLib.Store(&designLibSource{open: open, allowed: allowed, name: name})
}

// serveDesignLibrary serves the library page and its component screenshots
// to trusted callers. The page runs no script (designlib.ViewCSP).
func (ps *ProxyServer) serveDesignLibrary(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if !ps.httpCallerTrusted(r) {
		http.Error(w, "agnt design library: "+privilegedRefusalMessage, http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	src := ps.designLib.Load()
	if src == nil {
		http.Error(w, "agnt design library: not available on this proxy", http.StatusNotFound)
		return
	}
	if src.allowed == nil || !src.allowed() { // no licence check wired: closed
		http.Error(w, "agnt design library: part of agnt Pro (component_extract). `agnt license status` shows what is installed.", http.StatusPaymentRequired)
		return
	}
	st, err := src.open()
	if err != nil {
		http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
		return
	}
	switch {
	case r.URL.Path == designlib.ViewPath:
		nonce := designlib.NewNonce()
		page, err := designlib.RenderLibraryView(st, src.name, nonce, r.URL.Query())
		if err != nil {
			http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", designlib.ViewCSP(nonce))
		w.Write(page)
	case strings.HasPrefix(r.URL.Path, designlib.ShotsPath):
		file := st.ShotFile(strings.TrimPrefix(r.URL.Path, designlib.ShotsPath))
		if file == "" {
			http.Error(w, "agnt design library: no such screenshot", http.StatusNotFound)
			return
		}
		data, err := os.ReadFile(file)
		if err != nil {
			http.Error(w, "agnt design library: no such screenshot", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Content-Security-Policy", "default-src 'none'")
		w.Write(data)
	default:
		http.Error(w, "agnt design library: no such path", http.StatusNotFound)
	}
}
