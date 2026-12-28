// Package uiinventory turns the page measurements a UI inventory recorded into
// an audit: every font, control style and design value an app draws, linked to
// the pages and components that use it, as a static catalogue
// (Pro: whole_site; docs/design/2026-12-14-ui-inventory-pro.md).
//
// Its input is page-authored and therefore hostile. decode.go is the one place
// it is let in: closed lists for kinds and properties, a character allowlist
// for values, length and count limits for everything else.
package uiinventory

import "time"

// Version of the stored inventory.json.
const Version = 1

// Limits of one inventory. Each is counted when it is hit and reported in
// Inventory.Limits.
const (
	maxVariants    = 1500
	maxSamples     = 40
	maxPages       = 300
	maxTokens      = 1500
	maxNearPairs   = 200
	maxItemsPerCap = 500
	maxComponents  = 500
)

// maxOutput bounds the page and component files of one catalogue, which repeat
// the styles they hold. Past it they say so and link to the style lists.
const maxOutput = 32 << 20

// Near-duplicate thresholds. The catalogue states them.
const (
	NearColor    = 5.0  // CIE76 distance in Lab
	NearAlpha    = 0.05 // difference in opacity
	NearLength   = 2.0  // px
	NearFontSize = 1.0  // px
	NearWeight   = 100.0
	NearProps    = 3 // at most this many properties differ
)

// Kinds of element, in catalogue order.
var Kinds = []string{"button", "link", "input", "heading", "surface", "icon"}

// TokenRoles in catalogue order.
var TokenRoles = []string{"text", "background", "border", "icon", "radius", "shadow", "spacing"}

// ColorRoles are the token roles whose values are colours.
var ColorRoles = []string{"text", "background", "border", "icon"}

// OtherComponents stands for components past the per-capture or the per-inventory limit.
const OtherComponents = "+other"

// Use is how often something appears on one page: the most seen at once at
// one viewport width.
type Use struct {
	Page   string `json:"page"`
	N      int    `json:"n"`
	Widths []int  `json:"widths"`
}

// Owner is a component that draws something. Name is "" for unknown.
type Owner struct {
	Name   string   `json:"name"`
	Source string   `json:"source,omitempty"`
	N      int      `json:"n"`
	Pages  []string `json:"pages"`
}

// Sample is one real element.
type Sample struct {
	ID        string `json:"id"`
	Page      string `json:"page"`
	Path      string `json:"path,omitempty"` // an example address; "" when it held a token
	Selector  string `json:"selector"`
	Component string `json:"component,omitempty"`
	Source    string `json:"source,omitempty"`
	Label     string `json:"label,omitempty"`
	Width     int    `json:"width"`
}

// Node is one box of a masked picture.
type Node struct {
	Type  string            `json:"t"` // box, text or icon
	Style map[string]string `json:"s,omitempty"`
	Text  string            `json:"x,omitempty"`
	Kids  []*Node           `json:"c,omitempty"`
}

// Variant is one drawn style: every element of a kind, level or type group and
// state whose measured properties are equal.
type Variant struct {
	ID             string                       `json:"id"`
	Name           string                       `json:"name"` // "Button 1"
	Kind           string                       `json:"kind"`
	Sub            string                       `json:"sub,omitempty"`
	State          string                       `json:"state,omitempty"`
	Style          map[string]string            `json:"style"`
	Count          int                          `json:"count"`
	Pages          []Use                        `json:"pages"`
	Components     []Owner                      `json:"components"`
	Samples        []Sample                     `json:"samples"`
	SamplesDropped int                          `json:"samples_dropped,omitempty"`
	Declared       map[string]map[string]string `json:"declared,omitempty"`
	Picture        *Node                        `json:"picture,omitempty"`
}

// Font is one rendered type style.
type Font struct {
	ID         string   `json:"id"`
	Family     string   `json:"family"` // rendered; "" when it could not be measured
	How        string   `json:"how"`    // measured, generic, default, unknown
	Declared   string   `json:"declared"`
	Missing    []string `json:"missing,omitempty"` // asked for first, not rendered
	Size       string   `json:"size"`
	Weight     string   `json:"weight"`
	LineHeight string   `json:"line_height"`
	Style      string   `json:"style,omitempty"`
	Count      int      `json:"count"`
	Pages      []Use    `json:"pages"`
	Components []Owner  `json:"components"`
	Samples    []Sample `json:"samples"`
}

// Fallback reports whether the page asked for a font by name and drew another.
func (f *Font) Fallback() string {
	if f.How == "unknown" {
		return ""
	}
	for _, m := range f.Missing {
		if !platformFont(m) {
			return m
		}
	}
	return ""
}

// Token is one design value in one role.
type Token struct {
	ID         string  `json:"id"`
	Role       string  `json:"role"`
	Value      string  `json:"value"`
	Count      int     `json:"count"`
	Pages      []Use   `json:"pages"`
	Components []Owner `json:"components"`
	Sample     Sample  `json:"sample"`
}

// Page is one URL template that was measured.
type Page struct {
	ID       string         `json:"id"`
	Template string         `json:"template"`
	Path     string         `json:"path,omitempty"`
	Widths   []int          `json:"widths"`
	Captures int            `json:"captures"`
	Elements int            `json:"elements"`
	Missed   map[string]int `json:"missed,omitempty"`
	CostMs   float64        `json:"cost_ms"`    // slowest capture, total
	SliceMs  float64        `json:"slice_ms"`   // longest uninterrupted piece of work
	Slices   int            `json:"max_slices"` // most pieces one capture took
}

// Near is a pair of variants that almost match.
type Near struct {
	A     string `json:"a"` // variant id
	B     string `json:"b"`
	Diffs []Diff `json:"diffs"`
}

// Diff is one differing property.
type Diff struct {
	Prop string `json:"prop"`
	A    string `json:"a"`
	B    string `json:"b"`
}

// Finding is one thing worth a developer's attention.
type Finding struct {
	Key      string   `json:"key"` // stable across inventories
	Kind     string   `json:"kind"`
	Title    string   `json:"title"`
	Evidence []string `json:"evidence,omitempty"`
	Variants []string `json:"variants,omitempty"`
	Fix      string   `json:"fix"`
}

// Summary is what stopping an inventory replies with.
type Summary struct {
	Name     string   `json:"name"`
	Dir      string   `json:"dir"`
	URL      string   `json:"url"` // the catalogue on the proxy
	Headline []string `json:"headline"`
}

// Inventory is one stored audit.
type Inventory struct {
	Version  int       `json:"version"`
	Name     string    `json:"name"`
	Origin   string    `json:"origin"`
	Start    time.Time `json:"start"`
	End      time.Time `json:"end"`
	Captures int       `json:"captures"`
	Pages    []Page    `json:"pages"`
	Variants []Variant `json:"variants"`
	Fonts    []Font    `json:"fonts"`
	Tokens   []Token   `json:"tokens"`
	Near     []Near    `json:"near"`
	Findings []Finding `json:"findings"`
	Limits   []string  `json:"limits"`
}
