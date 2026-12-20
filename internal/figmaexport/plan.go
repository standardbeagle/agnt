package figmaexport

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type object = map[string]any
type SaveRequest struct {
	Name     string          `json:"name"`
	FileURL  string          `json:"fileUrl"`
	Snapshot json.RawMessage `json:"snapshot"`
	Plan     json.RawMessage `json:"plan"`
	Images   []ImageData     `json:"images"`
}

type ImageData struct {
	ID      string `json:"id"`
	DataURL string `json:"dataURL"`
	Alt     string `json:"alt"`
	From    string `json:"from"`
}

type Saved struct {
	Slug     string `json:"slug"`
	ExportID string `json:"exportId"`
	Dir      string `json:"dir"`
	Steps    int    `json:"steps"`
	Limits   int    `json:"limits"`
}

type Image struct {
	Mime  string `json:"mime"`
	W     int    `json:"w"`
	H     int    `json:"h"`
	Bytes int    `json:"bytes"`
	SHA1  string `json:"sha1,omitzero"`
	File  string `json:"file,omitzero"`
}

type Plan struct {
	V      string            `json:"v"`
	Name   string            `json:"name"`
	Vars   []Variable        `json:"vars"`
	Images map[string]*Image `json:"images"`
	Root   *Node             `json:"root"`
	Limits []Limit           `json:"limits"`
	Stats  json.RawMessage   `json:"stats"`
}

type Variable struct {
	DeclID      string `json:"declId"`
	Name        string `json:"name"`
	Type        string `json:"type"`
	Value       any    `json:"value"`
	AliasOf     string `json:"aliasOf,omitzero"`
	Description string `json:"description"`
}

type Limit struct {
	Node     string `json:"node"`
	Layer    string `json:"layer"`
	PlanNode string `json:"planNode"`
	Property string `json:"property"`
	CSS      string `json:"css"`
	Tier     string `json:"tier"`
	Did      string `json:"did"`
	Why      string `json:"why"`
}

type Box struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

type Node struct {
	ID                      string            `json:"id"`
	Type                    string            `json:"type"`
	Role                    string            `json:"role"`
	Name                    string            `json:"name"`
	SnapshotNodes           []json.RawMessage `json:"snapshotNodes"`
	X                       float64           `json:"x"`
	Y                       float64           `json:"y"`
	W                       float64           `json:"w"`
	H                       float64           `json:"h"`
	Box                     *Box              `json:"box,omitzero"`
	SizingH                 string            `json:"sizingH,omitzero"`
	SizingV                 string            `json:"sizingV,omitzero"`
	LayoutPositioning       string            `json:"layoutPositioning,omitzero"`
	Layout                  *Layout           `json:"layout,omitzero"`
	Grid                    *Grid             `json:"grid,omitzero"`
	Fills                   []Paint           `json:"fills,omitzero"`
	Strokes                 []Paint           `json:"strokes,omitzero"`
	StrokeAlign             string            `json:"strokeAlign,omitzero"`
	StrokeWeight            *float64          `json:"strokeWeight,omitzero"`
	Weights                 []float64         `json:"weights,omitzero"`
	StrokesIncludedInLayout bool              `json:"strokesIncludedInLayout,omitzero"`
	DashPattern             []float64         `json:"dashPattern,omitzero"`
	Radii                   []float64         `json:"radii,omitzero"`
	Effects                 []Effect          `json:"effects,omitzero"`
	Opacity                 *float64          `json:"opacity,omitzero"`
	BlendMode               string            `json:"blendMode,omitzero"`
	Visible                 *bool             `json:"visible,omitzero"`
	ClipsContent            bool              `json:"clipsContent,omitzero"`
	Rotation                float64           `json:"rotation,omitzero"`
	MinWidth                *float64          `json:"minWidth,omitzero"`
	MaxWidth                *float64          `json:"maxWidth,omitzero"`
	MinHeight               *float64          `json:"minHeight,omitzero"`
	MaxHeight               *float64          `json:"maxHeight,omitzero"`
	Text                    *Text             `json:"text,omitzero"`
	SVG                     string            `json:"svg,omitzero"`
	Inv                     json.RawMessage   `json:"inv,omitzero"`
	Note                    string            `json:"note,omitzero"`
	Children                []*Node           `json:"children,omitzero"`
}

type Layout struct {
	Mode                    string  `json:"mode"`
	Cols                    []Track `json:"cols,omitzero"`
	Rows                    []Track `json:"rows,omitzero"`
	PaddingTop              float64 `json:"paddingTop,omitzero"`
	PaddingRight            float64 `json:"paddingRight,omitzero"`
	PaddingBottom           float64 `json:"paddingBottom,omitzero"`
	PaddingLeft             float64 `json:"paddingLeft,omitzero"`
	ItemSpacing             float64 `json:"itemSpacing,omitzero"`
	CounterAxisSpacing      float64 `json:"counterAxisSpacing,omitzero"`
	GridRowGap              float64 `json:"gridRowGap,omitzero"`
	GridColumnGap           float64 `json:"gridColumnGap,omitzero"`
	LayoutWrap              string  `json:"layoutWrap,omitzero"`
	PrimaryAxisAlignItems   string  `json:"primaryAxisAlignItems,omitzero"`
	CounterAxisAlignItems   string  `json:"counterAxisAlignItems,omitzero"`
	CounterAxisAlignContent string  `json:"counterAxisAlignContent,omitzero"`
	ItemReverseZIndex       bool    `json:"itemReverseZIndex,omitzero"`
}

type Track struct {
	Type  string  `json:"type"`
	Value float64 `json:"value"`
}

type Grid struct {
	Row int    `json:"row"`
	Col int    `json:"col"`
	Rs  int    `json:"rs"`
	Cs  int    `json:"cs"`
	H   string `json:"h,omitzero"`
	V   string `json:"v,omitzero"`
}

type Paint struct {
	Type              string             `json:"type"`
	Color             map[string]float64 `json:"color,omitzero"`
	Opacity           *float64           `json:"opacity,omitzero"`
	Var               string             `json:"var,omitzero"`
	Img               string             `json:"img,omitzero"`
	ScaleMode         string             `json:"scaleMode,omitzero"`
	GradientTransform [][]float64        `json:"gradientTransform,omitzero"`
	GradientStops     []Stop             `json:"gradientStops,omitzero"`
}

type Stop struct {
	Position float64            `json:"position"`
	Color    map[string]float64 `json:"color"`
}

type Effect struct {
	Type                 string             `json:"type"`
	Color                map[string]float64 `json:"color,omitzero"`
	Offset               map[string]float64 `json:"offset,omitzero"`
	Radius               float64            `json:"radius"`
	Spread               *float64           `json:"spread,omitzero"`
	Visible              bool               `json:"visible"`
	BlendMode            string             `json:"blendMode,omitzero"`
	ShowShadowBehindNode bool               `json:"showShadowBehindNode,omitzero"`
}

type Font struct {
	Families []string `json:"families"`
	Weight   float64  `json:"weight"`
	Italic   bool     `json:"italic"`
}

type Style struct {
	Font          Font    `json:"font"`
	Size          float64 `json:"size"`
	LineHeight    any     `json:"lineHeight,omitzero"`
	LetterSpacing float64 `json:"letterSpacing"`
	TextCase      string  `json:"textCase,omitzero"`
	Decoration    string  `json:"decoration,omitzero"`
}

type Run struct {
	Style
	Range []int   `json:"range"`
	Fills []Paint `json:"fills,omitempty"`
}

type Text struct {
	Style
	Chars          string `json:"chars"`
	Ranges         []Run  `json:"ranges,omitempty"`
	Align          string `json:"align,omitempty"`
	TextAutoResize string `json:"textAutoResize,omitempty"`
	Truncation     string `json:"truncation,omitempty"`
	MaxLines       int    `json:"maxLines,omitempty"`
}

type Snapshot struct {
	V      string        `json:"v"`
	Name   string        `json:"name"`
	Path   string        `json:"path"`
	Width  float64       `json:"width"`
	Root   *snapshotNode `json:"root"`
	Limits []Limit       `json:"limits"`
}

type snapshotNode struct {
	Value    json.RawMessage `json:"value"`
	Before   *snapshotNode   `json:"before"`
	After    *snapshotNode   `json:"after"`
	ID       string          `json:"id"`
	Tag      string          `json:"tag"`
	Attrs    object          `json:"attrs"`
	Editable bool            `json:"editable"`
	Text     string          `json:"text"`
	Field    *field          `json:"field"`
	Children []*snapshotNode `json:"children"`
}

type field struct {
	Value       json.RawMessage `json:"value"`
	Type        string          `json:"type"`
	Blanked     bool            `json:"blanked"`
	Placeholder string          `json:"placeholder"`
}

var keyRE = regexp.MustCompile("^[0-9A-Za-z]{22,128}$")
var pageRE = regexp.MustCompile("^[0-9]+-[0-9]+$")

// ParseFileURL extracts the destination file or branch and optional page hint.
func ParseFileURL(raw string) (string, string, error) {
	bad := errors.New("Use an HTTPS Figma Design file link from figma.com/design/ or figma.com/file/.")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || (u.Host != "www.figma.com" && u.Host != "figma.com") {
		return "", "", bad
	}
	parts := strings.Split(strings.TrimPrefix(u.EscapedPath(), "/"), "/")
	if len(parts) < 2 || !one(parts[0], "design file") || !keyRE.MatchString(parts[1]) {
		return "", "", bad
	}
	key := parts[1]
	if len(parts) > 2 && parts[2] == "branch" {
		if len(parts) < 4 || !keyRE.MatchString(parts[3]) {
			return "", "", bad
		}
		key = parts[3]
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(query["node-id"]) > 1 {
		return "", "", bad
	}
	id := query.Get("node-id")
	if query.Has("node-id") && !pageRE.MatchString(id) {
		return "", "", bad
	}
	return key, strings.Replace(id, "-", ":", 1), nil
}

func one(v, choices string) bool {
	return v != "" && !strings.Contains(v, " ") && strings.Contains(" "+choices+" ", " "+v+" ")
}

func optional(v, choices string) bool { return v == "" || one(v, choices) }

func validName(s string) bool { return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 200 }

func decode(raw []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if !json.Valid(raw) {
		return errors.New("invalid JSON")
	}
	return d.Decode(dst)
}

var imageID = regexp.MustCompile("^img[1-9][0-9]*$")

const blendModes = "NORMAL PASS_THROUGH DARKEN MULTIPLY LINEAR_BURN COLOR_BURN LIGHTEN SCREEN LINEAR_DODGE COLOR_DODGE OVERLAY SOFT_LIGHT HARD_LIGHT DIFFERENCE EXCLUSION HUE SATURATION COLOR LUMINOSITY"

func checkValues(v any, depth int) error {
	if depth > 160 {
		return errors.New("JSON too deep")
	}
	switch x := v.(type) {
	case float64:
		if math.Abs(x) > 1e5 {
			return errors.New("number outside supported range")
		}
	case object:
		for k, child := range x {
			if k == "__proto__" {
				return errors.New("invalid object key")
			}
			if k == "bytes" && depth == 2 {
				continue
			}
			if err := checkValues(child, depth+1); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range x {
			if err := checkValues(child, depth+1); err != nil {
				return err
			}
		}
	}
	return nil
}

func validate(raw, snap []byte) (Plan, Snapshot, error) {
	var p Plan
	var s Snapshot
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return p, s, err
	}
	if err := checkValues(value, 0); err != nil {
		return p, s, err
	}
	if err := decode(raw, &p); err != nil {
		return p, s, err
	}
	if err := json.Unmarshal(snap, &s); err != nil {
		return p, s, err
	}
	if p.V != "agnt.figma/1" || s.V != "agnt.figma.snapshot/1" || s.Root == nil || !validName(p.Name) || !strings.HasPrefix(s.Path, "/") || strings.ContainsAny(s.Path, "?#") || s.Width <= 0 || s.Width > 1e5 {
		return p, s, errors.New("invalid export version, name, path or viewport")
	}
	placeholders := map[string]string{}
	// Capture records editable boxes in the snapshot limits.
	editable := map[string]bool{}
	for _, l := range s.Limits {
		if l.Property == "contenteditable" && l.Node != "" {
			editable[l.Node] = true
		}
	}
	if err := privacy(s.Root, editable, placeholders, "", false, 1); err != nil {
		return p, s, err
	}
	return p, s, p.validate(placeholders)
}

var privateValue = errors.New("refusing form data: blank input values before exporting")

func privacy(n *snapshotNode, editable map[string]bool, pass map[string]string, placeholder string, protected bool, depth int) error {
	if n == nil || depth > 64 {
		return errors.New("invalid snapshot depth")
	}
	if n.Value != nil {
		return privateValue
	}
	control := one(strings.ToLower(n.Tag), "input select textarea")
	if n.Editable || editable[n.ID] {
		protected = true
	}
	for k, v := range n.Attrs {
		if strings.EqualFold(k, "contenteditable") && v != "false" && v != false {
			protected = true
		}
	}
	if protected || control || n.Field != nil {
		for k := range n.Attrs {
			k = strings.ToLower(k)
			if one(k, "value alt title label") || strings.HasPrefix(k, "aria-") {
				return privateValue
			}
		}
	}
	if control && n.Field == nil {
		return privateValue
	}
	if f := n.Field; f != nil {
		typ := strings.ToLower(f.Type)
		attr, _ := n.Attrs["type"].(string)
		if f.Value != nil || !f.Blanked && (!one(typ, "submit reset button") || attr != "" && !strings.EqualFold(typ, attr)) {
			return privateValue
		}
		if f.Blanked || typ == "password" || strings.EqualFold(attr, "password") {
			protected = true
			placeholder = f.Placeholder
		}
	}
	if protected && n.Text != "" && n.Text != placeholder {
		return privateValue
	}
	for _, pseudo := range []*snapshotNode{n.Before, n.After} {
		if pseudo != nil {
			if err := privacy(pseudo, editable, pass, placeholder, protected, depth+1); err != nil {
				return err
			}
		}
	}
	if protected && n.ID != "" {
		pass[n.ID] = placeholder
	}
	for _, c := range n.Children {
		if err := privacy(c, editable, pass, placeholder, protected, depth+1); err != nil {
			return err
		}
	}
	return nil
}

func (n *Node) refs() []string {
	var refs []string
	for _, raw := range n.SnapshotNodes {
		var id string
		if json.Unmarshal(raw, &id) != nil {
			var r struct{ ID string }
			if json.Unmarshal(raw, &r) == nil {
				id = r.ID
			}
		}
		refs = append(refs, id)
	}
	return refs
}

func (p Plan) validate(placeholders map[string]string) error {
	vars := map[string]Variable{}
	for _, v := range p.Vars {
		if strings.ContainsAny(v.Name, ".{}") || !validName(v.DeclID) || v.DeclID == "__proto__" || !validName(v.Name) || vars[v.DeclID].Type != "" || !one(v.Type, "COLOR FLOAT") {
			return errors.New("invalid or duplicate variable")
		}
		if v.Type == "FLOAT" {
			if _, ok := v.Value.(float64); !ok {
				return errors.New("invalid float variable")
			}
		} else {
			c, ok := v.Value.(object)
			if !ok || len(c) != 4 {
				return errors.New("invalid color variable")
			}
			for _, k := range []string{"r", "g", "b", "a"} {
				if x, ok := c[k].(float64); !ok || x < 0 || x > 1 {
					return errors.New("invalid color channel")
				}
			}
		}
		vars[v.DeclID] = v
	}
	visited := map[string]bool{}
	for _, v := range vars {
		seen := map[string]bool{}
		for !visited[v.DeclID] && v.AliasOf != "" {
			if seen[v.DeclID] || vars[v.AliasOf].Type != v.Type {
				return errors.New("invalid variable alias or cycle")
			}
			seen[v.DeclID] = true
			v = vars[v.AliasOf]
		}
		for k := range seen {
			visited[k] = true
		}
	}
	ids := map[string]bool{}
	var walk func(*Node, int, string, bool) error
	walk = func(n *Node, depth int, placeholder string, private bool) error {
		if len(ids) >= 500 || depth > 64 {
			return errors.New("Select a smaller component")
		}
		if n == nil || n.ID != fmt.Sprintf("s%d", len(ids)+1) || !validName(n.Name) || !one(n.Type, "FRAME TEXT RECTANGLE SVG") || !one(n.Role, "direct merged-text wrapper generated vector placeholder") {
			return errors.New("invalid layer or duplicate plan id")
		}
		ids[n.ID] = true
		bad := fmt.Errorf("invalid plan properties on layer %q", n.Name)
		if n.Box != nil && (n.Box.W < 0 || n.Box.H < 0) || n.W < 0 || n.H < 0 || one(n.Type, "TEXT FRAME") && n.Box == nil {
			return bad
		}
		if len(n.SVG) > 200<<10 {
			return fmt.Errorf("layer %q exceeds 200 KB. Simplify the SVG and try again", n.Name)
		}
		if (n.Type == "TEXT") != (n.Text != nil) || (n.Type == "SVG") != (n.SVG != "") || n.Type != "FRAME" && (len(n.Children) > 0 || n.Layout != nil) {
			return bad
		}
		for _, size := range []*float64{n.MinWidth, n.MaxWidth, n.MinHeight, n.MaxHeight, n.StrokeWeight} {
			if size != nil && *size < 0 {
				return bad
			}
		}
		for _, list := range [][]float64{n.Radii, n.Weights, n.DashPattern} {
			for _, v := range list {
				if v < 0 {
					return bad
				}
			}
		}
		if !optional(n.SizingH, "FIXED FILL HUG") || !optional(n.SizingV, "FIXED FILL HUG") || !optional(n.LayoutPositioning, "AUTO ABSOLUTE") || !optional(n.BlendMode, blendModes) || !optional(n.StrokeAlign, "INSIDE CENTER OUTSIDE") || !opacity(n.Opacity) || len(n.Radii) != 0 && len(n.Radii) != 4 || len(n.Weights) != 0 && len(n.Weights) != 4 {
			return bad
		}
		if l := n.Layout; l != nil {
			if !one(l.Mode, "NONE HORIZONTAL VERTICAL GRID") || !optional(l.LayoutWrap, "WRAP NO_WRAP") || !optional(l.PrimaryAxisAlignItems, "MIN CENTER MAX SPACE_BETWEEN") || !optional(l.CounterAxisAlignItems, "MIN CENTER MAX BASELINE") || !optional(l.CounterAxisAlignContent, "AUTO SPACE_BETWEEN") {
				return bad
			}
			if l.Mode == "GRID" && (len(l.Rows) == 0 || len(l.Cols) == 0) {
				return bad
			}
			for _, track := range append(l.Rows, l.Cols...) {
				if !one(track.Type, "FIXED FLEX HUG") || track.Value < 0 {
					return bad
				}
			}
		}
		if g := n.Grid; g != nil && (g.Row < 0 || g.Col < 0 || g.Cs < 1 || g.Rs < 1 || !optional(g.H, "AUTO MIN CENTER MAX") || !optional(g.V, "AUTO MIN CENTER MAX")) {
			return bad
		}
		for _, e := range n.Effects {
			if !one(e.Type, "DROP_SHADOW INNER_SHADOW LAYER_BLUR BACKGROUND_BLUR") || !optional(e.BlendMode, blendModes) || e.Radius < 0 {
				return bad
			}
		}
		var bindings any
		if len(n.Inv) > 0 {
			if err := json.Unmarshal(n.Inv, &bindings); err != nil || !references(bindings, vars) {
				return bad
			}
		}
		paints := append(n.Fills, n.Strokes...)
		for _, ref := range n.refs() {
			if ref == "" {
				return bad
			}
			if ph, ok := placeholders[ref]; ok {
				placeholder = ph
				private = true
			}
		}
		if t := n.Text; t != nil {
			if (private || len(placeholders) > 0 && len(n.SnapshotNodes) == 0) && t.Chars != "" && t.Chars != placeholder {
				return privateValue
			}
			units := utf16.Encode([]rune(t.Chars))
			if utf8.RuneCountInString(t.Chars) > 20000 {
				return fmt.Errorf("layer %q exceeds 20000 characters. Split its text into smaller layers", n.Name)
			}
			if !t.Style.valid() || !optional(t.Align, "LEFT CENTER RIGHT JUSTIFIED") || !optional(t.TextAutoResize, "NONE WIDTH_AND_HEIGHT HEIGHT TRUNCATE") || !optional(t.Truncation, "DISABLED ENDING") || t.MaxLines < 0 {
				return bad
			}
			for _, r := range t.Ranges {
				if len(r.Range) != 2 || r.Range[0] < 0 || r.Range[0] >= r.Range[1] || r.Range[1] > len(units) || !r.Style.valid() {
					return bad
				}
				for _, i := range r.Range {
					if i < len(units) && units[i] >= 0xdc00 && units[i] <= 0xdfff {
						return bad
					}
				}
				paints = append(paints, r.Fills...)
			}
		}
		for _, a := range paints {
			if !optional(a.ScaleMode, "FILL FIT CROP TILE") || !one(a.Type, "SOLID IMAGE GRADIENT_LINEAR GRADIENT_RADIAL GRADIENT_ANGULAR GRADIENT_DIAMOND") || !opacity(a.Opacity) || a.Var != "" && (vars[a.Var].Type != "COLOR" || a.Type != "SOLID") || (a.Type == "IMAGE") != (a.Img != "") || a.Img != "" && (p.Images[a.Img] == nil || !one(a.ScaleMode, "FILL FIT CROP TILE")) {
				return bad
			}
		}
		for _, c := range n.Children {
			if err := walk(c, depth+1, placeholder, private); err != nil {
				return err
			}
		}
		return nil
	}
	if err := walk(p.Root, 1, "", false); err != nil {
		return err
	}
	for _, l := range p.Limits {
		if !ids[l.PlanNode] || !validName(l.Layer) || l.Node == "" || !validName(l.Property) || l.Tier != "approximates" && l.Tier != "does not map" || utf8.RuneCountInString(l.CSS) > 200 || !validName(l.Did) || !validName(l.Why) {
			return errors.New("invalid limit entry")
		}
	}
	return nil
}

func opacity(v *float64) bool { return v == nil || *v >= 0 && *v <= 1 }

func references(v any, vars map[string]Variable) bool {
	switch a := v.(type) {
	case object:
		for k, b := range a {
			if k == "var" && b != nil {
				if s, ok := b.(string); !ok || vars[s].Type == "" {
					return false
				}
			} else if !references(b, vars) {
				return false
			}
		}
	case []any:
		for _, b := range a {
			if !references(b, vars) {
				return false
			}
		}
	}
	return true
}

func (s Style) valid() bool {
	if s.LineHeight != nil && s.LineHeight != "AUTO" {
		if v, ok := s.LineHeight.(float64); !ok || v < 0 {
			return false
		}
	}
	for _, family := range s.Font.Families {
		if !validName(family) {
			return false
		}
	}
	return len(s.Font.Families) > 0 && s.Font.Weight >= 1 && s.Font.Weight <= 1000 && s.Size > 0 && optional(s.TextCase, "ORIGINAL UPPER LOWER TITLE SMALL_CAPS SMALL_CAPS_FORCED") && optional(s.Decoration, "NONE UNDERLINE STRIKETHROUGH")
}
