package designlib

import (
	"fmt"
	"hash/fnv"
	"math"
	"regexp"
	"sort"
	"strings"
)

// Spacing differences compare like with like. outliers() judges a length
// against every length on the site, so it cannot see a card with 20px of
// padding where every other card has 24px: both are common values. Here each
// kind of element (the selectors that name it) is compared with itself across
// all the pages.

const (
	// MaxBoxes is how many distinct element-and-spacing combinations one page
	// keeps.
	MaxBoxes = 200
	// A value is the usual one for a kind when at least usualMin elements and
	// usualShare of them have it.
	usualMin   = 3
	usualShare = 0.6
	// A kind with no usual value is shown as split when it has at least this
	// many elements and at most maxSplit values, two of them in repeated use.
	splitMin = 4
	maxSplit = 4
)

// boxProps are the lengths a Box carries, in order.
var boxProps = [10]string{"padding-top", "padding-right", "padding-bottom", "padding-left",
	"margin-top", "margin-right", "margin-bottom", "margin-left", "row-gap", "column-gap"}

var boxGroups = []struct {
	prop     string
	from, to int
}{{"padding", 0, 4}, {"margin", 4, 8}, {"gap", 8, 10}}

// Box is the spacing one kind of element has on a page. Keys are the
// selectors that name the kind, Mods the classes that name a variant of it
// (btn--large), Values the ten lengths of boxProps ("-" where the length is
// set by layout and says nothing).
type Box struct {
	Keys     []string `json:"k"`
	Mods     []string `json:"m,omitempty"`
	Values   []string `json:"v"`
	FontSize float64  `json:"fs,omitempty"`
	N        int      `json:"n"`
	Sel      string   `json:"sel"`
}

// SpacingChange is one CSS property that differs. Want is empty when the
// elements are split and no value is the usual one.
type SpacingChange struct {
	Prop string `json:"prop"`
	Got  string `json:"got"`
	Want string `json:"want,omitempty"`
}

// SpacingVersion is one way a kind of element is spaced.
type SpacingVersion struct {
	FP       string          `json:"fp"` // its saved copy, see Snapshot
	Value    string          `json:"value"`
	Instead  string          `json:"instead_of,omitempty"`
	Sides    string          `json:"sides,omitempty"`
	Changes  []SpacingChange `json:"changes"`
	Uses     int             `json:"uses"`
	Pages    int             `json:"pages"`
	Routes   []string        `json:"routes"`
	Examples []Example       `json:"examples"`
	// Classes are on these elements and not on the usual ones: most often the
	// rule that sets the value is one of theirs.
	Classes []string `json:"only_here,omitempty"`
	// From the saved copies: the element's opening tag and the rules that set
	// the property, against the usual element's, and what to change.
	HasCopy       bool       `json:"has_copy"`
	Tag           []DiffLine `json:"tag,omitempty"`
	CSS           []DiffLine `json:"css,omitempty"`
	Fix           string     `json:"fix,omitempty"`
	Partial       string     `json:"copy_note,omitempty"`
	scale, height int
	own           map[string]bool // see ownSelectors
}

// SpacingGroup is one kind of element whose padding, margin or gap is not the
// same everywhere.
type SpacingGroup struct {
	ID       string `json:"id"`
	Selector string `json:"selector"`
	Prop     string `json:"prop"` // padding, margin or gap
	Split    bool   `json:"split,omitempty"`
	// UsualValue is what most of them have, on UsualSides. Usual is an element
	// that shows it, absent when none has every side of it.
	UsualValue string           `json:"usual_value,omitempty"`
	UsualSides string           `json:"usual_sides,omitempty"`
	Usual      *SpacingVersion  `json:"usual,omitempty"`
	Versions   []SpacingVersion `json:"versions"`
	Uses       int              `json:"uses"`
	Pages      int              `json:"pages"`
	// NamedVariants counts elements left out because a class such as btn--large
	// says they are meant to differ.
	NamedVariants int `json:"named_variants,omitempty"`
}

var boxKeyRe = regexp.MustCompile(`^[A-Za-z0-9.\[][^{}<>;@]{0,199}$`)

func (o *PageObs) validateBoxes() {
	var out []Box
	for _, b := range o.Boxes {
		if len(out) >= MaxBoxes {
			o.Truncated = appendOnce(o.Truncated, "boxes")
			break
		}
		if b.N <= 0 || len(b.Values) != len(boxProps) || b.FontSize < 0 || b.FontSize > 1000 {
			continue
		}
		ok := true
		for _, v := range b.Values {
			ok = ok && (v == "-" || lenRe.MatchString(v))
		}
		if !ok {
			continue
		}
		var keys, mods []string
		for _, k := range b.Keys {
			if c := clean(k, 200); c == k && boxKeyRe.MatchString(k) && len(keys) < 6 {
				keys = append(keys, k)
			}
		}
		for _, m := range b.Mods {
			if c := clean(m, 60); c == m && boxKeyRe.MatchString("."+m) && len(mods) < 4 {
				mods = append(mods, m)
			}
		}
		if len(keys) == 0 {
			continue
		}
		b.Keys, b.Mods, b.N, b.Sel = keys, mods, min(b.N, 1_000_000), o.cleanSelector(b.Sel)
		out = append(out, b)
	}
	o.BoxesTotal = max(o.BoxesTotal, len(out))
	o.Boxes = out
}

type placedBox struct {
	Box
	id    int
	page  *Page
	named bool // for the kind at hand, a class says it is meant to differ
}

// fpOf names a saved copy: the element and the values it shows.
func fpOf(parts ...string) string {
	h := fnv.New32a()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return fmt.Sprintf("%08x", h.Sum32())
}

// spacingDifferences compares every kind of element with itself. varied
// counts kinds with too many values to have a usual one.
func spacingDifferences(pages []Page) (groups []SpacingGroup, varied int) {
	kinds := map[string][]placedBox{}
	id := 0
	for i := range pages {
		for _, b := range pages[i].Obs.Boxes {
			for _, k := range b.Keys {
				named := len(b.Mods) > 0
				for _, m := range b.Mods {
					named = named && k != "."+m
				}
				kinds[k] = append(kinds[k], placedBox{Box: b, id: id, page: &pages[i], named: named})
			}
			id++
		}
	}
	keys := make([]string, 0, len(kinds))
	uses := map[string]int{}
	for k, boxes := range kinds {
		keys = append(keys, k)
		for _, b := range boxes {
			uses[k] += b.N
		}
	}
	// The broadest kind first: a difference seen as "a .card unlike the other
	// cards" is not repeated for a narrower class on the same elements.
	sort.Slice(keys, func(i, j int) bool {
		if uses[keys[i]] != uses[keys[j]] {
			return uses[keys[i]] > uses[keys[j]]
		}
		return keys[i] < keys[j]
	})
	said := map[string]bool{}
	for _, k := range keys {
		var boxes []placedBox
		left := 0
		for _, b := range kinds[k] {
			if b.named {
				left += b.N
			} else {
				boxes = append(boxes, b)
			}
		}
		var own map[string]bool
		for _, g := range boxGroups {
			out, many := compareKind(k, g.prop, g.from, g.to, boxes, said)
			varied += many
			for _, o := range out {
				o.NamedVariants = left
				if own == nil {
					own = ownSelectors(kinds, k)
				}
				for vi := range o.Versions {
					o.Versions[vi].own = own
				}
				groups = append(groups, o)
			}
		}
	}
	sort.SliceStable(groups, func(i, j int) bool {
		if groups[i].Split != groups[j].Split {
			return !groups[i].Split
		}
		return groups[i].Uses > groups[j].Uses
	})
	return groups, varied
}

// ownSelectors are those whose every element, on all pages, is of kind k too.
// There are none when a page had more elements than it kept: an unseen one may
// be of another kind.
func ownSelectors(kinds map[string][]placedBox, k string) map[string]bool {
	own, shared, last := map[string]bool{}, map[string]int{}, -1
	for _, b := range kinds[k] {
		if b.id == last { // k is listed twice on it
			continue
		}
		last = b.id
		for _, c := range b.Keys {
			shared[c]++
		}
	}
	for c, n := range shared {
		own[c] = n == len(kinds[c])
	}
	for _, b := range kinds[k] {
		if b.page.Obs.BoxesTotal > len(b.page.Obs.Boxes) {
			return map[string]bool{}
		}
	}
	return own
}

type valueCount struct {
	value string
	n     int
}

func countValues(boxes []placedBox, slot int) (counts []valueCount, total int) {
	by := map[string]int{}
	for _, b := range boxes {
		if v := b.Values[slot]; v != "-" {
			by[v] += b.N
			total += b.N
		}
	}
	for v, n := range by {
		counts = append(counts, valueCount{v, n})
	}
	sort.Slice(counts, func(i, j int) bool {
		if counts[i].n != counts[j].n {
			return counts[i].n > counts[j].n
		}
		return counts[i].value < counts[j].value
	})
	return counts, total
}

func compareKind(key, prop string, from, to int, boxes []placedBox, said map[string]bool) (out []SpacingGroup, varied int) {
	want := map[int]string{}
	usualFS := map[int]float64{}
	var split []int
	for i := from; i < to; i++ {
		counts, total := countValues(boxes, i)
		if len(counts) < 2 {
			continue
		}
		switch {
		case counts[0].n >= usualMin && float64(counts[0].n) >= usualShare*float64(total):
			want[i] = counts[0].value
			fs := map[float64]int{}
			for _, b := range boxes {
				if b.Values[i] == want[i] {
					fs[b.FontSize] += b.N
				}
			}
			for f, n := range fs {
				if best := fs[usualFS[i]]; n > best || n == best && f < usualFS[i] {
					usualFS[i] = f
				}
			}
		case total >= splitMin && counts[1].n >= 2 && len(counts) <= maxSplit:
			split = append(split, i)
		case total >= splitMin && len(counts) > maxSplit:
			varied = 1
		}
	}

	if len(want) > 0 {
		versions := map[string][]placedBox{}
		changes := map[string][]SpacingChange{}
		for _, b := range boxes {
			var ch []SpacingChange
			for i := from; i < to; i++ {
				w, ok := want[i]
				if !ok || b.Values[i] == "-" || b.Values[i] == w || scalesWithText(b.Values[i], w, b.FontSize, usualFS[i]) {
					continue
				}
				ch = append(ch, SpacingChange{Prop: boxProps[i], Got: b.Values[i], Want: w})
			}
			if len(ch) > 0 {
				sig := fmt.Sprint(ch)
				versions[sig] = append(versions[sig], b)
				changes[sig] = ch
			}
		}
		g := newGroup(key, prop, boxes)
		slots := map[string]string{}
		for sig, vb := range versions {
			if alreadySaid(said, changes[sig], vb) {
				continue
			}
			g.Versions = append(g.Versions, version(key, changes[sig], vb))
			for _, c := range changes[sig] {
				slots[c.Prop] = c.Want
			}
		}
		if len(g.Versions) > 0 {
			var usual []placedBox
			// The elements that show most of the usual sides. One side can be
			// unset on all of them: the first and last of a stack.
			most, shows := 0, ""
			for _, b := range boxes {
				n, sides, same := 0, "", true
				for i := from; i < to; i++ {
					w, ok := slots[boxProps[i]]
					switch {
					case !ok:
					case b.Values[i] == w:
						n++
						sides += boxProps[i] + " "
					case b.Values[i] != "-":
						same = false
					}
				}
				if !same || n == 0 || n < most {
					continue
				}
				if n > most {
					most, shows, usual = n, sides, nil
				}
				if sides == shows {
					usual = append(usual, b)
				}
			}
			var ch, all []SpacingChange
			for i := from; i < to; i++ {
				if w, ok := slots[boxProps[i]]; ok {
					all = append(all, SpacingChange{Prop: boxProps[i], Got: w})
					if strings.Contains(shows, boxProps[i]+" ") {
						ch = append(ch, SpacingChange{Prop: boxProps[i], Got: w})
					}
				}
			}
			g.UsualValue, _, g.UsualSides = describeChanges(all)
			if len(usual) > 0 {
				u := version(key, ch, usual)
				g.Usual = &u
				for i := range g.Versions {
					g.Versions[i].Classes = without(g.Versions[i].Classes, u.Classes)
				}
				g.Usual.Classes = nil
			}
			sortVersions(g.Versions)
			out = append(out, g)
		}
	}

	if len(split) > 0 {
		versions := map[string][]placedBox{}
		changes := map[string][]SpacingChange{}
		for _, b := range boxes {
			var ch []SpacingChange
			for _, i := range split {
				if b.Values[i] != "-" {
					ch = append(ch, SpacingChange{Prop: boxProps[i], Got: b.Values[i]})
				}
			}
			if len(ch) == len(split) {
				sig := fmt.Sprint(ch)
				versions[sig] = append(versions[sig], b)
				changes[sig] = ch
			}
		}
		if len(versions) > maxSplit {
			return out, 1
		}
		g := newGroup(key, prop, boxes)
		g.Split = true
		fresh := false
		for sig, vb := range versions {
			fresh = !alreadySaid(said, changes[sig], vb) || fresh
			g.Versions = append(g.Versions, version(key, changes[sig], vb))
		}
		if fresh && len(g.Versions) > 1 {
			sortVersions(g.Versions)
			all := make([][]string, len(g.Versions))
			for i, v := range g.Versions {
				all[i] = v.Classes
			}
			for i := range g.Versions {
				mine := all[i]
				for j := range g.Versions {
					if j != i && mine != nil {
						mine = without(mine, all[j])
					}
				}
				g.Versions[i].Classes = mine
			}
			out = append(out, g)
		}
	}
	return out, varied
}

func newGroup(key, prop string, boxes []placedBox) SpacingGroup {
	g := SpacingGroup{ID: fpOf(key, prop), Selector: key, Prop: prop}
	routes := map[string]bool{}
	for _, b := range boxes {
		g.Uses += b.N
		routes[b.page.Route] = true
	}
	g.Pages = len(routes)
	return g
}

// scalesWithText reports spacing set in em: a badge with bigger text has
// bigger padding in proportion, by one rule.
func scalesWithText(got, want string, fs, usual float64) bool {
	if fs == usual || fs <= 0 || usual <= 0 {
		return false
	}
	w := px(want)
	return w != 0 && math.Abs(px(got)/w-fs/usual) < 0.02
}

// alreadySaid reports whether each of these elements already has this
// difference listed under a broader kind, and records them.
func alreadySaid(said map[string]bool, ch []SpacingChange, boxes []placedBox) bool {
	all := true
	for _, b := range boxes {
		for _, c := range ch {
			k := fmt.Sprint(b.id, c.Prop, c.Got)
			if !said[k] {
				all = false
			}
			said[k] = true
		}
	}
	return all
}

func version(key string, ch []SpacingChange, boxes []placedBox) SpacingVersion {
	v := SpacingVersion{Changes: ch}
	v.Value, v.Instead, v.Sides = describeChanges(ch)
	boxes = append([]placedBox(nil), boxes...)
	// The plainest, most used element stands for the version.
	sort.SliceStable(boxes, func(i, j int) bool {
		if len(boxes[i].Keys) != len(boxes[j].Keys) {
			return len(boxes[i].Keys) < len(boxes[j].Keys)
		}
		return boxes[i].N > boxes[j].N
	})
	routes := map[string]bool{}
	classes := map[string]int{}
	for _, b := range boxes {
		v.Uses += b.N
		routes[b.page.Route] = true
		if len(v.Examples) < maxExamplesKept {
			v.Examples = append(v.Examples, Example{Route: b.page.Route, Path: b.page.Path, Sel: b.Sel})
		}
		for _, k := range b.Keys {
			if k != key && strings.HasPrefix(k, ".") && !strings.Contains(k, " ") {
				classes[k]++
			}
		}
	}
	v.Pages, v.Routes = len(routes), sortedRoutes(routes)
	for k, n := range classes {
		if n == len(boxes) {
			v.Classes = append(v.Classes, k)
		}
	}
	sort.Strings(v.Classes)
	parts := []string{key, v.Examples[0].Path, v.Examples[0].Sel}
	for _, c := range ch {
		parts = append(parts, c.Prop, c.Got)
	}
	v.FP = fpOf(parts...)
	return v
}

func without(list, drop []string) []string {
	var out []string
	for _, s := range list {
		if !contains(drop, s) {
			out = append(out, s)
		}
	}
	return out
}

func sortVersions(vs []SpacingVersion) {
	sort.Slice(vs, func(i, j int) bool {
		if vs[i].Uses != vs[j].Uses {
			return vs[i].Uses > vs[j].Uses
		}
		return vs[i].Value+vs[i].FP < vs[j].Value+vs[j].FP
	})
}

// describeChanges says the changes in as few words as they allow: "20px" for
// "24px" on "all sides"; or each side by name when they differ.
func describeChanges(ch []SpacingChange) (value, instead, sides string) {
	same := true
	var names []string
	for _, c := range ch {
		same = same && c.Got == ch[0].Got && c.Want == ch[0].Want
		names = append(names, sideName(c.Prop))
	}
	if !same {
		var got, want []string
		for i, c := range ch {
			got = append(got, names[i]+" "+c.Got)
			if c.Want != "" {
				want = append(want, names[i]+" "+c.Want)
			}
		}
		return strings.Join(got, ", "), strings.Join(want, ", "), ""
	}
	sides = strings.Join(names, " and ")
	switch len(names) {
	case 4:
		sides = "all sides"
	case 3:
		sides = names[0] + ", " + names[1] + " and " + names[2]
	}
	if len(ch) == 2 && strings.HasSuffix(ch[0].Prop, "gap") {
		sides = "rows and columns"
	}
	return ch[0].Got, ch[0].Want, sides
}

func sideName(prop string) string {
	switch prop {
	case "row-gap":
		return "rows"
	case "column-gap":
		return "columns"
	}
	return prop[strings.IndexByte(prop, '-')+1:]
}

// DifferenceCount is how many versions differ from their kind's usual one; a
// split kind counts once.
func (s *Summary) DifferenceCount() int {
	n := 0
	for _, g := range s.Differences {
		if g.Split {
			n++
		} else {
			n += len(g.Versions)
		}
	}
	return n
}

// FindDifference returns the group and version a saved copy belongs to; the
// version is the group's usual one when usual is true.
func (s *Summary) FindDifference(fp string) (g *SpacingGroup, v *SpacingVersion, usual bool) {
	for i := range s.Differences {
		g := &s.Differences[i]
		if g.Usual != nil && g.Usual.FP == fp {
			return g, g.Usual, true
		}
		for j := range g.Versions {
			if g.Versions[j].FP == fp {
				return g, &g.Versions[j], false
			}
		}
	}
	return nil, nil, false
}
