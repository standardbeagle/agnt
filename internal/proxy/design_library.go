package proxy

import (
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// DesignLibraryHooks connect a proxy's library page to the daemon, which
// owns the stores and the crawl; the proxy only renders. Each crawl hook
// chooses the caller's store itself, so the page meets the daemon's gate.
type DesignLibraryHooks struct {
	Name string
	// Project is the project's directory, where saved libraries are. Empty: no
	// library can be recorded on this proxy.
	Project string
	// Library opens a library by name: a saved one, or the project's own for
	// "" and designlib.CurrentLibrary. Reading needs no licence.
	Library func(name string) (*designlib.Store, error)
	// MayRecord refuses when no licence grants recording.
	MayRecord func() error
	Open      func() (*designlib.Store, error) // the Pro library
	OpenFree  func() (*designlib.Store, error) // the one-component store
	Allowed   func() bool                      // component_extract, per request
	// StoredPlan is a plan from stored readings, nil when only reading the
	// page can plan. It never starts anything.
	StoredPlan func(family, path string) (*designlib.CrawlPlan, error)
	// Start begins a crawl of one component (plan: read and plan only) and
	// returns the run's id.
	Start  func(family, selector, path string, plan bool) (string, error)
	Stop   func() error
	Status func() *designlib.CrawlProgress
}

// SetDesignLibrary mounts the project's design library at
// designlib.ViewPath. Allowed is checked on every request, so a licence
// installed or removed while the proxy runs takes effect at once. nil
// unmounts it.
func (ps *ProxyServer) SetDesignLibrary(h *DesignLibraryHooks) {
	if h == nil || h.Open == nil {
		ps.designLib.Store(nil)
		return
	}
	ps.designLib.Store(h)
}

const designCrawlActionPath = designlib.ViewPath + "crawl"

// maxDesignActionBody caps a crawl page form post.
const maxDesignActionBody = 8 << 10

// serveDesignLibrary serves the library page, its crawl page and its
// screenshots to trusted callers. The pages run no script
// (designlib.ViewCSP); the crawl page's buttons are same-origin posts.
func (ps *ProxyServer) serveDesignLibrary(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if !ps.httpCallerTrusted(withoutNullOrigin(r)) {
		http.Error(w, "agnt design library: "+privilegedRefusalMessage, http.StatusForbidden)
		return
	}
	src := ps.designLib.Load()
	if src == nil {
		http.Error(w, "agnt design library: not available on this proxy", http.StatusNotFound)
		return
	}
	licensed := src.Allowed != nil && src.Allowed()
	if r.URL.Path == designCrawlActionPath {
		ps.serveDesignCrawlAction(w, r, src, !licensed)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	if name := r.URL.Query().Get("library"); name != "" && src.Library != nil {
		serveSavedDesignLibrary(w, r, src, name)
		return
	}
	st, ok := openDesignStore(w, src, !licensed)
	if !ok {
		return
	}
	switch {
	case r.URL.Path == designlib.ViewPath:
		query := r.URL.Query()
		if query.Has("crawl") {
			ps.serveDesignCrawlPage(w, r, src, st, !licensed, "", http.StatusOK)
			return
		}
		if !licensed && !holdsFamily(st, query.Get("matrix")) {
			// The library's home is, for this caller, the one component kept.
			if comps := st.Summary().Components; len(comps) == 1 && !query.Has("matrix") {
				http.Redirect(w, r, designlib.ViewPath+"?matrix="+url.QueryEscape(comps[0].Family)+"#matrix", http.StatusSeeOther)
				return
			}
			designLibProRefusal(w)
			return
		}
		nonce := designlib.NewNonce()
		page, err := designlib.RenderLibraryView(st, src.Name, nonce, query)
		if err != nil {
			http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
			return
		}
		writeDesignPage(w, nonce, page, http.StatusOK)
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
	case strings.HasPrefix(r.URL.Path, designlib.SnapPath), strings.HasPrefix(r.URL.Path, designlib.LivePath):
		if !licensed {
			designLibProRefusal(w)
			return
		}
		serveDesignDifference(w, r, src.Name, st)
	default:
		http.Error(w, "agnt design library: no such path", http.StatusNotFound)
	}
}

// serveSavedDesignLibrary serves a library recorded by walking the app: its
// page, and the page that shows one of its elements on the running app. Both
// stay readable without a licence.
func serveSavedDesignLibrary(w http.ResponseWriter, r *http.Request, src *DesignLibraryHooks, name string) {
	st, err := designlib.OpenSaved(src.Project, name)
	if err != nil {
		http.Error(w, "agnt design library: "+err.Error(), http.StatusNotFound)
		return
	}
	switch {
	case r.URL.Path == designlib.ViewPath:
		nonce := designlib.NewNonce()
		page, err := designlib.RenderView(st.Summary(), src.Name, nonce)
		if err != nil {
			http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
			return
		}
		writeDesignPage(w, nonce, page, http.StatusOK)
	case strings.HasPrefix(r.URL.Path, designlib.LivePath):
		serveDesignDifference(w, r, src.Name, st)
	default:
		http.Error(w, "agnt design library: a saved library has no such path", http.StatusNotFound)
	}
}

// serveDesignDifference serves one spacing difference: its saved copy, which
// is app markup under a policy that runs no script, or the page that shows it
// on the running app.
func serveDesignDifference(w http.ResponseWriter, r *http.Request, name string, st *designlib.Store) {
	const gone = "agnt design library: this difference is not in the library any more"
	sum := st.Summary()
	if fp, ok := strings.CutPrefix(r.URL.Path, designlib.LivePath); ok {
		nonce := designlib.NewNonce()
		page, err := designlib.RenderLive(sum, fp, name, nonce, func(path string) string {
			path, frag, hash := strings.Cut(path, "#") // a hash route keeps its fragment last
			src := contentFrameSrc(path, frameIDForPath(path))
			if hash {
				src += "#" + frag
			}
			return src
		})
		if err != nil {
			http.Error(w, gone, http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", designlib.LiveCSP(nonce))
		w.Write(page)
		return
	}
	fp := strings.TrimPrefix(r.URL.Path, designlib.SnapPath)
	g, v, _ := sum.FindDifference(fp)
	if g == nil {
		http.Error(w, gone, http.StatusNotFound)
		return
	}
	sn, err := st.Snapshot(fp)
	if err != nil {
		http.Error(w, "agnt design library: "+err.Error(), http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", designlib.SnapshotCSP)
	w.Write(designlib.RenderSnapshot(sn, g.Prop, v.Changes, r.URL.Query().Has("merged")))
}

// withoutNullOrigin drops the "Origin: null" a browser sends with a form post
// from a page whose Referrer-Policy is no-referrer (this page's own, and any
// app page Inspect posts from), when the browser itself labels the request
// same-origin. Page script cannot set Sec-Fetch-Site, and an opaque origin
// such as a sandboxed frame is labelled cross-site, so this vouches for no
// one else; every other rule of httpCallerTrusted still applies.
func withoutNullOrigin(r *http.Request) *http.Request {
	if r.Header.Get("Origin") != "null" || !strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "same-origin") {
		return r
	}
	c := r.Clone(r.Context())
	c.Header.Del("Origin")
	return c
}

// openDesignStore opens the caller's store: the library when licensed,
// otherwise the one-component store. Without one wired the page is closed.
func openDesignStore(w http.ResponseWriter, src *DesignLibraryHooks, free bool) (*designlib.Store, bool) {
	open := src.Open
	if free {
		open = src.OpenFree
	}
	if open == nil {
		designLibProRefusal(w)
		return nil, false
	}
	st, err := open()
	if err != nil {
		http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
		return nil, false
	}
	return st, true
}

func designLibProRefusal(w http.ResponseWriter) {
	http.Error(w, "agnt design library: part of agnt Pro (component_extract). `agnt license status` shows what is installed. A library crawled before stays readable: design_library {action: \"summary\"} and {action: \"export\"}. "+designlib.FreeOption, http.StatusPaymentRequired)
}

func holdsFamily(st *designlib.Store, family string) bool {
	return family != "" && slices.ContainsFunc(st.Summary().Components, func(c designlib.Component) bool { return c.Family == family })
}

func writeDesignPage(w http.ResponseWriter, nonce string, page []byte, status int) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", designlib.ViewCSP(nonce))
	w.WriteHeader(status)
	w.Write(page)
}

// crawlPageURL is the crawl page a form post answers with.
func crawlPageURL(family, selector, path, run string) string {
	v := url.Values{}
	if family != "" {
		v.Set("crawl", family)
	} else {
		v.Set("crawl", "1")
	}
	if selector != "" {
		v.Set("selector", selector)
	}
	if path != "" {
		v.Set("path", path)
	}
	if run != "" {
		v.Set("run", run)
	}
	return designlib.ViewPath + "?" + v.Encode()
}

// serveDesignCrawlPage renders ?crawl=: the plan before a start, a run's
// progress, its failure, or, once the run named by run= has published, a
// redirect to the component's matrix. Without run= a finished run is not
// followed, so a later visit shows the plan again.
func (ps *ProxyServer) serveDesignCrawlPage(w http.ResponseWriter, r *http.Request, src *DesignLibraryHooks, st *designlib.Store, free bool, refusal string, code int) {
	q := r.URL.Query()
	family, selector, path, run := q.Get("crawl"), q.Get("selector"), q.Get("path"), q.Get("run")
	if family == "1" {
		family = ""
	}
	if r.Method == http.MethodPost {
		family, selector, path, run = r.PostForm.Get("family"), r.PostForm.Get("selector"), r.PostForm.Get("path"), ""
	}
	var status *designlib.CrawlProgress
	if src.Status != nil {
		status = src.Status()
	}
	view := designlib.CrawlView{Family: family, Selector: selector, Path: path, Free: free, Error: refusal, Now: time.Now()}
	switch {
	case status != nil && run != "" && status.RunID == run:
		if status.Kind == "component" && status.Succeeded() && status.Family != "" {
			http.Redirect(w, r, designlib.ViewPath+"?matrix="+url.QueryEscape(status.Family)+"#matrix", http.StatusSeeOther)
			return
		}
		view.Progress = status
		if view.Family == "" {
			view.Family = status.Family
		}
		if status.Kind == "plan" && status.Succeeded() {
			view.Progress, view.Plan = nil, status.Plan
		}
	case status != nil && status.Running && (family != "" && status.Family == family || status.Kind == ""):
		// Without a kind it is a run of the other tier: it holds the
		// project's one crawl, so every crawl page offers to stop it.
		view.Progress = status
	}
	if view.Family != "" {
		ps.describeCrawlFamily(&view, src, st)
	}
	nonce := designlib.NewNonce()
	page, err := designlib.RenderCrawlView(view, src.Name, nonce)
	if err != nil {
		http.Error(w, "agnt design library: "+err.Error(), http.StatusInternalServerError)
		return
	}
	writeDesignPage(w, nonce, page, code)
}

// describeCrawlFamily fills the family's name, age and stored plan.
func (ps *ProxyServer) describeCrawlFamily(view *designlib.CrawlView, src *DesignLibraryHooks, st *designlib.Store) {
	sum := st.Summary()
	for _, c := range sum.Components {
		if c.Family == view.Family {
			view.Name = c.Name
		}
	}
	if g := st.StateGraph(); g != nil {
		if view.Free && view.Path == "" {
			view.Path = g.Refreshed[view.Family].StartPath
		}
		if g.Skipped[view.Family] != nil {
			at, single := g.FamilyAge(view.Family, sum.Crawl)
			view.RenderedAt, view.RenderedBy = at, "full crawl"
			if single {
				view.RenderedBy = "component crawl"
			}
			view.OthersAt = g.RenderedAt
			if view.OthersAt.IsZero() && sum.Crawl != nil {
				view.OthersAt = sum.Crawl.EndedAt
			}
		}
	}
	if view.Selector == "" && view.Plan == nil && (view.Progress == nil || !view.Progress.Running) && src.StoredPlan != nil {
		view.Plan, _ = src.StoredPlan(view.Family, view.Path)
	}
	if view.Name == "" && view.Plan != nil {
		view.Name = view.Plan.Name
	}
}

// sameOriginPost reports whether a form post shows it came from the
// proxy's own pages: Sec-Fetch-Site says so, or Origin is this origin.
// Trust alone is not enough for a post: a page on another origin that the
// trusted browser visits could submit a form here.
func sameOriginPost(r *http.Request) bool {
	if strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "same-origin") {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return origin == scheme+"://"+r.Host
}

// serveDesignCrawlAction is the crawl page's form post: start, plan or
// stop. It answers 303 to the crawl page; a refusal renders that page with
// the message, so nothing is hidden behind a redirect.
func (ps *ProxyServer) serveDesignCrawlAction(w http.ResponseWriter, r *http.Request, src *DesignLibraryHooks, free bool) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	if !sameOriginPost(r) {
		http.Error(w, "agnt design library: a crawl starts only from the library's own page", http.StatusForbidden)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxDesignActionBody)
	st, ok := openDesignStore(w, src, free)
	if !ok {
		return
	}
	refuse := func(msg string, code int) { ps.serveDesignCrawlPage(w, r, src, st, free, msg, code) }
	if err := r.ParseForm(); err != nil {
		r.PostForm = url.Values{}
		refuse("The form could not be read (8 KiB at most).", http.StatusBadRequest)
		return
	}
	f := r.PostForm
	family, selector, path := f.Get("family"), f.Get("selector"), f.Get("path")
	switch f.Get("do") {
	case "start", "plan":
		if family == "" && selector == "" {
			refuse("Name a component, or a selector and the page that shows it.", http.StatusBadRequest)
			return
		}
		plan := f.Get("do") == "plan"
		if plan && family != "" && selector == "" && src.StoredPlan != nil {
			if p, _ := src.StoredPlan(family, path); p != nil {
				http.Redirect(w, r, crawlPageURL(family, "", path, ""), http.StatusSeeOther)
				return
			}
		}
		if src.Start == nil {
			refuse("Crawling is not available on this proxy.", http.StatusConflict)
			return
		}
		run, err := src.Start(family, selector, path, plan)
		if err != nil {
			refuse(err.Error(), http.StatusConflict)
			return
		}
		http.Redirect(w, r, crawlPageURL(family, selector, path, run), http.StatusSeeOther)
	case "stop":
		if src.Stop != nil {
			if err := src.Stop(); err != nil {
				refuse(err.Error(), http.StatusConflict)
				return
			}
		}
		if family == "" && selector == "" {
			http.Redirect(w, r, designlib.ViewPath, http.StatusSeeOther)
			return
		}
		http.Redirect(w, r, crawlPageURL(family, selector, path, ""), http.StatusSeeOther)
	default:
		refuse("Unknown action.", http.StatusBadRequest)
	}
}
