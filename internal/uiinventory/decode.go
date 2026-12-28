package uiinventory

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// wire types: what inventory.js sends.
type wireCapture struct {
	V        int            `json:"v"`
	Path     string         `json:"path"`
	Width    int            `json:"width"`
	Elements int            `json:"elements"`
	Missed   map[string]int `json:"missed"`
	Ms       float64        `json:"ms"`
	Slices   int            `json:"slices"`
	Longest  float64        `json:"longest"`
	Items    []wireItem     `json:"items"`
	Fonts    []wireFont     `json:"fonts"`
	Tokens   []wireToken    `json:"tokens"`

	template string // derived from Path
	example  string // Path, or "" when it must not be kept
}

type wireItem struct {
	Kind     string                       `json:"kind"`
	Sub      string                       `json:"sub"`
	State    string                       `json:"state"`
	Style    map[string]string            `json:"style"`
	N        int                          `json:"n"`
	Comps    map[string]int               `json:"comps"`
	Declared map[string]map[string]string `json:"declared"`
	Samples  []wireSample                 `json:"samples"`
	Tree     *Node                        `json:"tree"`
}

type wireSample struct {
	Sel   string `json:"sel"`
	Comp  string `json:"comp"`
	Src   string `json:"src"`
	Label string `json:"label"`
}

type wireFont struct {
	Family   string         `json:"family"`
	How      string         `json:"how"`
	Declared string         `json:"declared"`
	Missing  []string       `json:"missing"`
	Size     string         `json:"size"`
	Weight   string         `json:"weight"`
	LH       string         `json:"lh"`
	Style    string         `json:"style"`
	N        int            `json:"n"`
	Comps    map[string]int `json:"comps"`
	Sel      []string       `json:"sel"`
}

type wireToken struct {
	Role  string         `json:"role"`
	Value string         `json:"value"`
	N     int            `json:"n"`
	Comps map[string]int `json:"comps"`
	Sel   string         `json:"sel"`
}

func set(names ...string) map[string]bool {
	m := make(map[string]bool, len(names))
	for _, n := range names {
		m[n] = true
	}
	return m
}

var (
	kindSet  = set(Kinds...)
	roleSet  = set(TokenRoles...)
	stateSet = set("", "disabled", "hover", "focus", "active")
	subSet   = map[string]map[string]bool{
		"input":   set("text", "checkbox", "radio", "range", "color", "file", "textarea", "select"),
		"heading": set("h1", "h2", "h3", "h4", "h5", "h6"),
		"icon":    set("svg", "img"),
	}
	// styleProps is every property a variant or a picture may carry.
	styleProps = set("font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-transform",
		"text-decoration", "color", "background-color", "background-image", "border", "border-top", "border-right", "border-bottom",
		"border-left", "border-radius", "box-shadow", "padding", "width", "height", "min-height", "fill", "stroke",
		"display", "flex-direction", "align-items", "justify-content", "gap")
	declaredProp = regexp.MustCompile(`^(color|background|border|outline|box-shadow|text-decoration|opacity|transform|filter)[a-z-]{0,40}$`)
	missedSet    = set("elements", "variants", "tokens", "frames", "canvases", "sheets", "animating", "state_rules", "trimmed")
	howSet       = set("measured", "generic", "default", "unknown")

	valueChars = regexp.MustCompile(`^[A-Za-z0-9 #%.,()/+*_"'-]{1,300}$`)
	fetchFunc  = regexp.MustCompile(`(?i)(url|src|image|image-set|cross-fade|element|expression|attr|env|paint)\s*\(`)
	hiddenRune = regexp.MustCompile(`[\x00-\x1f\x7f\x{200b}-\x{200f}\x{2028}-\x{202e}\x{2060}-\x{2069}\x{feff}]`)
	digitsOnly = regexp.MustCompile(`^[0-9]{1,12}$`)
	uuidOnly   = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)
)

// cleanValue returns v when it is a plain CSS value: no address, no block or
// declaration punctuation, brackets and quotes balanced. Otherwise "".
func cleanValue(v string) string {
	v = strings.TrimSpace(v)
	if !valueChars.MatchString(v) || fetchFunc.MatchString(v) {
		return ""
	}
	depth := 0
	for _, c := range v {
		switch c {
		case '(':
			depth++
		case ')':
			depth--
		}
		if depth < 0 {
			return ""
		}
	}
	if depth != 0 || strings.Count(v, `"`)%2 != 0 || strings.Count(v, `'`)%2 != 0 {
		return ""
	}
	return v
}

// cleanText drops invisible characters and cuts to max runes.
func cleanText(s string, max int) string {
	s = strings.ToValidUTF8(hiddenRune.ReplaceAllString(s, ""), "")
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max-1]) + "…"
	}
	return s
}

func cleanStyle(in map[string]string, allow func(string) bool) (out map[string]string, dropped int) {
	out = map[string]string{}
	for p, v := range in {
		if !allow(p) {
			dropped++
			continue
		}
		if c := cleanValue(v); c != "" {
			out[p] = c
		} else {
			dropped++
		}
	}
	return out, dropped
}

func styleProp(p string) bool { return styleProps[p] }

func clampCount(n int) int { return min(max(n, 0), 100000) }

func cleanComps(in map[string]int) map[string]int {
	out := map[string]int{}
	for name, n := range in {
		name = cleanText(name, 80)
		if name != "" && n > 0 && len(out) <= 64 {
			out[name] = clampCount(n)
		}
	}
	return out
}

func cleanNode(n *Node, depth int, budget *int) *Node {
	if n == nil || depth > 6 || *budget <= 0 {
		return nil
	}
	*budget--
	switch n.Type {
	case "text":
		return &Node{Type: "text", Text: cleanText(n.Text, 40)}
	case "icon", "box":
	default:
		return nil
	}
	st, _ := cleanStyle(n.Style, styleProp)
	out := &Node{Type: n.Type, Style: st}
	if n.Type == "box" {
		for _, k := range n.Kids {
			if c := cleanNode(k, depth+1, budget); c != nil {
				out.Kids = append(out.Kids, c)
			}
		}
	}
	return out
}

// templateOf splits a recorded path into its URL template and an example that
// is safe to keep: one whose replaced segments are plain numbers or UUIDs.
// Any other replaced segment may be a token, so the example is dropped.
func templateOf(path string) (template, example string, err error) {
	if len(path) > 2000 || !proxy.LocalPath(path) || strings.ContainsRune(path, '?') {
		return "", "", fmt.Errorf("page path is not a path on this app")
	}
	base, hash, hasHash := strings.Cut(path, "#")
	template = replaytest.TemplatePath(base)
	if hasHash {
		template += "#" + replaytest.TemplatePath(hash)
	}
	raw, tpl := strings.Split(path, "/"), strings.Split(template, "/")
	if len(raw) == len(tpl) {
		example = path
		for i := range raw {
			if raw[i] != tpl[i] && !digitsOnly.MatchString(raw[i]) && !uuidOnly.MatchString(raw[i]) {
				example = ""
				break
			}
		}
	}
	return cleanText(template, 300), example, nil
}

// decode validates one capture. dropped counts parts that were refused.
func decode(raw []byte) (c *wireCapture, dropped int, err error) {
	c = &wireCapture{}
	if err := json.Unmarshal(raw, c); err != nil {
		return nil, 0, fmt.Errorf("unreadable capture: %w", err)
	}
	if c.V != 1 {
		return nil, 0, errors.New("capture has an unknown version")
	}
	if c.template, c.example, err = templateOf(c.Path); err != nil {
		return nil, 0, err
	}
	c.Width = min(max(c.Width, 0), 20000)
	c.Elements = clampCount(c.Elements)
	missed := map[string]int{}
	for k, n := range c.Missed {
		if missedSet[k] && n > 0 {
			missed[k] = clampCount(n)
		}
	}
	c.Missed = missed

	items := c.Items[:0]
	for _, it := range c.Items {
		if len(items) >= maxItemsPerCap || !kindSet[it.Kind] || !stateSet[it.State] || it.N <= 0 ||
			(subSet[it.Kind] == nil && it.Sub != "") || (subSet[it.Kind] != nil && !subSet[it.Kind][it.Sub]) {
			dropped++
			continue
		}
		var d int
		it.Style, d = cleanStyle(it.Style, styleProp)
		dropped += d
		it.N, it.Comps = clampCount(it.N), cleanComps(it.Comps)
		decl := map[string]map[string]string{}
		for state, props := range it.Declared {
			if state == "" || !stateSet[state] {
				continue
			}
			if m, _ := cleanStyle(props, declaredProp.MatchString); len(m) > 0 {
				decl[state] = m
			}
		}
		it.Declared = decl
		if len(it.Samples) > 5 {
			it.Samples = it.Samples[:5]
		}
		for i := range it.Samples {
			s := &it.Samples[i]
			s.Sel, s.Comp, s.Src, s.Label = cleanText(s.Sel, 600), cleanText(s.Comp, 80), cleanText(s.Src, 200), cleanText(s.Label, 24)
		}
		budget := 40
		it.Tree = cleanNode(it.Tree, 1, &budget)
		items = append(items, it)
	}
	c.Items = items

	fonts := c.Fonts[:0]
	for _, f := range c.Fonts {
		if len(fonts) >= maxItemsPerCap || !howSet[f.How] || f.N <= 0 {
			dropped++
			continue
		}
		f.Family, f.Declared, f.Style = cleanText(f.Family, 80), cleanText(f.Declared, 200), cleanValue(f.Style)
		f.Size, f.Weight, f.LH = cleanValue(f.Size), cleanValue(f.Weight), cleanValue(f.LH)
		if len(f.Missing) > 10 {
			f.Missing = f.Missing[:10]
		}
		for i := range f.Missing {
			f.Missing[i] = cleanText(f.Missing[i], 80)
		}
		if len(f.Sel) > 2 {
			f.Sel = f.Sel[:2]
		}
		for i := range f.Sel {
			f.Sel[i] = cleanText(f.Sel[i], 600)
		}
		f.N, f.Comps = clampCount(f.N), cleanComps(f.Comps)
		fonts = append(fonts, f)
	}
	c.Fonts = fonts

	tokens := c.Tokens[:0]
	for _, t := range c.Tokens {
		t.Value = cleanValue(t.Value)
		if len(tokens) >= maxItemsPerCap || !roleSet[t.Role] || t.Value == "" || t.N <= 0 {
			dropped++
			continue
		}
		t.Sel, t.N, t.Comps = cleanText(t.Sel, 600), clampCount(t.N), cleanComps(t.Comps)
		tokens = append(tokens, t)
	}
	c.Tokens = tokens
	return c, dropped, nil
}
