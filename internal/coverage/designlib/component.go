package designlib

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/pathutil"
)

// A component crawl re-reads only the pages that hold one family, renders
// that family's states and publishes them into the existing library. Every
// other family keeps its records, findings, IDs and age.

// Refresh records the component crawl that last rendered one family.
type Refresh struct {
	At                  time.Time `json:"at"`
	Name                string    `json:"name,omitempty"`
	StartPath           string    `json:"start_path,omitempty"`
	Routes              int       `json:"routes"`
	RoutesWithComponent int       `json:"routes_with_component"`
	// CheckedRoutes are the routes whose CSS this crawl read; ComponentRoutes are the
	// known routes that show the family. Older libraries have neither.
	CheckedRoutes   []string `json:"checked_routes,omitempty"`
	ComponentRoutes []string `json:"component_routes,omitempty"`
	States          int      `json:"states"`
	Seconds         int      `json:"seconds"`
}

func validRouteSet(routes []string) bool {
	if len(routes) > MaxPages {
		return false
	}
	for _, r := range routes {
		if r == "" || !validStartPath(r) {
			return false
		}
	}
	return true
}

// CheckedComponentRoutes is how many of the routes that show the family
// this crawl read, of how many. It compares route sets, so reading a page
// without the component does not stand in for one with it. Libraries
// written before the sets were recorded fall back to the counts.
func (r Refresh) CheckedComponentRoutes() (checked, total int) {
	if r.ComponentRoutes == nil && r.CheckedRoutes == nil {
		return r.Routes, r.RoutesWithComponent
	}
	read := make(map[string]bool, len(r.CheckedRoutes))
	for _, route := range r.CheckedRoutes {
		read[route] = true
	}
	for _, route := range r.ComponentRoutes {
		if read[route] {
			checked++
		}
	}
	return checked, len(r.ComponentRoutes)
}

const maxRefreshSeconds = 24 * 60 * 60

func validStartPath(p string) bool {
	return p == "" || (strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "//") && boundedText(p, maxPathLen))
}

func (r Refresh) valid(now time.Time) bool {
	return !r.At.IsZero() && r.At.Before(now.Add(24*time.Hour)) && boundedText(r.Name, 256) &&
		validStartPath(r.StartPath) && validRouteSet(r.CheckedRoutes) && validRouteSet(r.ComponentRoutes) &&
		r.Routes >= 0 && r.Routes <= MaxPages && r.RoutesWithComponent >= 0 && r.RoutesWithComponent <= MaxPages &&
		r.States >= 0 && r.States <= MaxEvidence && r.Seconds >= 0 && r.Seconds <= maxRefreshSeconds
}

func (g *StateGraph) validRefreshed() bool {
	now := time.Now()
	if !g.RenderedAt.IsZero() && !g.RenderedAt.Before(now.Add(24*time.Hour)) {
		return false
	}
	if len(g.Refreshed) > len(g.Skipped) {
		return false
	}
	for family, r := range g.Refreshed {
		if !fpRe.MatchString(family) || g.Skipped[family] == nil || !r.valid(now) {
			return false
		}
	}
	return true
}

// FamilyAge is when a family's states were last rendered, and whether a
// component crawl (single) rendered them rather than a whole crawl. Graphs
// written before RenderedAt existed fall back to the crawl's end.
func (g *StateGraph) FamilyAge(family string, crawl *Crawl) (at time.Time, single bool) {
	if g != nil {
		if r, ok := g.Refreshed[family]; ok {
			return r.At, true
		}
		if !g.RenderedAt.IsZero() {
			return g.RenderedAt, false
		}
	}
	if crawl != nil {
		return crawl.EndedAt, false
	}
	return time.Time{}, false
}

// NeedsFullCrawl says, in one sentence, why only a whole crawl can settle a
// finding of a family a component crawl refreshed: the facts behind it come
// from pages or a summary that crawl did not re-read. Empty otherwise.
func (g *StateGraph) NeedsFullCrawl(family string, f Finding) string {
	if g == nil {
		return ""
	}
	r, ok := g.Refreshed[family]
	if !ok {
		return ""
	}
	switch f.Kind {
	case "no_match":
		checked, total := r.CheckedComponentRoutes()
		if checked >= total {
			return ""
		}
		name := r.Name
		if name == "" {
			name = "this component"
		}
		return fmt.Sprintf("This crawl read %d of the %d pages that show %s. Run a full crawl to look for a match on the others.", checked, total, name)
	case "off_system":
		if g.RenderedAt.IsZero() {
			return "No full crawl has set the system values yet. Run a full crawl to compare again."
		}
		return "System values come from the full crawl of " + g.RenderedAt.UTC().Format(time.RFC3339) + ". Run a full crawl to compare again."
	}
	return ""
}

// ComponentBudget is how many render and removal checks a component crawl
// of family may spend without pushing the library past MaxEvidence: what
// the other families already hold is theirs. A cut then shows as omitted
// counts in the family's plan, never as a failed merge.
func ComponentBudget(g *StateGraph, family string) int {
	if g == nil {
		return MaxEvidence
	}
	records, checks := 0, 0
	for _, e := range g.Evidence {
		if e.Example.Family != family {
			records++
		}
	}
	for id, c := range g.Skipped {
		if id == family || c == nil {
			continue
		}
		checks += c.Planned
		if c.StateCoverage != nil && c.Checks != nil {
			checks += c.Checks.Removals
		}
	}
	return max(0, MaxEvidence-max(records, checks))
}

// ApplyComponent publishes a component crawl of one family. fresh holds
// only that family's states; pages are the routes the crawl read. Under the
// store lock and all or nothing: the stored graph must still be old, the
// result must validate, and only then do the graph and pages change.
func (s *Store) ApplyComponent(old, fresh *StateGraph, family string, pages []Page, info Refresh) error {
	return s.applyComponent(old, fresh, family, pages, info, false)
}

// ReplaceComponent is ApplyComponent for a store that holds one component
// at a time: every other family's pages and states are dropped.
func (s *Store) ReplaceComponent(old, fresh *StateGraph, family string, pages []Page, info Refresh) error {
	return s.applyComponent(old, fresh, family, pages, info, true)
}

// PublishComponent is ApplyComponent (ReplaceComponent with replace) together
// with the family's variant screenshots, saved to disk, all or nothing: when
// the save fails, the library is again what it was, as it still is on disk. A
// screenshot over the budgets is left out.
func (s *Store) PublishComponent(old, fresh *StateGraph, family string, pages []Page, info Refresh, shots map[string][]byte, replace bool) (err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Saving edits these in place. Pages and graphs are replaced, never edited.
	before, pinned := s.data, s.pinned
	before.Pages = maps.Clone(s.data.Pages)
	before.Shots, before.ShotGen, before.ShotSize = maps.Clone(s.data.Shots), maps.Clone(s.data.ShotGen), maps.Clone(s.data.ShotSize)
	before.EvictedRoutes = slices.Clone(s.data.EvictedRoutes)
	if s.data.Crawl != nil {
		c := *s.data.Crawl
		c.Skipped = maps.Clone(c.Skipped)
		before.Crawl = &c
	}
	// Pinned screenshots keep their files until a save succeeds.
	s.pinned = maps.Clone(s.data.Shots)
	if s.pinned == nil {
		s.pinned = map[string]int{}
	}
	maps.Copy(s.pinned, pinned)
	file := func(fp string) string { return filepath.Join(s.dir, "shots", fp+".png") }
	written := map[string][]byte{} // fp -> the file it replaced, nil for none
	defer func() {
		if err == nil {
			return
		}
		s.data, s.pinned = before, pinned
		s.rev++
		for fp, raw := range written {
			if raw == nil {
				_ = os.Remove(file(fp))
			} else if werr := pathutil.ReplaceFile(file(fp), ".shot-*", raw, 0o600, pathutil.NoSync); werr != nil {
				err = errors.Join(err, fmt.Errorf("restoring screenshot %s: %w", fp, werr))
			}
		}
	}()
	if err := s.applyComponentLocked(old, fresh, family, pages, info, replace); err != nil {
		return err
	}
	s.gcShotsLocked()
	for _, fp := range slices.Sorted(maps.Keys(shots)) {
		prev, rerr := os.ReadFile(file(fp))
		if rerr != nil {
			prev = nil
		}
		if s.putShotLocked(fp, shots[fp]) == nil {
			written[fp] = prev
		}
	}
	return s.saveLocked(saveWhole)
}

func (s *Store) applyComponent(old, fresh *StateGraph, family string, pages []Page, info Refresh, replace bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.applyComponentLocked(old, fresh, family, pages, info, replace)
}

func (s *Store) applyComponentLocked(old, fresh *StateGraph, family string, pages []Page, info Refresh, replace bool) error {
	if s.data.StateGraph != old {
		return errors.New("library changed during the component crawl, run it again")
	}
	if !fpRe.MatchString(family) || fresh == nil || fresh.Skipped[family] == nil {
		return fmt.Errorf("the component crawl rendered no states for %s", family)
	}
	for id := range fresh.Skipped {
		if id != family {
			return fmt.Errorf("the component crawl of %s rendered another family (%s)", family, id)
		}
	}
	if err := fresh.validate(s.data.Shots); err != nil {
		return err
	}
	base, stored := old, s.data.Pages
	if replace {
		base, stored = nil, map[string]*Page{}
	}
	merged, err := mergeComponentPages(stored, pages, family, s.data.Gen)
	if err != nil {
		return err
	}
	var previous *StateGraph
	if base != nil {
		previous = base.restrictTo(family)
	}
	fresh.comparePrevious(previous)
	next, err := mergeComponentGraph(base, fresh, family)
	if err != nil {
		return err
	}
	info.At = info.At.UTC().Round(0) // as it reads back from disk
	if info.StartPath == "" && len(pages) == 1 && pages[0].Path != "" && validStartPath(pages[0].Path) {
		info.StartPath = pages[0].Path
	}
	info.States = fresh.Skipped[family].Planned
	var withFamily []string
	for route, p := range merged {
		if slices.ContainsFunc(p.Obs.Components, func(c PageComponent) bool { return c.Family == family }) {
			withFamily = append(withFamily, route)
		}
	}
	slices.Sort(withFamily)
	info.RoutesWithComponent = len(withFamily)
	// Record which routes were read only when the caller says (a crawl
	// always does); without pages the counts it gave stand. A route whose CSS
	// could not be read was not checked.
	if len(pages) > 0 {
		read := map[string]bool{}
		for _, p := range pages {
			if p.Route != "" && p.States != nil && p.States.Failure == "" {
				read[p.Route] = true
			}
		}
		info.ComponentRoutes = append([]string{}, withFamily...)
		info.CheckedRoutes = slices.Sorted(maps.Keys(read))
	}
	if next.Refreshed == nil {
		next.Refreshed = map[string]Refresh{}
	}
	next.Refreshed[family] = info
	if err := next.validate(s.data.Shots); err != nil {
		return err
	}
	s.data.Pages = merged
	s.data.StateGraph = next
	s.rev++
	return nil
}

// restrictTo is the graph as one family saw it, for comparing a component
// crawl's findings with that family's previous ones only.
func (g *StateGraph) restrictTo(family string) *StateGraph {
	r := &StateGraph{ID: g.ID, Version: g.Version, Skipped: map[string]*StateCounts{}}
	for _, e := range g.Evidence {
		if e.Example.Family == family {
			r.Evidence = append(r.Evidence, e)
		}
	}
	r.Edges = derivedEdges(r.Evidence)
	if c := g.Skipped[family]; c != nil {
		r.Skipped[family] = c
	}
	if f, ok := g.Findings[family]; ok {
		r.Findings = map[string][]Finding{family: f}
	}
	if f, ok := g.Reviews[family]; ok {
		r.Reviews = map[string][]Review{family: f}
	}
	if d, ok := g.Dimensions[family]; ok {
		r.Dimensions = map[string][]Dimension{family: d}
	}
	return r
}

// derivedEdges is the edge list Add builds for records already accepted.
func derivedEdges(records []Evidence) []Edge {
	var edges []Edge
	for i, e := range records {
		if e.Origin != "captured" && e.Measured() {
			edges = appendEdges(edges, records[:i], e, false)
		}
	}
	return edges
}

// mergeComponentGraph is base without family plus fresh. Other families
// keep the same records in the same order, so their family-local indices,
// findings, statuses and counts are unchanged; edges are derived again.
func mergeComponentGraph(base, fresh *StateGraph, family string) (*StateGraph, error) {
	next := &StateGraph{ID: fresh.ID, Version: StatesVersion, Skipped: map[string]*StateCounts{},
		Findings: map[string][]Finding{}, Reviews: map[string][]Review{}, Dimensions: map[string][]Dimension{}}
	if base != nil {
		next.PreviousID, next.RenderedAt, next.SourceMapHint, next.ResetFailed = base.ID, base.RenderedAt, base.SourceMapHint, base.ResetFailed
		for id, r := range base.Refreshed {
			if id != family {
				if next.Refreshed == nil {
					next.Refreshed = map[string]Refresh{}
				}
				next.Refreshed[id] = r
			}
		}
		for id, c := range base.Skipped {
			if id != family {
				next.Skipped[id] = c
			}
		}
		for id, f := range base.Findings {
			if id != family {
				next.Findings[id] = f
			}
		}
		for id, r := range base.Reviews {
			if id != family {
				next.Reviews[id] = r
			}
		}
		for id, d := range base.Dimensions {
			if id != family {
				next.Dimensions[id] = d
			}
		}
		for _, id := range base.BeyondBudget {
			if id != family {
				next.BeyondBudget = append(next.BeyondBudget, id)
			}
		}
		for _, e := range base.Evidence {
			if e.Example.Family != family {
				next.Evidence = append(next.Evidence, e)
			}
		}
		if base.Recheck != nil && !base.Recheck.concerns(family, base) {
			next.Recheck = base.Recheck
		}
	}
	if fresh.SourceMapHint != "" {
		next.SourceMapHint = fresh.SourceMapHint
	}
	next.ResetFailed = min(MaxEvidence, next.ResetFailed+fresh.ResetFailed)
	counts := *fresh.Skipped[family]
	records := fresh.Evidence
	// Captures come after the renders. Those that no longer fit beside the
	// other families are counted as cut, the way Add counts them.
	room := MaxEvidence - len(next.Evidence)
	for len(records) > room && len(records) > 0 && records[len(records)-1].Origin == "captured" {
		records = records[:len(records)-1]
		counts.Captured--
		counts.CapturesCut++
	}
	if len(records) > room {
		return nil, fmt.Errorf("the component's %d states do not fit beside the other components' %d records (%d per library); run a full crawl", len(records), len(next.Evidence), MaxEvidence)
	}
	next.Evidence = append(next.Evidence, records...)
	next.Edges = derivedEdges(next.Evidence)
	next.Skipped[family] = &counts
	if f, ok := fresh.Findings[family]; ok {
		next.Findings[family] = f
	}
	if r, ok := fresh.Reviews[family]; ok {
		next.Reviews[family] = r
	}
	if d, ok := fresh.Dimensions[family]; ok {
		next.Dimensions[family] = d
	}
	if slices.Contains(fresh.BeyondBudget, family) {
		next.BeyondBudget = append(next.BeyondBudget, family)
	}
	return next, nil
}

// concerns reports whether a targeted recheck result is about family.
func (r *Recheck) concerns(family string, g *StateGraph) bool {
	for _, x := range r.Results {
		if x.Family == family {
			return true
		}
	}
	for _, x := range r.NotRechecked {
		if x.Family == family {
			return true
		}
	}
	if len(r.Results) == 0 && r.Finding != "" {
		if slices.ContainsFunc(g.Findings[family], func(f Finding) bool { return f.ID == r.Finding }) ||
			slices.ContainsFunc(g.Reviews[family], func(v Review) bool { return v.ID == r.Finding }) {
			return true
		}
	}
	return false
}

// mergeComponentPages replaces only family's entries on each re-read
// route: its components and its variant states. Everything else on the
// page, its visit time and generation stay. A route the library does not
// hold yet is added with only family's components and marked Only.
func mergeComponentPages(stored map[string]*Page, fresh []Page, family string, gen int) (map[string]*Page, error) {
	out := maps.Clone(stored)
	if out == nil {
		out = map[string]*Page{}
	}
	own := func(c PageComponent) bool { return c.Family == family }
	for _, p := range fresh {
		comps := slices.Collect(func(yield func(PageComponent) bool) {
			for _, c := range p.Obs.Components {
				if own(c) && !yield(c) {
					return
				}
			}
		})
		prev := stored[p.Route]
		if prev == nil {
			page := Page{Route: p.Route, Path: p.Path, VisitedAt: p.VisitedAt, Gen: gen, Only: family, Obs: p.Obs}
			page.Obs.Components = comps
			// The page was read for one component: its tokens are not the
			// library's until a whole crawl reads it.
			page.Obs.Tokens, page.Obs.Vars, page.Obs.VarsTotal, page.Obs.Links = map[string]map[string]TokenUse{}, nil, 0, nil
			if p.States != nil && p.States.Failure == "" {
				page.States = familyStatesOnly(p.States, family)
			} else if p.States != nil {
				page.States = &StatesPage{Version: StatesVersion, Failure: p.States.Failure}
			}
			out[p.Route] = &page
			continue
		}
		next := *prev
		next.Obs.Components = append(slices.DeleteFunc(slices.Clone(prev.Obs.Components), own), comps...)
		if len(next.Obs.Components) > MaxComponents {
			return nil, fmt.Errorf("%s would hold %d component variants, over the %d kept per page; run a full crawl", p.Route, len(next.Obs.Components), MaxComponents)
		}
		if p.States != nil && p.States.Failure == "" {
			if prev.States == nil {
				next.States = familyStatesOnly(p.States, family)
			} else {
				states, err := mergeFamilyStates(prev.States, p.States, family)
				if err != nil {
					return nil, fmt.Errorf("%s: %w", p.Route, err)
				}
				next.States = states
			}
		} else if prev.Only == family {
			if p.States != nil {
				next.States = &StatesPage{Version: StatesVersion, Failure: p.States.Failure}
			} else {
				next.States = nil
			}
		} else if prev.States != nil {
			next.States = stripFamilyStates(prev.States, family)
		}
		out[p.Route] = &next
	}
	if len(out) > MaxPages {
		return nil, fmt.Errorf("the library would hold %d routes, over the %d it keeps; run a full crawl", len(out), MaxPages)
	}
	return out, nil
}

func familyStatesOnly(p *StatesPage, family string) *StatesPage {
	next := *p
	next.Variants = slices.DeleteFunc(slices.Clone(p.Variants), func(v VariantStates) bool { return v.Family != family })
	return &next
}

func stripFamilyStates(p *StatesPage, family string) *StatesPage {
	next := *p
	next.Variants = slices.DeleteFunc(slices.Clone(p.Variants), func(v VariantStates) bool { return v.Family == family })
	if len(p.RuleKeys) == 0 {
		return &next
	}
	var keys []string
	index := map[string]int{}
	remap := func(rule int) int {
		if rule < 0 || rule >= len(p.RuleKeys) {
			return rule
		}
		key := p.RuleKeys[rule]
		if i, ok := index[key]; ok {
			return i
		}
		i := len(keys)
		index[key] = i
		keys = append(keys, key)
		return i
	}
	next.GlobalWitnesses = slices.Clone(p.GlobalWitnesses)
	for i := range next.GlobalWitnesses {
		next.GlobalWitnesses[i].Rule = remap(next.GlobalWitnesses[i].Rule)
	}
	for i := range next.Variants {
		v := &next.Variants[i]
		v.Records = slices.Clone(v.Records)
		for j := range v.Records {
			v.Records[j].Rule = remap(v.Records[j].Rule)
		}
		v.Witnesses = slices.Clone(v.Witnesses)
		for j := range v.Witnesses {
			v.Witnesses[j].Rule = remap(v.Witnesses[j].Rule)
		}
	}
	next.RuleKeys = keys
	if n, ok := p.Counts["rules"]; ok {
		next.Counts = maps.Clone(p.Counts)
		next.Counts["rules"] = n - (len(p.RuleKeys) - len(keys))
	}
	return &next
}

// mergeFamilyStates swaps family's variant states on a stored page for the
// fresh ones. Record rule indices address the page's own RuleKeys, so fresh
// indices are moved into the stored table, appending keys it lacks.
func mergeFamilyStates(stored, fresh *StatesPage, family string) (*StatesPage, error) {
	next := *stored
	next.RuleKeys = slices.Clone(stored.RuleKeys)
	index := make(map[string]int, len(next.RuleKeys))
	for i, key := range next.RuleKeys {
		if _, seen := index[key]; !seen {
			index[key] = i
		}
	}
	remap := func(rule int) (int, error) {
		if rule < 0 || rule >= len(fresh.RuleKeys) {
			return 0, errors.New("a CSS state record names a rule the page did not index")
		}
		key := fresh.RuleKeys[rule]
		if i, ok := index[key]; ok {
			return i, nil
		}
		if len(next.RuleKeys) >= MaxStateRules {
			return 0, fmt.Errorf("the page's CSS rule table is full (%d rules); run a full crawl", MaxStateRules)
		}
		index[key] = len(next.RuleKeys)
		next.RuleKeys = append(next.RuleKeys, key)
		return index[key], nil
	}
	variants := slices.DeleteFunc(slices.Clone(stored.Variants), func(v VariantStates) bool { return v.Family == family })
	for _, v := range fresh.Variants {
		if v.Family != family {
			continue
		}
		v.Records = slices.Clone(v.Records)
		for i := range v.Records {
			rule, err := remap(v.Records[i].Rule)
			if err != nil {
				return nil, err
			}
			v.Records[i].Rule = rule
		}
		v.Witnesses = slices.Clone(v.Witnesses)
		for i := range v.Witnesses {
			rule, err := remap(v.Witnesses[i].Rule)
			if err != nil {
				return nil, err
			}
			v.Witnesses[i].Rule = rule
		}
		variants = append(variants, v)
	}
	if len(variants) > MaxComponents {
		return nil, fmt.Errorf("the page would hold %d variant state readings, over the %d kept; run a full crawl", len(variants), MaxComponents)
	}
	next.Variants = variants
	if raw, err := json.Marshal(&next); err != nil || len(raw) > MaxStatesBytes {
		return nil, errors.New("the page's CSS state reading would exceed its size budget; run a full crawl")
	}
	return &next, nil
}
