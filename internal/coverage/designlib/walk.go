package designlib

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage"
)

// Walk says how a library was read when a person walked the app instead of a
// crawl, and what of the walk is not in it.
type Walk struct {
	Readings   int `json:"readings"`
	Dropped    int `json:"dropped,omitempty"`    // over the recording's count or size limit
	TooLarge   int `json:"too_large,omitempty"`  // one reading over its own limit
	Skipped    int `json:"skipped,omitempty"`    // page views that changed past their reading limit
	Unreadable int `json:"unreadable,omitempty"` // refused by PageObs.Admit
	OverPages  int `json:"over_pages,omitempty"` // readings of routes past MaxPages
	Moving     int `json:"moving,omitempty"`     // elements passed over part-way through a transition
	// SpacingWidth is the window width spacing was compared at.
	SpacingWidth int `json:"spacing_width,omitempty"`
}

// WalkReading is one reading of a page a person has open.
type WalkReading struct {
	Obs    json.RawMessage `json:"obs"`
	Moving int             `json:"moving"`
	At     time.Time       `json:"at"`
}

// ErrWalkUnreadable refuses a walk with no usable reading: no later attempt
// could save it.
var ErrWalkUnreadable = errors.New("nothing that was read could be used, so nothing was saved")

// WalkRoute is a page's route. A hash route ("/#/orders/12") names a page of
// its own; any other fragment, or one with a value in it, does not.
func WalkRoute(path string) string {
	route := coverage.Template(path)
	if _, frag, ok := strings.Cut(path, "#"); ok && strings.HasPrefix(strings.TrimPrefix(frag, "!"), "/") && !strings.ContainsAny(frag, "=&") {
		return strings.TrimSuffix(route, "/") + "/#" + coverage.Template(strings.TrimPrefix(frag, "!"))
	}
	return route
}

// Openable reports whether path is an address and not a route: a walk keeps
// "/orders/:id" for a page whose address held an id, which can be a person's
// or a token.
func Openable(path string) bool { return !strings.Contains(path, "/:id") }

// widthBucket is a window width to the nearest 100px below.
func widthBucket(w int) int { return w / 100 * 100 }

// mergeWalk makes one page per route from a walk's readings. The same page is
// read several times (a menu opened, the window resized), so a value counts as
// often as the reading that shows it most, not as the sum.
func mergeWalk(readings []WalkReading, walk *Walk) []Page {
	pages := map[string]*Page{}
	var order []string
	spacingAt := map[int]int{} // readings per width
	var kept []Page
	for _, r := range readings {
		obs, err := DecodeObs(r.Obs)
		if err == nil {
			err = obs.Admit()
		}
		if err != nil {
			walk.Unreadable++
			continue
		}
		walk.Moving += max(0, min(r.Moving, 1_000_000))
		w := widthBucket(obs.W)
		obs.Title, obs.Widths = "", []int{w}
		// A walk follows no links, so none are missing.
		obs.Links, obs.LinksTotal, obs.LinksUnsafe = nil, 0, 0
		obs.Truncated = slices.DeleteFunc(obs.Truncated, func(t string) bool { return t == "links" })
		for i := range obs.Components {
			obs.Components[i].Widths = []int{w}
		}
		spacingAt[w]++
		route := WalkRoute(obs.URL)
		if !Openable(route) || strings.Contains(obs.URL, "#") {
			obs.URL = route
		}
		kept = append(kept, Page{Route: route, Path: obs.URL, VisitedAt: r.At, Obs: obs})
	}
	// Spacing follows breakpoints, so it is compared at one width: the one most
	// readings were made at.
	common := -1
	for w, n := range spacingAt {
		if common < 0 || n > spacingAt[common] || n == spacingAt[common] && w > common {
			common = w
		}
	}
	walk.SpacingWidth = max(common, 0)
	for _, p := range kept {
		if p.Obs.Widths[0] != common {
			p.Obs.Boxes, p.Obs.BoxesTotal, p.Obs.BoxesRead = nil, 0, false
		}
		at := pages[p.Route]
		if at == nil {
			if len(pages) >= MaxPages {
				walk.OverPages++
				continue
			}
			pages[p.Route] = &p
			order = append(order, p.Route)
			continue
		}
		at.VisitedAt = p.VisitedAt
		at.Obs.merge(p.Obs)
	}
	out := make([]Page, 0, len(order))
	for _, route := range order {
		p := pages[route]
		// The kept components are the most used ones.
		sort.SliceStable(p.Obs.Components, func(i, j int) bool { return p.Obs.Components[i].N > p.Obs.Components[j].N })
		if err := p.Obs.Validate(); err != nil {
			walk.Unreadable++
			continue
		}
		out = append(out, *p)
	}
	return out
}

func (o *PageObs) merge(b PageObs) {
	for _, t := range b.Truncated {
		o.Truncated = appendOnce(o.Truncated, t)
	}
	o.Widths = mergeWidths(o.Widths, b.Widths)
	o.Nodes, o.Elements = max(o.Nodes, b.Nodes), max(o.Elements, b.Elements)
	o.DocH, o.UnparsedColors = max(o.DocH, b.DocH), max(o.UnparsedColors, b.UnparsedColors)
	o.CompTotal, o.VarsTotal = max(o.CompTotal, b.CompTotal), max(o.VarsTotal, b.VarsTotal)
	for kind, vals := range b.Tokens {
		if o.Tokens[kind] == nil {
			o.Tokens[kind] = map[string]TokenUse{}
		}
		for v, use := range vals {
			if use.N > o.Tokens[kind][v].N {
				o.Tokens[kind][v] = use
			}
		}
	}
	for name, v := range b.Vars {
		if o.Vars == nil {
			o.Vars = map[string]VarValue{}
		}
		if _, ok := o.Vars[name]; !ok {
			o.Vars[name] = v
		}
	}
	at := map[string]int{}
	for i, c := range o.Components {
		at[c.FP] = i
	}
	for _, c := range b.Components {
		i, ok := at[c.FP]
		if !ok {
			o.Components = append(o.Components, c)
			continue
		}
		a := &o.Components[i]
		a.Widths = mergeWidths(a.Widths, c.Widths)
		a.Owners = mergeOwners(a.Owners, c.Owners, func(x, y int) int { return max(x, y) })
		if a.States == nil {
			a.States = c.States
		}
		if c.N > a.N {
			a.N, a.Sel, a.Rect = c.N, c.Sel, c.Rect
		}
	}
	o.Fonts = mergeMost(o.Fonts, b.Fonts, func(f FontUse) string {
		return strings.Join(append([]string{f.Asked, f.Drawn, f.How}, f.Missing...), "\x00")
	}, func(f FontUse) int { return f.N })
	o.Boxes = mergeMost(o.Boxes, b.Boxes, func(x Box) string {
		return strings.Join([]string{strings.Join(x.Keys, " "), strings.Join(x.Mods, " "), strings.Join(x.Values, " ")}, "\x00")
	}, func(x Box) int { return x.N })
	o.BoxesTotal, o.BoxesRead = max(o.BoxesTotal, b.BoxesTotal, len(o.Boxes)), o.BoxesRead || b.BoxesRead
}

// mergeMost joins two lists, keeping of each key the entry with the most uses,
// and puts the most used first.
func mergeMost[T any](a, b []T, key func(T) string, uses func(T) int) []T {
	at := map[string]int{}
	for i, x := range a {
		at[key(x)] = i
	}
	for _, x := range b {
		if i, ok := at[key(x)]; !ok {
			at[key(x)] = len(a)
			a = append(a, x)
		} else if uses(x) > uses(a[i]) {
			a[i] = x
		}
	}
	sort.SliceStable(a, func(i, j int) bool { return uses(a[i]) > uses(a[j]) })
	return a
}

func mergeOwners(a, b []Owner, uses func(x, y int) int) []Owner {
	out := slices.Clone(a)
	for _, w := range b {
		if i := slices.IndexFunc(out, func(x Owner) bool { return x.Name == w.Name && x.Source == w.Source }); i >= 0 {
			out[i].N = uses(out[i].N, w.N)
		} else if len(out) < maxOwners {
			out = append(out, w)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].N > out[j].N })
	return out
}

func mergeWidths(a, b []int) []int {
	out := append(slices.Clone(a), b...)
	slices.Sort(out)
	return slices.Compact(out)
}

// apart reports whether two sets of window widths are known and share none.
func apart(a, b []int) bool {
	return len(a) > 0 && len(b) > 0 && !slices.ContainsFunc(a, func(w int) bool { return slices.Contains(b, w) })
}

func (w *Walk) gaps() []string {
	out := []string{"this library was recorded by walking the app: it holds the pages that were opened, and nothing says which were not"}
	add := func(n int, one, many string) {
		if n > 0 {
			out = append(out, fmt.Sprintf("%d %s", n, plural(n, one, many)))
		}
	}
	add(w.Dropped, "reading did not fit the recording's limits", "readings did not fit the recording's limits")
	add(w.TooLarge, "reading was too large to keep", "readings were too large to keep")
	add(w.Skipped, "page view went on changing after its last reading", "page views went on changing after their last reading")
	add(w.Unreadable, "reading could not be used (an error page or a broken reading)", "readings could not be used (error pages or broken readings)")
	if w.OverPages > 0 {
		out = append(out, fmt.Sprintf("%d %s of pages past the limit of %d routes", w.OverPages, plural(w.OverPages, "reading was", "readings were"), MaxPages))
	}
	add(w.Moving, "element was in the middle of an animation and was not read", "elements were in the middle of an animation and were not read")
	return out
}
