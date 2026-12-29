package designlib

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/pathutil"
)

// Storage limits (P1.4 § Budgets).
const (
	MaxPages     = 200      // routes kept; the oldest visit is dropped first
	MaxFileBytes = 16 << 20 // library.json
	MaxShots     = 400      // component screenshots kept
	// Shots are PNGs at PreviewScale, so both byte caps are areas: 512 KB and
	// 48 MB at 1x, times PreviewScale².
	MaxShotBytes  = (512 << 10) * PreviewScale * PreviewScale
	MaxShotsTotal = (48 << 20) * PreviewScale * PreviewScale
	schemaVersion = 1
)

// Dir is the library's directory under a project.
func Dir(projectDir string) string { return filepath.Join(projectDir, ".agnt", "design-library") }

// FreeDir holds the one component a crawl without the Pro library keeps. It
// is a separate store so the free path never reads or writes the library.
func FreeDir(projectDir string) string {
	return filepath.Join(projectDir, ".agnt", "component-states")
}

// Page is one route's latest observation.
type Page struct {
	Route     string    `json:"route"`
	Path      string    `json:"path"`
	VisitedAt time.Time `json:"visited_at"`
	// Gen is the crawl that read it (Store.BeginCrawl); 0 for a page added
	// outside a crawl.
	Gen    int         `json:"gen"`
	Obs    PageObs     `json:"obs"`
	States *StatesPage `json:"states,omitempty"`
	// Only names the family a component crawl read this route for: the
	// route holds that family's components alone until a whole crawl.
	Only string `json:"only,omitempty"`
}

// AssetFetch records one cross-origin static request without userinfo, query or fragment.
type AssetFetch struct {
	Status  int    `json:"status,omitempty"`
	URL     string `json:"url"`
	Type    string `json:"type"`
	Bytes   int    `json:"bytes,omitempty"`
	Refused string `json:"refused,omitempty"`
	Cached  bool   `json:"cached,omitempty"`
}

// Crawl records the last crawl's outcome for the view and status.
type Crawl struct {
	TimeoutSeconds int    `json:"timeout_seconds,omitempty"`
	StatesRendered bool   `json:"states_rendered"`
	StatesSkipped  string `json:"states_skipped,omitempty"`
	// StatesKept: this crawl published no state results, and those of an
	// earlier crawl are still here.
	StatesKept bool           `json:"states_kept,omitempty"`
	StartedAt  time.Time      `json:"started_at"`
	EndedAt    time.Time      `json:"ended_at"`
	Visited    int            `json:"visited"`
	Failed     int            `json:"failed"`
	Stopped    string         `json:"stopped"`
	Skipped    map[string]int `json:"skipped,omitempty"`
	Notes      []string       `json:"notes,omitempty"`
	Errors     []string       `json:"errors,omitempty"` // first few page errors, "path: error"
	// Routes a budget kept the crawl from (up to 100), and how many in all.
	Unvisited      []string `json:"unvisited,omitempty"`
	UnvisitedCount int      `json:"unvisited_count,omitempty"`
	// Component variants left without a screenshot by the shot budget.
	ShotsSkipped int `json:"shots_skipped,omitempty"`
	// Pruned are routes a finished crawl no longer reached, dropped.
	Pruned []string `json:"pruned,omitempty"`
	// Start is where the crawl began; only a crawl from "/" can prune.
	Start []string `json:"start,omitempty"`
	// FailedRoutes are routes this crawl could not read; their earlier
	// readings are kept, and are a gap (older).
	FailedRoutes []string `json:"failed_routes,omitempty"`
	// UnsafeSkipped are routes not visited because their links look
	// state-changing (by design; listed, not a gap), up to 50.
	UnsafeSkipped []string `json:"unsafe_skipped,omitempty"`
	// Redirects are pages that landed elsewhere ("/admin -> /login"), up to 20.
	Redirects []string `json:"redirects,omitempty"`
	// Blocked are navigations the browser refused because they left the
	// app's origin or looked state-changing (a redirect to /logout), up to 20.
	Blocked              []string     `json:"blocked,omitempty"`
	StaticAssets         []AssetFetch `json:"static_assets,omitempty"`
	AssetsFetched        int          `json:"assets_fetched,omitempty"`
	AssetsRefused        int          `json:"assets_refused,omitempty"`
	AssetLogCut          int          `json:"asset_log_cut,omitempty"`
	AssetBytesDownloaded int64        `json:"asset_bytes_downloaded,omitempty"`
	AssetBytes           int64        `json:"asset_bytes,omitempty"`
	// Walk is set when a person walked the app and no crawl ran.
	Walk *Walk `json:"walk,omitempty"`
}

type file struct {
	StateGraph *StateGraph      `json:"state_graph,omitempty"`
	Version    int              `json:"version"`
	Exclusive  [][]string       `json:"exclusive,omitempty"`
	Pages      map[string]*Page `json:"pages"`
	Shots      map[string]int   `json:"shots"` // variant fp -> bytes on disk
	// ShotGen is the crawl that took each screenshot: one from an earlier
	// crawl is retaken when its variant is seen again, and shown as older.
	ShotGen map[string]int `json:"shot_gen,omitempty"`
	// ShotSize records the CSS display size [width, height] of variant
	// screenshots captured at PreviewScale. Libraries crawled at 1x omit it,
	// so their variant previews keep displaying at natural 1x size.
	ShotSize map[string][2]int `json:"shot_size,omitempty"`
	Crawl    *Crawl            `json:"crawl,omitempty"`
	// Snapshots are the saved copies behind Differences, by fp.
	Snapshots map[string]snapshotMeta `json:"snapshots,omitempty"`
	// Evicted counts routes dropped to keep within MaxPages or
	// MaxFileBytes; EvictedRoutes names the most recent (up to 20).
	Evicted       int      `json:"evicted,omitempty"`
	EvictedRoutes []string `json:"evicted_routes,omitempty"`
	// Gen counts crawls; each page records the one that read it.
	Gen int `json:"gen"`
}

// Store is one project's library, held in memory and saved to
// .agnt/design-library/library.json (0600 in a 0700 directory). It is safe
// for concurrent use.
type Store struct {
	mu   sync.Mutex
	dir  string
	free bool
	data file
	// rev counts changes; sum caches the summary of rev, so status polling
	// and page views do not recompute an unchanged library.
	rev    int
	sum    *Summary
	sumRev int
	// Content-addressed images from the last atomic publication stay
	// pinned even when the next crawl has a different in-memory shot set.
	previous  *StateGraph
	published *StateGraph
	pinned    map[string]int
	// noShots: the running crawl keeps no screenshots.
	noShots bool
	pruned  []string // routes this crawl's walk found gone, see PruneGone
	// kept is the graph of an earlier crawl that EndCrawl put back.
	kept *StateGraph
	// saved is the name of a saved library (OpenSaved).
	saved string
}

// Open loads the project's library, or starts an empty one.
func Open(projectDir string) (*Store, error) { return openDir(Dir(projectDir)) }

// OpenFree loads the project's one-component store (FreeDir).
func OpenFree(projectDir string) (*Store, error) {
	s, err := openDir(FreeDir(projectDir))
	if s != nil {
		s.free = true
	}
	return s, err
}

func openDir(dir string) (*Store, error) {
	s := &Store{dir: dir, data: file{Version: schemaVersion, Pages: map[string]*Page{}, Shots: map[string]int{}}}
	src, err := os.Open(filepath.Join(s.dir, "library.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	defer src.Close()
	raw, err := io.ReadAll(io.LimitReader(src, MaxFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > MaxFileBytes {
		return nil, errors.New("design library exceeds size limit")
	}
	var f file
	if err := json.Unmarshal(raw, &f); err != nil || f.Version != schemaVersion {
		// An unreadable or older library is started over rather than
		// half-trusted; the next crawl rebuilds it.
		return s, nil
	}
	if f.Pages == nil {
		f.Pages = map[string]*Page{}
	}
	if f.Shots == nil {
		f.Shots = map[string]int{}
	}
	for k, p := range f.Pages {
		if p != nil && p.States != nil && p.States.Version != StatesVersion {
			p.States = nil
		}
		// Stored pages cannot claim to have been visited by the next crawl.
		if p != nil && p.Gen > f.Gen {
			p.Gen = f.Gen
		}
		if p == nil || p.Obs.Validate() != nil || p.Only != "" && !fpRe.MatchString(p.Only) {
			delete(f.Pages, k)
		}
	}
	total := 0
	for key, n := range f.Shots {
		if !shotKey(key) || n <= 0 || n > MaxShotBytes {
			delete(f.Shots, key)
			continue
		}
		total += n
	}
	if len(f.Shots) > MaxShots || total > MaxShotsTotal {
		return nil, ErrShotBudget
	}
	for key, sz := range f.ShotSize {
		if _, ok := f.Shots[key]; !ok || !fpRe.MatchString(key) || sz[0] <= 0 || sz[1] <= 0 || sz[0] > 10000 || sz[1] > 10000 {
			delete(f.ShotSize, key)
		}
	}
	if f.StateGraph != nil {
		if err := f.StateGraph.checkGraph(f.Shots, true); err != nil {
			return nil, err
		}
	}
	s.data = f
	s.pinGraphLocked()
	return s, nil
}

// Add records a page observation under its route, replacing that route's
// previous one. The observation must already be validated.
func (s *Store) Add(obs PageObs, at time.Time) {
	s.AddWithStates(obs, at, nil)
}

// AddWithStates replaces both observations atomically, including on a failed CSS reading.
func (s *Store) AddWithStates(obs PageObs, at time.Time, states *StatesPage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	route := coverage.Template(obs.URL)
	s.data.Pages[route] = &Page{Route: route, Path: obs.URL, VisitedAt: at, Gen: s.data.Gen, Obs: obs, States: states}
	for len(s.data.Pages) > MaxPages {
		s.dropOldestLocked()
	}
	s.rev++
}

// BeginCrawl starts a crawl generation: pages it reads carry its number.
// Until it ends the library reports a crawl is running (never complete),
// and eviction is counted afresh for it. A crawl without screenshots
// removes the ones kept, so no_shots keeps no images.
func (s *Store) BeginCrawl(start []string, noShots bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Gen++
	s.noShots, s.pruned = noShots, nil
	s.previous = s.data.StateGraph
	s.data.StateGraph = nil
	s.gcShotsLocked()
	s.data.Crawl = &Crawl{StartedAt: time.Now(), Stopped: "running", Start: start}
	s.data.Evicted, s.data.EvictedRoutes = 0, nil
	if noShots {
		for fp := range s.data.Shots {
			s.removeUnpinnedLocked(fp)
		}
		s.data.Shots, s.data.ShotGen, s.data.ShotSize = map[string]int{}, map[string]int{}, nil
	}
	s.rev++
	return s.data.Gen
}

// PruneGone forgets the routes a finished walk of the whole app no longer
// found, so what follows the walk does not go back to them. EndCrawl reports
// them.
func (s *Store) PruneGone(c Crawl) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruned = s.pruneLocked(c)
	s.rev++
}

// pruneLocked answers every route removed since the crawl began.
func (s *Store) pruneLocked(c Crawl) []string {
	gone := s.pruned
	// Only a whole-app crawl (from "/") that finished can tell a route is
	// gone; a route that failed this time keeps its last good reading.
	whole := len(c.Start) == 1 && c.Start[0] == "/"
	// A capped list cannot tell us which other routes were skipped.
	if c.Stopped != "done" || !whole || c.UnvisitedCount > len(c.Unvisited) {
		return gone
	}
	keep := map[string]bool{}
	for _, r := range c.FailedRoutes {
		keep[r] = true
	}
	for _, r := range c.Unvisited {
		keep[r] = true
	}
	for r, p := range s.data.Pages {
		if p.Gen < s.data.Gen && !keep[r] {
			delete(s.data.Pages, r)
			gone = append(gone, r)
		}
	}
	sort.Strings(gone)
	return gone
}

// EndCrawl records a crawl. A crawl that finished ("done") has read every
// route the app still links to, so routes it did not read this time are
// gone from the app (or now fail) and are dropped: the library holds only
// what the app is now. After a partial crawl they are kept and reported as
// from an earlier crawl (Summary.Gaps).
//
// A crawl that published no state graph, because it was stopped, failed or did
// not render states, puts the last published one back with its screenshots
// (without them after no_shots): BeginCrawl set it aside, and the next Save
// would delete it. Only a whole crawl that finished and found nothing to render
// is an answer of its own: what the old findings were about is gone.
func (s *Store) EndCrawl(c Crawl) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Start == nil && s.data.Crawl != nil {
		c.Start = s.data.Crawl.Start
	}
	c.Pruned = s.pruneLocked(c)
	whole := len(c.Start) == 1 && c.Start[0] == "/"
	nothingLeft := c.Stopped == "done" && whole && c.Failed == 0 && c.UnvisitedCount == 0 && c.StatesSkipped == NoEligibleStates
	if s.data.StateGraph == nil && s.published != nil && !nothingLeft {
		s.previous = nil
		if s.noShots {
			s.data.StateGraph = s.published.withoutShots()
			s.gcShotsLocked()
		} else {
			s.restorePublishedLocked()
		}
		s.kept = s.data.StateGraph
		c.StatesKept = true
	}
	s.data.Crawl = &c
	s.rev++
}

// withoutShots is the graph without its screenshots, its findings unchanged.
// Published graphs are read-only, so it is a copy.
func (g *StateGraph) withoutShots() *StateGraph {
	c := *g
	c.Evidence = slices.Clone(g.Evidence)
	for i := range c.Evidence {
		c.Evidence[i].Shot = ""
	}
	return &c
}

// restorePublishedLocked makes the graph on disk the current one again, with
// its screenshots.
func (s *Store) restorePublishedLocked() {
	s.data.StateGraph = s.published
	s.gcShotsLocked()
	s.restorePinnedLocked()
}

func (s *Store) dropOldestLocked() {
	var oldest *Page
	for _, p := range s.data.Pages {
		if oldest == nil || p.VisitedAt.Before(oldest.VisitedAt) || (p.VisitedAt.Equal(oldest.VisitedAt) && p.Route > oldest.Route) {
			oldest = p
		}
	}
	if oldest != nil {
		delete(s.data.Pages, oldest.Route)
		s.rev++
		s.data.Evicted++
		s.data.EvictedRoutes = append(s.data.EvictedRoutes, oldest.Route)
		if len(s.data.EvictedRoutes) > 20 {
			s.data.EvictedRoutes = s.data.EvictedRoutes[len(s.data.EvictedRoutes)-20:]
		}
	}
}

// SetCrawl records the last crawl.
func (s *Store) SetCrawl(c Crawl) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Crawl = &c
	s.rev++
}

// Pages returns a copy of the stored pages, sorted by route.
func (s *Store) Pages() []Page {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Page, 0, len(s.data.Pages))
	for _, p := range s.data.Pages {
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Route < out[j].Route })
	return out
}

// HasShot reports whether a variant already has a screenshot.
func (s *Store) HasShot(fp string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.data.Shots[fp]
	return ok
}

// Shots lists the variants that have a screenshot.
func (s *Store) Shots() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.data.Shots))
	for fp := range s.data.Shots {
		out[fp] = true
	}
	return out
}

var pngMagic = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

// ErrShotBudget is returned when a screenshot would break a storage limit.
var ErrShotBudget = errors.New("design library screenshot budget reached")

// PutShot saves a variant's screenshot (PNG only) within the budgets.
func (s *Store) PutShot(fp string, raw []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.putShotLocked(fp, raw)
}

func (s *Store) putShotLocked(fp string, raw []byte) error {
	if !fpRe.MatchString(fp) && fp != StateShotKey(raw) {
		return fmt.Errorf("bad fingerprint %q", fp)
	}
	if len(raw) < len(pngMagic) || string(raw[:len(pngMagic)]) != string(pngMagic) {
		return errors.New("screenshot is not a PNG")
	}
	if len(raw) > MaxShotBytes {
		return fmt.Errorf("%w: one shot is %d bytes, the cap is %d", ErrShotBudget, len(raw), MaxShotBytes)
	}
	total := 0
	for _, n := range s.data.Shots {
		total += n
	}
	if prev, ok := s.data.Shots[fp]; ok {
		total -= prev
	} else if len(s.data.Shots) >= MaxShots {
		return fmt.Errorf("%w: %d shots", ErrShotBudget, MaxShots)
	}
	if total+len(raw) > MaxShotsTotal {
		return fmt.Errorf("%w: %d bytes of shots", ErrShotBudget, MaxShotsTotal)
	}
	if err := s.ensureDirLocked(); err != nil {
		return err
	}
	shots := filepath.Join(s.dir, "shots")
	if err := os.MkdirAll(shots, 0o700); err != nil {
		return err
	}
	if err := pathutil.ReplaceFile(filepath.Join(shots, fp+".png"), ".shot-*", raw, 0o600, pathutil.NoSync); err != nil {
		return err
	}
	s.data.Shots[fp] = len(raw)
	if s.data.ShotGen == nil {
		s.data.ShotGen = map[string]int{}
	}
	s.data.ShotGen[fp] = s.data.Gen
	if fpRe.MatchString(fp) {
		if cfg, err := png.DecodeConfig(bytes.NewReader(raw)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
			// Variant screenshots are captured at PreviewScale; divide length
			// back to CSS pixels so <img> renders at CSS size, never 2x large.
			w := max(1, (cfg.Width+PreviewScale/2)/PreviewScale)
			h := max(1, (cfg.Height+PreviewScale/2)/PreviewScale)
			if s.data.ShotSize == nil {
				s.data.ShotSize = map[string][2]int{}
			}
			s.data.ShotSize[fp] = [2]int{w, h}
		} else {
			delete(s.data.ShotSize, fp)
		}
	}
	s.rev++
	return nil
}

// HasCurrentShot reports whether a variant has a screenshot taken by the
// running (or last) crawl.
func (s *Store) HasCurrentShot(fp string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.data.Shots[fp]
	return ok && s.data.ShotGen[fp] == s.data.Gen
}

// ShotPath is the file of a variant's screenshot, or "" when it has none.
func (s *Store) ShotPath(fp string) string {
	if !shotKey(fp) {
		return ""
	}
	s.mu.Lock()
	_, ok := s.data.Shots[fp]
	s.mu.Unlock()
	if !ok {
		return ""
	}
	return filepath.Join(s.dir, "shots", fp+".png")
}

func (s *Store) ensureDirLocked() error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	// The library holds the app's page titles and selectors: keep it out of
	// git even where .agnt/ is not ignored.
	gi := filepath.Join(s.dir, ".gitignore")
	if _, err := os.Stat(gi); errors.Is(err, fs.ErrNotExist) {
		return os.WriteFile(gi, []byte("*\n"), 0o600)
	}
	return nil
}

// Save writes library.json atomically. A library over MaxFileBytes drops its
// state graph before dropping the oldest pages until it fits.
func (s *Store) Save() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked(saveShedding)
}

// Checkpoint saves partial crawl progress only when there is no published
// graph to replace. The new graph isn't built until after the last visit.
func (s *Store) Checkpoint() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked(saveCheckpoint)
}

// saveMode says what saveLocked does beyond writing the library.
type saveMode int

const (
	// saveShedding drops the state graph, then the oldest pages, until the
	// library fits MaxFileBytes.
	saveShedding saveMode = iota
	// saveCheckpoint is saveShedding, skipped while a published graph stands.
	saveCheckpoint
	// saveWhole drops nothing: a library that does not fit is an error.
	saveWhole
)

func (s *Store) saveLocked(mode saveMode) (err error) {
	if mode == saveCheckpoint && s.published != nil {
		return nil
	}
	defer func() {
		if err == nil {
			for fp := range s.pinned {
				if _, kept := s.data.Shots[fp]; !kept {
					_ = os.Remove(filepath.Join(s.dir, "shots", fp+".png"))
				}
			}
			s.pinGraphLocked()
		} else if s.data.StateGraph != s.published || s.published != nil {
			s.restorePublishedLocked()
			if c := s.data.Crawl; c != nil {
				c.StatesRendered = false
				c.StatesSkipped = "state graph save failed"
				c.StatesKept = s.data.StateGraph != nil
			}
			s.rev++
		}
	}()
	if err := s.ensureDirLocked(); err != nil {
		return err
	}
	s.gcShotsLocked()
	for {
		raw, err := json.Marshal(s.data)
		if err != nil {
			return err
		}
		if len(raw) > MaxFileBytes && mode == saveWhole {
			return fmt.Errorf("the design library would exceed its limit of %d MB", MaxFileBytes>>20)
		}
		// A recheck that does not fit is refused. An earlier crawl's graph that
		// no longer fits beside the new pages must not fail their save.
		kept := s.data.StateGraph != nil && s.data.StateGraph == s.kept
		if len(raw) > MaxFileBytes && s.data.StateGraph != nil && s.data.StateGraph.Recheck != nil && !kept {
			return errors.New("recheck exceeds the library file budget")
		}
		if len(raw) > MaxFileBytes && s.data.StateGraph != nil {
			if s.data.Crawl == nil {
				s.data.Crawl = &Crawl{}
			}
			n := 0
			for _, counts := range s.data.StateGraph.Skipped {
				n += counts.Planned
			}
			increment(&s.data.Crawl.Skipped, "state graph file budget", n)
			s.data.Crawl.StatesRendered = false
			s.data.Crawl.StatesSkipped = "state graph file budget"
			s.data.Crawl.StatesKept = false
			s.data.StateGraph = nil
			s.gcShotsLocked()
			s.rev++
			continue
		}
		if len(raw) > MaxFileBytes && len(s.data.Pages) == 0 {
			return errors.New("design library exceeds size limit")
		}
		if len(raw) <= MaxFileBytes {
			return pathutil.ReplaceFile(filepath.Join(s.dir, "library.json"), ".library-*", raw, 0o600, pathutil.SyncFile)
		}
		s.dropOldestLocked()
	}
}

// A replacement crawl can fill the shot budget while the old graph's
// files are pinned outside the live inventory. Restore those first and
// keep only component shots that still fit, in deterministic order.
func (s *Store) restorePinnedLocked() {
	total := 0
	for fp, n := range s.pinned {
		s.data.Shots[fp] = n
		total += n
	}
	var components []string
	for fp := range s.data.Shots {
		if s.pinned[fp] == 0 {
			components = append(components, fp)
		}
	}
	sort.Strings(components)
	kept := len(s.pinned)
	for _, fp := range components {
		n := s.data.Shots[fp]
		if kept >= MaxShots || total+n > MaxShotsTotal {
			delete(s.data.Shots, fp)
			delete(s.data.ShotGen, fp)
			delete(s.data.ShotSize, fp)
			s.removeUnpinnedLocked(fp)
			continue
		}
		total += n
		kept++
	}
}

func (s *Store) pinGraphLocked() {
	s.published = s.data.StateGraph
	s.pinned = map[string]int{}
	if s.published != nil {
		for _, e := range s.published.Evidence {
			if e.Shot != "" {
				s.pinned[e.Shot] = s.data.Shots[e.Shot]
			}
		}
	}
}

func (s *Store) removeUnpinnedLocked(fp string) {
	if s.pinned[fp] == 0 {
		_ = os.Remove(filepath.Join(s.dir, "shots", fp+".png"))
	}
}

// ReconcileShots drops pending shots that did not reach a published graph.
func (s *Store) ReconcileShots() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gcShotsLocked()
}

// gcShotsLocked deletes screenshots no stored page's variant uses any more
// (a page re-read or dropped), so they cannot fill the shot budget.
func (s *Store) gcShotsLocked() {
	used := map[string]bool{}
	for _, p := range s.data.Pages {
		for _, c := range p.Obs.Components {
			used[c.FP] = true
		}
	}
	if g := s.data.StateGraph; g != nil {
		for _, e := range g.Evidence {
			if e.Shot != "" {
				used[e.Shot] = true
			}
		}
	}
	for fp := range s.data.Shots {
		if !used[fp] {
			delete(s.data.Shots, fp)
			delete(s.data.ShotGen, fp)
			delete(s.data.ShotSize, fp)
			s.removeUnpinnedLocked(fp)
			s.rev++
		}
	}
}

// Clear forgets every page, shot and crawl, on disk too.
func (s *Store) Clear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.published = nil
	s.pinned = nil
	s.previous = nil
	s.data = file{Version: schemaVersion, Pages: map[string]*Page{}, Shots: map[string]int{}}
	s.rev++
	for _, d := range []string{"shots", "snapshots"} {
		if err := os.RemoveAll(filepath.Join(s.dir, d)); err != nil {
			return err
		}
	}
	if err := os.Remove(filepath.Join(s.dir, "library.json")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Summary summarises the stored pages (see Summarize). The result is cached
// until the library changes; callers must not modify it.
func (s *Store) Summary() *Summary {
	s.mu.Lock()
	if s.sum != nil && s.sumRev == s.rev {
		sum := s.sum
		s.mu.Unlock()
		return sum
	}
	rev := s.rev
	gen := s.data.Gen
	stale, only := 0, 0
	for _, p := range s.data.Pages {
		if gen > 0 && p.Gen < gen {
			stale++
		}
		if p.Only != "" {
			only++
		}
	}
	pages := make([]Page, 0, len(s.data.Pages))
	for _, p := range s.data.Pages {
		pages = append(pages, *p)
	}
	shots := make(map[string]bool, len(s.data.Shots))
	for fp := range s.data.Shots {
		shots[fp] = true
	}
	var crawl *Crawl
	if s.data.Crawl != nil {
		c := *s.data.Crawl
		crawl = &c
	}
	evicted, evictedRoutes := s.data.Evicted, append([]string(nil), s.data.EvictedRoutes...)
	shotGen := make(map[string]int, len(s.data.ShotGen))
	for fp, g := range s.data.ShotGen {
		shotGen[fp] = g
	}
	shotSize := maps.Clone(s.data.ShotSize)
	snapshots := maps.Clone(s.data.Snapshots)
	graph := s.data.StateGraph
	exclusive := s.data.Exclusive
	s.mu.Unlock()
	sum := Summarize(pages, shots)
	sum.Graph = graph
	sum.attachSnapshots(snapshots)
	sum.Exclusive = exclusive
	for ci := range sum.Components {
		for vi := range sum.Components[ci].Variants {
			v := &sum.Components[ci].Variants[vi]
			if v.Shot {
				if sz := shotSize[v.FP]; sz[0] > 0 && sz[1] > 0 {
					v.ShotWidth, v.ShotHeight = sz[0], sz[1]
				}
				if gen > 0 && shotGen[v.FP] < gen {
					v.ShotStale = true
				}
			}
		}
	}
	sum.Crawl, sum.Library = crawl, s.saved
	sum.addLibraryGaps(crawl, evicted, evictedRoutes, stale)
	if only > 0 {
		sum.Gaps = append(sum.Gaps, fmt.Sprintf("%d %s read for one component only; a full crawl reads %s for the rest", only, plural(only, "page was", "pages were"), plural(only, "it", "them")))
		sum.Complete = false
	}

	s.mu.Lock()
	if s.rev == rev {
		s.sum, s.sumRev = sum, rev
	}
	s.mu.Unlock()
	return sum
}

// shotNameRe guards a shot file name taken from a URL.
var shotNameRe = regexp.MustCompile(`^([0-9a-f]{8}|[0-9a-f]{64})\.png$`)
var stateShotRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

func shotKey(fp string) bool { return fpRe.MatchString(fp) || stateShotRe.MatchString(fp) }

// ShotFile resolves a requested shot file name ("1a2b3c4d.png") to its path,
// or "" when the name is malformed or the shot does not exist.
func (s *Store) ShotFile(name string) string {
	if !shotNameRe.MatchString(name) {
		return ""
	}
	return s.ShotPath(name[:len(name)-4])
}

// StateShotKey lets callers budget the exact serialized record before writing.
func StateShotKey(png []byte) string {
	h := sha256.Sum256(png)
	return hex.EncodeToString(h[:])
}

// PutStateShot shares the component screenshot budget and file lifecycle,
// using the entire digest so a state cannot overwrite a variant fingerprint.
func (s *Store) PutStateShot(png []byte) (string, error) {
	key := StateShotKey(png)
	if err := s.PutShot(key, png); err != nil {
		return "", err
	}
	return key, nil
}

// SetStateGraph takes ownership. Like Summary, StateGraph is read-only.
func (s *Store) SetStateGraph(g *StateGraph) error {
	return s.SetStateGraphContext(context.Background(), g)
}

// SetStateGraphContext checks cancellation under the publication lock after
// graph validation and comparison. An interruption keeps the previous state.
func (s *Store) SetStateGraphContext(ctx context.Context, g *StateGraph) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g != nil {
		if g.RenderedAt.IsZero() {
			g.RenderedAt = time.Now().UTC().Round(0) // as it reads back from disk
		}
		if err := g.validate(s.data.Shots); err != nil {
			return err
		}
		g.comparePrevious(s.previous)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.previous = nil
	s.data.StateGraph = g
	s.rev++
	return nil
}

func (s *Store) StateGraph() *StateGraph {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.StateGraph
}

// RenderInputs excludes stale routes and failed observations. A retained
// on-disk example is never authority to navigate on a later crawl.
func (s *Store) RenderInputs() (StatesSummary, []Component) {
	return s.renderInputs(func(p *Page) bool { return p.Gen == s.data.Gen })
}

// RenderInputsFor is RenderInputs over the stored readings of routes,
// whatever crawl read them: a plan from the last crawl, never a navigation.
func (s *Store) RenderInputsFor(routes []string) (StatesSummary, []Component) {
	return s.renderInputs(func(p *Page) bool { return slices.Contains(routes, p.Route) })
}

func (s *Store) renderInputs(keep func(*Page) bool) (StatesSummary, []Component) {
	s.mu.Lock()
	current := Store{data: file{Pages: map[string]*Page{}, Exclusive: s.data.Exclusive}}
	for route, p := range s.data.Pages {
		if keep(p) && p.States != nil && p.States.Failure == "" {
			current.data.Pages[route] = p
		}
	}
	s.mu.Unlock()
	// The summary chooses one representative per variant. Keep every
	// current route’s representative as a source of legacy captures.
	pages := current.Pages()
	families := components(pages, nil)
	examples := map[[2]string][]Variant{}
	for _, page := range pages {
		candidates := map[[3]string]map[string]bool{}
		for _, v := range page.States.Variants {
			for _, record := range v.Records {
				for _, sel := range record.Eligible {
					key := [3]string{v.Family, v.FP, sel}
					if candidates[key] == nil {
						candidates[key] = map[string]bool{}
					}
					candidates[key][record.Candidate] = true
				}
			}
		}
		for _, component := range page.Obs.Components {
			key := [2]string{component.Family, component.FP}
			variant := exampleVariant(page, component)
			variant.Candidates = candidates[[3]string{component.Family, component.FP, component.Sel}]
			examples[key] = append(examples[key], variant)
		}
	}
	for index, family := range families {
		families[index].Variants = nil
		for _, variant := range family.Variants {
			families[index].Variants = append(families[index].Variants, examples[[2]string{family.Family, variant.FP}]...)
		}
	}
	return current.States(), families
}
