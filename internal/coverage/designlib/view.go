package designlib

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"html/template"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// The library page is served by the dev proxy at ViewPath to trusted
// callers only. It runs no script: the CSP allows one nonce'd stylesheet and
// same-origin images, frames (the saved copies, each under SnapshotCSP) and
// form submissions (the comparison axes).
const (
	ViewPath  = "/__agnt/design-library/"
	ShotsPath = "/__agnt/design-library/shot/"
)

// ViewCSP is the page's Content-Security-Policy for a nonce.
func ViewCSP(nonce string) string {
	return "default-src 'none'; img-src 'self'; frame-src 'self'; style-src 'nonce-" + nonce + "'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"
}

// Page-authored values reach the stylesheet only through these checks: no
// quote, semicolon, brace, backslash or angle bracket can pass.
var (
	cssValueRe    = regexp.MustCompile(`^[#a-zA-Z0-9 .,%()/-]{1,160}$`)
	cssGradientRe = regexp.MustCompile(`^(?i)(?:linear|radial|conic)-gradient\(([#a-zA-Z0-9 .,%()/-]{1,280})\)$`)
	cssFuncCallRe = regexp.MustCompile(`([a-zA-Z-]+)\s*\(`)
	cssFamilyRe   = regexp.MustCompile(`^[A-Za-z0-9 _-]{1,60}$`)
	cssLenRe      = regexp.MustCompile(`^[0-9]{1,5}(\.[0-9]{1,2})?(px|%)$`)
	weightRe      = regexp.MustCompile(`^[1-9]00$`)
)

func safeVal(v string) bool {
	if !cssValueRe.MatchString(v) {
		return false
	}
	// Functions that fetch or compute: none belongs in a computed colour,
	// length or shadow, so any of them, in any case, is refused.
	l := strings.ToLower(v)
	for _, bad := range []string{"url", "image", "expression", "var(", "attr(", "env(", "src("} {
		if strings.Contains(l, bad) {
			return false
		}
	}
	return true
}

func safeGradient(v string) bool {
	v = strings.TrimSpace(v)
	if len(v) == 0 || len(v) > 300 || !cssGradientRe.MatchString(v) {
		return false
	}
	depth := 0
	openAt := strings.IndexByte(v, '(')
	for i := openAt; i < len(v); i++ {
		switch v[i] {
		case '(':
			depth++
		case ')':
			depth--
			if depth < 0 || (depth == 0 && i != len(v)-1) {
				return false
			}
		}
	}
	if depth != 0 {
		return false
	}
	for i, m := range cssFuncCallRe.FindAllStringSubmatch(strings.ToLower(v), -1) {
		fn := m[1]
		if i == 0 {
			if fn != "linear-gradient" && fn != "radial-gradient" && fn != "conic-gradient" {
				return false
			}
			continue
		}
		switch fn {
		case "rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "lab", "lch":
		default:
			return false
		}
	}
	return true
}
func safeFamily(v string) bool { return cssFamilyRe.MatchString(v) }
func safeLen(v string) bool    { return cssLenRe.MatchString(v) }

type cssSheet struct{ b strings.Builder }

func (c *cssSheet) rule(class string, decls ...string) {
	var ok []string
	for _, d := range decls {
		if d != "" {
			ok = append(ok, d)
		}
	}
	if len(ok) > 0 {
		fmt.Fprintf(&c.b, ".%s{%s}\n", class, strings.Join(ok, ";"))
	}
}

func decl(prop, v string, check func(string) bool) string {
	if v == "" || !check(v) {
		return ""
	}
	return prop + ":" + v
}

type viewSwatch struct {
	Token
	Class string
	Near  string
	Light bool // a light swatch gets a border
}

type viewStyle struct {
	TextStyle
	Class string
}

type viewLen struct {
	Token
	Class string
	Px    float64
	Bar   int
}

type viewStateItem struct {
	SwatchClass string
	Label       string
	Value       string
}

type viewState struct {
	Label string
	Items []viewStateItem
}

type viewVariant struct {
	Findings []matrixLink
	Variant
	Class      string
	ShotURL    string
	BGClass    string
	FGClass    string
	AA         string // "AA", "AA large", "fails AA", ""
	Off        string // why this variant is off-system, or ""
	ViewStates []viewState
}

type viewComponent struct {
	Plan PlanOverview
	Component
	Variants []viewVariant
}

type viewOutlier struct {
	Outlier
	Class  string
	NClass string
	Anchor string
}

type viewData struct {
	Highlights  []findingHighlight
	Matrix      *matrixView
	S           *Summary
	Name        string
	CSS         template.CSS
	Nonce       string
	Colors      []viewSwatch
	Gradients   []viewSwatch
	Styles      []viewStyle
	Spacing     []viewLen
	Radii       []viewLen
	Shadows     []viewLen
	Components  []viewComponent
	Outliers    []viewOutlier
	TopOutliers []viewOutlier
	OffSystem   int
	Repeated    int
}

// viewCopy is one card of the differences section.
type viewCopy struct {
	G            SpacingGroup
	V            SpacingVersion
	Usual, Merge bool
	Src, Live    string
}

// NewNonce returns a fresh CSP nonce.
func NewNonce() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	// URL-safe base64: CSP allows - and _, and html/template leaves them alone
	// (it entity-escapes +, which made the attribute differ from the header).
	return base64.RawURLEncoding.EncodeToString(b[:])
}

// RenderView renders the library page.
func RenderView(s *Summary, name, nonce string) ([]byte, error) {
	return renderLibrary(s, name, nonce, nil)
}

// Use the measured corner arcs rather than clipping a rounded control
// to a rectangle of page background. Percentages scale with the image.
// previewCorners rounds a crop like the control, grow px further out.
func previewCorners(styles map[string]string, w, h int, grow float64) string {
	var x, y [4]string
	for i, corner := range []string{"top-left", "top-right", "bottom-right", "bottom-left"} {
		radius := px(styles["border-"+corner+"-radius"])
		if !(radius > 0) || math.IsInf(radius, 0) {
			radius = 0
		}
		if radius > 0 {
			radius += grow
		}
		x[i] = fmt.Sprintf("%.5f%%", 100*radius/float64(w))
		y[i] = fmt.Sprintf("%.5f%%", 100*radius/float64(h))
	}
	return strings.Join(x[:], " ") + " / " + strings.Join(y[:], " ")
}

func renderLibrary(s *Summary, name, nonce string, matrix *matrixView) ([]byte, error) {
	css := &cssSheet{}
	d := viewData{Matrix: matrix, S: s, Name: name, Nonce: nonce, OffSystem: len(s.Outliers)}
	near := map[string]string{}
	offVariant := map[string]string{}
	for _, o := range s.Outliers {
		switch o.Kind {
		case "color":
			near[o.Value] = o.Nearest
		case "variant":
			offVariant[o.FP] = o.Why
		}
	}
	colorClass := map[string]string{}
	for i, c := range s.Colors {
		cls := fmt.Sprintf("c%d", i)
		css.rule(cls, decl("background", c.Value, safeVal))
		colorClass[c.Value] = cls
		light := false
		if rgb, ok := parseHex(c.Value); ok {
			light = luminance(rgb) > 0.85 || rgb.a < 0.5
		}
		d.Colors = append(d.Colors, viewSwatch{Token: c, Class: cls, Near: near[c.Value], Light: light})
	}
	for i, g := range s.Gradients {
		cls := fmt.Sprintf("g%d", i)
		css.rule(cls, decl("background-image", g.Value, safeGradient))
		d.Gradients = append(d.Gradients, viewSwatch{Token: g, Class: cls})
	}
	stateColorSeq := 0
	swatchClassFor := func(val string) string {
		if val == "" || !safeVal(val) {
			return ""
		}
		if cls, ok := colorClass[val]; ok {
			return cls
		}
		cls := fmt.Sprintf("sc%d", stateColorSeq)
		stateColorSeq++
		css.rule(cls, decl("background", val, safeVal))
		colorClass[val] = cls
		return cls
	}
	borderColorSwatch := func(border string) string {
		fields := strings.Fields(border)
		if len(fields) == 0 {
			return ""
		}
		last := fields[len(fields)-1]
		if _, ok := parseHex(last); ok {
			return swatchClassFor(last)
		}
		return ""
	}
	for i, t := range s.TextStyles {
		cls := fmt.Sprintf("t%d", i)
		fam := ""
		if safeFamily(t.Family) {
			fam = `font-family:"` + t.Family + `",system-ui,sans-serif`
		}
		size := t.Size
		if f := px(size); !math.IsNaN(f) && f > 72 {
			size = "72px" // a specimen, not the hero
		}
		lh := t.LineHeight
		if lh == "normal" {
			lh = ""
		}
		css.rule(cls, fam, decl("font-size", size, safeLen), decl("font-weight", t.Weight, weightRe.MatchString), decl("line-height", lh, safeLen))
		d.Styles = append(d.Styles, viewStyle{TextStyle: t, Class: cls})
	}
	for i, t := range sortedByPx(s.Spacing) {
		cls := fmt.Sprintf("sp%d", i)
		f := px(t.Value)
		bar := 0
		if !math.IsNaN(f) && f > 0 {
			// √ scale: 2px still shows and 120px still fits, in order.
			bar = int(math.Min(24*math.Sqrt(f), 300))
		}
		css.rule(cls, fmt.Sprintf("width:%dpx", bar))
		d.Spacing = append(d.Spacing, viewLen{Token: t, Class: cls, Px: f, Bar: bar})
	}
	for i, t := range sortedByPx(s.Radii) {
		cls := fmt.Sprintf("r%d", i)
		v := t.Value
		if f := px(v); !math.IsNaN(f) && f > 999 {
			v = "999px"
		}
		css.rule(cls, decl("border-radius", v, safeLen))
		d.Radii = append(d.Radii, viewLen{Token: t, Class: cls, Px: px(t.Value)})
	}
	for i, t := range s.Shadows {
		cls := fmt.Sprintf("sh%d", i)
		css.rule(cls, decl("box-shadow", t.Value, safeVal))
		d.Shadows = append(d.Shadows, viewLen{Token: t, Class: cls})
	}
	// Prefer the rendered base to the style-only estimate. A textless
	// control can have opaque foreground and background colours but no
	// text contrast to grade.
	type variantKey struct{ family, fp string }
	warnings := map[variantKey][]matrixLink{}
	baseContrast := map[variantKey]float64{}
	if s.Graph != nil {
		for family, fs := range s.Graph.Findings {
			records, _ := s.Graph.FamilyEvidence(family)
			for _, f := range fs {
				seen := map[string]bool{}
				for _, i := range f.targets(records) {
					e := records[i]
					fp := e.Example.BaseFP
					if seen[fp] {
						continue
					}
					seen[fp] = true
					label := f.ShortLabel()
					if f.Kind == "contrast" {
						label = matrixState(e.Assignment) + " fails " + f.Measured
					}
					key := variantKey{family, fp}
					warnings[key] = append(warnings[key], matrixLink{Label: label, Href: "?matrix=" + family + "#finding-" + f.ID, Raw: f.Severity})
				}
			}
		}
		for _, e := range s.Graph.Evidence {
			if len(e.Assignment) == 0 && s.Graph.Eligible(e) {
				baseContrast[variantKey{e.Example.Family, e.Example.BaseFP}] = e.Measurement.Ratio
			}
		}
	}
	for ci, c := range s.Components {
		vc := viewComponent{Component: c}
		if matrix == nil && s.Graph != nil {
			vc.Plan = s.Graph.PlanOverview(c)
			vc.Plan.addExclusive(s.Exclusive, s.Graph.Dimensions[c.Family])
			if len(s.Graph.Findings[c.Family]) > 0 {
				rows, _ := s.Graph.FamilyEvidence(c.Family)
				bases := Bases(rows)
				for _, f := range s.Graph.Findings[c.Family] {
					d.Highlights = append(d.Highlights, highlight(c, describeFinding(f, rows, bases, c)))
				}
			}
		}
		if len(c.Variants) > 1 {
			d.Repeated++
		} else if c.Uses > 1 {
			d.Repeated++
		}
		for vi, v := range c.Variants {
			cls := fmt.Sprintf("v%d-%d", ci, vi)
			st := v.Style
			border := ""
			if st.Border != "" && safeVal(st.Border) {
				border = "border:" + st.Border
			}
			css.rule(cls, decl("background", st.BG, safeVal), decl("background-image", st.BGImage, safeGradient), decl("color", st.Color, safeVal), decl("border-radius", st.Radius, safeLen), border)
			vv := viewVariant{Variant: v, Findings: warnings[variantKey{c.Family, v.FP}], Class: cls, BGClass: colorClass[st.BG], FGClass: colorClass[st.Color], Off: offVariant[v.FP]}
			if v.Shot {
				vv.ShotURL = ShotsPath + v.FP + ".png"
			}
			ratio, measured := baseContrast[variantKey{c.Family, v.FP}]
			if measured {
				vv.Contrast = math.Round(ratio*100) / 100
			} else {
				ratio = v.Contrast
			}
			switch {
			case ratio == 0:
			case ratio >= 4.5:
				vv.AA = "AA"
			case ratio >= 3:
				vv.AA = "AA large only"
			default:
				vv.AA = "fails AA"
			}
			for _, sk := range []struct{ key, label string }{{"hover", "on hover"}, {"focus", "on focus"}} {
				sv, ok := v.States[sk.key]
				if !ok {
					continue
				}
				var items []viewStateItem
				if sv.BG != "" && sv.BG != st.BG {
					items = append(items, viewStateItem{SwatchClass: swatchClassFor(sv.BG), Label: "background", Value: sv.BG})
				}
				if sv.BGImage != "" && sv.BGImage != st.BGImage {
					val := sv.BGImage
					if len(val) > 60 {
						val = val[:60] + "…"
					}
					items = append(items, viewStateItem{Label: "gradient", Value: val})
				}
				if sv.Color != "" && sv.Color != st.Color {
					items = append(items, viewStateItem{SwatchClass: swatchClassFor(sv.Color), Label: "text", Value: sv.Color})
				}
				if sv.Border != "" && sv.Border != st.Border {
					items = append(items, viewStateItem{SwatchClass: borderColorSwatch(sv.Border), Label: "border", Value: sv.Border})
				}
				if sv.Radius != "" && sv.Radius != st.Radius {
					items = append(items, viewStateItem{Label: "radius", Value: sv.Radius})
				}
				if sv.Padding != "" && sv.Padding != st.Padding {
					items = append(items, viewStateItem{Label: "padding", Value: sv.Padding})
				}
				if sv.Font != "" && sv.Font != st.Font {
					items = append(items, viewStateItem{Label: "font", Value: sv.Font})
				}
				if sv.Shadow != "" && sv.Shadow != st.Shadow {
					val := sv.Shadow
					if len(val) > 60 {
						val = val[:60] + "…"
					}
					items = append(items, viewStateItem{Label: "shadow", Value: val})
				}
				if len(items) > 0 {
					vv.ViewStates = append(vv.ViewStates, viewState{Label: sk.label, Items: items})
				}
			}
			vc.Variants = append(vc.Variants, vv)
		}
		d.Components = append(d.Components, vc)
	}
	for i, o := range s.Outliers {
		vo := viewOutlier{Outlier: o, Anchor: fmt.Sprint(i)}
		if o.Kind == "color" {
			vo.Class, vo.NClass = colorClass[o.Value], colorClass[o.Nearest]
		}
		d.Outliers = append(d.Outliers, vo)
	}
	d.TopOutliers = d.Outliers[:min(len(d.Outliers), 5)]
	if matrix != nil {
		// Inner height of .mx-frame (64px minus 2px border and 10px padding;
		// finding frames use 2px border and 8px padding for the same inner height).
		const previewFrameHeight = 52
		// Only numeric crop coordinates enter the nonce'd stylesheet.
		// Keep the original PNG unchanged for pixel checks and download.
		for i, e := range matrix.Frames {
			r, b := e.PadRect, e.Subject
			if e.Shot == "" || b.W <= 0 || b.H <= 0 || r.W <= 0 || r.H <= 0 {
				continue
			}
			// Keep the same scale across states. A shadow can use the
			// entire padded capture, and an outline gets breathing room so
			// strokes on controls without horizontal padding are never clipped.
			shadow := e.Longhands["box-shadow"]
			hasShadow := shadow != "" && shadow != "none"
			hasOutline := false
			pad, ring := 5, 0.0
			if width := px(e.Longhands["outline-width"]); width > 0 && e.Longhands["outline-style"] != "" && e.Longhands["outline-style"] != "none" {
				hasOutline = true
				offset := px(e.Longhands["outline-offset"])
				if math.IsNaN(offset) {
					offset = 0
				}
				ring = width + max(0, offset)
				if extent := ring + 2; extent > float64(pad) {
					pad = int(math.Ceil(min(extent, float64(max(r.W, r.H)))))
				}
			}
			if hasShadow {
				pad = max(r.W, r.H)
			}
			x, y := max(0, b.X-pad), max(0, b.Y-pad)
			w, h := min(r.W, b.X+b.W+pad)-x, min(r.H, b.Y+b.H+pad)-y
			if w <= 0 || h <= 0 {
				continue
			}
			fmt.Fprintf(&css.b, ".shot-%d{width:%dpx;aspect-ratio:%d/%d;max-width:min(100%%,%.2fpx)}#matrix .shot-%d img{position:absolute;width:%.5f%%;left:-%.5f%%;top:-%.5f%%}", i+1, w, w, h, previewFrameHeight*float64(w)/float64(h), i+1, 100*float64(r.W)/float64(w), 100*float64(x)/float64(w), 100*float64(y)/float64(h))
			// Hide page padding in both themes, but never clip painted focus
			// outlines or shadows outside the subject. The original stays available.
			inset := fmt.Sprintf("%.5f%% %.5f%% %.5f%% %.5f%%",
				100*max(0, float64(b.Y-y)-ring)/float64(h), 100*max(0, float64(w+x-b.X-b.W)-ring)/float64(w),
				100*max(0, float64(h+y-b.Y-b.H)-ring)/float64(h), 100*max(0, float64(b.X-x)-ring)/float64(w))
			if !hasShadow && (hasOutline || pad == 5) && (hasOutline || e.Measurement == nil || !e.Measurement.FocusPaintChanged || len(e.Assignment) > 1) {
				fmt.Fprintf(&css.b, ".shot-%d{--crop:%s round %s}", i+1, inset, previewCorners(e.Longhands, w, h, ring))
			}
		}
	}
	for _, g := range s.Differences {
		// One group's frames share a scale, so its values compare by eye.
		all := append([]SpacingVersion(nil), g.Versions...)
		if g.Usual != nil {
			all = append(all, *g.Usual)
		}
		scale, height := 4, 0
		for _, v := range all {
			if v.HasCopy {
				scale = min(scale, v.scale)
			}
		}
		for _, v := range all {
			if v.HasCopy {
				height = max(height, min(snapCropH, v.height*scale/v.scale))
			}
		}
		if height > 0 {
			fmt.Fprintf(&css.b, "#g-%s .frame{height:%dpx}#g-%s .frame iframe{transform:scale(%d)}", g.ID, height, g.ID, scale)
		}
	}
	d.Highlights = topFindings(d.Highlights)
	d.CSS = template.CSS(baseCSS + matrixCSS + css.b.String())
	var b bytes.Buffer
	if err := viewTmpl.Execute(&b, d); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

var viewTmpl = template.Must(template.New("view").Funcs(template.FuncMap{
	// pct floors, so 99.6% is never shown as 100% beside an off-grid value.
	"pct": func(f float64) string {
		if f >= 1 {
			return "100%"
		}
		return strconv.FormatFloat(math.Floor(f*1000)/10, 'f', -1, 64) + "%"
	},
	"roles":       roleText,
	"requirement": func(s string) string { return strings.TrimPrefix(s, "not_rendered: ") },
	"short": func(s string, n int) string {
		if len(s) <= n {
			return s
		}
		return s[:n] + "…"
	},
	"plural": plural, "budget": func() int { return MaxFamilyEvidence }, "crawlBudget": func() int { return MaxEvidence },
	"lower": strings.ToLower, "grouped": grouped, "axisGroups": axisGroups, "spaceExplanation": func() string { return SpaceExplanation },
	"date": func(s *Summary) string { return s.GeneratedAt.Local().Format("2 Jan 2006 15:04") },
	"live": liveURL, "openable": Openable,
	"spacingWidth": func(s *Summary) int { return s.spacingWidth() },
	"card": func(g SpacingGroup, v any, usual bool, s *Summary) viewCopy {
		c := viewCopy{G: g, Usual: usual}
		switch v := v.(type) {
		case *SpacingVersion:
			c.V = *v
		case SpacingVersion:
			c.V = v
		}
		c.Src = SnapPath + c.V.FP
		if !s.onDisk && len(c.V.Examples) > 0 && Openable(c.V.Examples[0].Path) {
			c.Live = liveURL(c.V.FP, s)
		}
		c.Merge = !usual && !g.Split && c.V.HasCopy
		return c
	},
	"join": func(l []string) string { return strings.Join(l, ", ") },
	// pathParts lets a long path break after a slash instead of inside a name.
	"pathParts": func(p string) []string { return strings.SplitAfter(p, "/") },
}).Parse(viewHTML + copyHTML + fontsHTML + matrixHTML))

// liveURL is the page that shows an element of the library on the running app.
func liveURL(fp string, s *Summary) string {
	if s.Library == "" {
		return LivePath + fp
	}
	return LivePath + fp + "?library=" + url.QueryEscape(s.Library)
}

// OnDisk reports whether the page is a file, with no app behind its links.
func (s *Summary) OnDisk() bool { return s.onDisk }

// spacingWidth is the window width Differences was read at.
func (s *Summary) spacingWidth() int {
	if s.Crawl != nil && s.Crawl.Walk != nil && s.Crawl.Walk.SpacingWidth > 0 {
		return s.Crawl.Walk.SpacingWidth
	}
	return 1280
}

// fontsHTML lists what was drawn for each family asked for. Every view shows
// it, the one-component view too.
const fontsHTML = `{{define "fonts"}}{{if .}}<h3>Fonts as drawn</h3>
<p class="lede">The CSS names a list of families; this is the one the browser drew. A red row asks for a font the browser did not have.</p>
<table class="fonts"><thead><tr><th>Asked for</th><th>Drawn</th><th>Used</th><th>Where</th></tr></thead><tbody>{{range .}}
<tr{{if .Fallback}} class="fell"{{end}}><td class="mono">{{.Asked}}</td><td class="mono">{{.DrawnText}}{{if .Fallback}}<div class="flag">{{.Fallback}} is missing</div>{{end}}</td><td>{{.Uses}}× on {{.Pages}} {{plural .Pages "page" "pages"}}</td><td class="mono">{{range .Examples}}<div>{{.Path}} · {{short .Sel 70}}</div>{{end}}{{with .Fix}}<div class="fix">Fix: {{.}}</div>{{end}}</td></tr>{{end}}
</tbody></table>{{end}}{{end}}`

const baseCSS = `
.fonts .fell td{background:var(--badbg)}.kinds{margin:0 0 14px;padding-left:18px}
:root{--ink:#111827;--muted:#535968;--line:#e5e7eb;--soft:#f9fafb;--accent:#4f46e5;--bad:#b91c1c;--badbg:#fef2f2;--ok:#166534;--okbg:#f0fdf4}
*{box-sizing:border-box}
body{margin:0;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:#fff}
a{color:var(--accent)}
.top{position:sticky;top:0;z-index:2;border-bottom:1px solid var(--line);background:#fff}
.top-inner{display:flex;align-items:baseline;gap:16px;padding:14px 28px}
.brand{font-weight:700;font-size:16px}.brand b{color:var(--accent)}
.meta{color:var(--muted)}
.wrap{display:grid;grid-template-columns:190px 1fr;gap:28px;padding:0 28px 60px}
.side{position:sticky;top:58px;align-self:start;padding-top:24px}
.side a{display:flex;justify-content:space-between;padding:6px 10px;border-radius:6px;color:var(--ink);text-decoration:none}
.side a:hover{background:var(--soft)}
.side{scroll-target-group:auto}
.side a:target-current{background:light-dark(#eef2ff,#323553);color:var(--accent);box-shadow:inset 3px 0 var(--accent);font-weight:650}
@supports not selector(:target-current){
body:has(#overview:target) .side a[href="#overview"],
body:has(#states:target) .side a[href="#states"],
body:has(#differences:target) .side a[href="#differences"],body:has(#differences :target) .side a[href="#differences"],
body:has(#colors:target) .side a[href="#colors"],
body:has(#gradients:target) .side a[href="#gradients"],
body:has(#type:target) .side a[href="#type"],
body:has(#spacing:target) .side a[href="#spacing"],
body:has(#shapes:target) .side a[href="#shapes"],
body:has(#components:target) .side a[href="#components"],
body:has(#offsystem:target) .side a[href="#offsystem"],
body:has(#pages:target) .side a[href="#pages"],
body:not(:has(:target)) .side a:first-child,body:has(#components :target) .side a[href="#components"],body:has(#offsystem :target) .side a[href="#offsystem"]{background:light-dark(#eef2ff,#323553);color:var(--accent);box-shadow:inset 3px 0 var(--accent);font-weight:650}
}
.side .n{color:var(--muted)}
.side .warn{color:var(--bad);font-weight:600}
section{padding-top:28px;scroll-margin-top:53px}
h2{font-size:20px;margin:0 0 4px}
.lede{color:var(--muted);margin:0 0 16px;max-width:72ch}
.plan{display:grid;grid-template-columns:minmax(90px,12%) 1fr;gap:12px;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px;overflow-wrap:anywhere}
.plan .mx-accounting{margin-left:10px}.plan .mx-accounting[open]{margin-left:0}
@media(max-width:660px){.plan .mx-accounting{margin-left:0}}
.wrap main>details summary,#states summary{color:var(--accent);cursor:pointer;font-weight:600;padding:4px 0}
.comp header a{padding:6px 16px;border-radius:7px;background:var(--accent);color:Canvas;font-weight:650;text-decoration:none}
.comp header a:hover{text-decoration:underline}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
.stat{border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.stat .v{font-size:28px;font-weight:700}
.stat .l{color:var(--muted)}
.stat.bad{border-color:#fecaca;background:var(--badbg)}.stat.bad .v{color:var(--bad)}
.swatches{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
.sw{border:1px solid var(--line);border-radius:10px;overflow:hidden}
.sw .chip{height:72px}
.sw.light .chip{border-bottom:1px solid var(--line)}
.sw .info{padding:8px 10px}
.sw .name{font-weight:600}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.dim{color:var(--muted)}
.sw.off{border-color:var(--bad);box-shadow:0 0 0 2px #fecaca}
.flag{display:inline-block;font-size:11px;font-weight:600;color:var(--bad);background:var(--badbg);border-radius:999px;padding:1px 8px}
.pill{display:inline-block;font-size:11px;color:var(--muted);background:var(--soft);border:1px solid var(--line);border-radius:999px;padding:0 7px;margin-right:4px}
.type{border:1px solid var(--line);border-radius:10px}
.type .row{display:grid;grid-template-columns:150px 1fr 230px;gap:16px;align-items:center;padding:14px 16px;border-top:1px solid var(--line)}
.type .row:first-child{border-top:0}
.spec{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.bars .row{display:grid;grid-template-columns:110px 260px 1fr;align-items:center;gap:14px;padding:5px 0}
.bar{height:14px;background:#c7d2fe;border-radius:3px}
.bar.off{background:#fca5a5}
.shapes{display:flex;flex-wrap:wrap;gap:18px}
.shape{width:120px;text-align:center}
.shape .box{height:72px;background:#eef2ff;border:1px solid #c7d2fe;margin-bottom:6px}
.shape .shadow{height:72px;background:#fff;border-radius:8px;margin:8px 0 10px}
.diff{border:1px solid var(--line);border-radius:12px;margin:0 0 20px;overflow:hidden}
.diff header{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline;padding:12px 16px;background:var(--soft);border-bottom:1px solid var(--line)}
.diff h3{margin:0;font-size:16px}.diff h3 code{font:600 15px ui-monospace,SFMono-Regular,Menlo,monospace}.diff>p{margin:0;padding:0 16px 14px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,400px),1fr));gap:20px;padding:16px}
.copy{min-width:0;scroll-margin-top:70px}.copy h4{margin:0;font-size:15px}.copy p{margin:2px 0 8px}
.copy:target{outline:2px solid var(--accent);outline-offset:8px;border-radius:4px}
.frame{position:relative;height:260px;max-width:400px;overflow:hidden;border:1px solid var(--line);border-radius:8px;background:#fff;color-scheme:light}
.frame iframe{position:absolute;top:0;left:0;width:1280px;height:260px;border:0;pointer-events:none;transform-origin:0 0}
.diff .frame.none{display:grid;place-items:center;color:#535968}
.usual .frame{border-color:var(--ok)}
.copy .mg{opacity:0}.copy:has(.m:checked) .mg{opacity:1}.copy:has(.m:checked) .as{opacity:0}
.sw2{position:relative;display:flex;margin:8px 0}.sw2 input{position:absolute;opacity:0;pointer-events:none}
.sw2 label{padding:4px 12px;border:1px solid var(--line);font-size:13px;font-weight:600;cursor:pointer}
.sw2 label:first-of-type{border-radius:7px 0 0 7px}.sw2 label:last-of-type{border-radius:0 7px 7px 0;border-left:0}
.sw2 input:checked+label{background:var(--accent);color:Canvas}.sw2 input:focus-visible+label{outline:2px solid var(--accent);outline-offset:2px}
.copy pre{margin:8px 0;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:170px;overflow:auto}
.copy .l{display:block;padding:1px 6px;color:var(--muted)}.copy .add{color:var(--bad);background:var(--badbg)}.copy .del{color:var(--ok);background:var(--okbg)}
.go{font-weight:600;margin-right:8px}
.comp{border:1px solid var(--line);border-radius:12px;margin-bottom:18px;overflow:hidden}
.comp>p{margin:0;padding:10px 16px;border-bottom:1px solid var(--line)}
.comp header{display:flex;flex-wrap:wrap;gap:12px;align-items:baseline;padding:12px 16px;background:var(--soft);border-bottom:1px solid var(--line)}
.comp header h3{margin:0;font-size:16px}
.variants{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:0}
.var{padding:14px 16px;border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
.stage{display:flex;align-items:center;justify-content:center;min-height:96px;background:#fff;border:1px solid var(--line);border-radius:8px;margin-bottom:10px;padding:10px;overflow:hidden}
.stage img{max-width:100%;max-height:160px;height:auto;object-fit:contain;display:block}
.fallback{padding:8px 16px;font-size:13px}
.stage{position:relative}
.recon{position:absolute;bottom:4px;right:6px;font-size:10px;color:var(--muted)}
.conf{font-size:11px;font-weight:600;border-radius:999px;padding:0 7px;margin-left:4px}
.conf.high{color:var(--bad);background:var(--badbg)}.conf.review{color:#92400e;background:#fef3c7}
.drift{display:grid;gap:8px;margin-top:14px}
.drift a{display:flex;gap:10px;align-items:center;padding:8px 12px;border:1px solid var(--line);border-radius:8px;color:var(--ink);text-decoration:none}
.drift a:hover{background:var(--soft)}
.kv{display:grid;grid-template-columns:78px 1fr;gap:2px 8px;font-size:12px}
.kv dt{color:var(--muted)}.kv dd{margin:0;overflow-wrap:anywhere}
.dot{display:inline-block;width:10px;height:10px;border-radius:3px;border:1px solid var(--line);vertical-align:-1px;margin-right:4px}
.aa{display:inline-block;white-space:nowrap;font-size:11px;font-weight:600;border-radius:999px;padding:1px 7px}
.badges,.scale{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.scale{gap:4px 22px;color:var(--muted);font-size:13px;margin-top:14px}
.aa,.pill,.flag{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.aa.review{color:#854410;background:#fff1d4}
.kv summary{color:var(--accent);cursor:pointer}.kv .src{display:inline-block}
.comp{scroll-margin-top:53px}
.aa.ok{color:var(--ok);background:var(--okbg)}.aa.no{color:var(--bad);background:var(--badbg)}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--muted);font-weight:600}
.pair{display:inline-flex;gap:4px;align-items:center}
.pair .dot{width:16px;height:16px}
.fix{margin-top:4px;color:var(--ok);font-weight:600}
.partial{margin:16px 28px 0;padding:12px 16px;border:1px solid #fcd34d;background:#fffbeb;border-radius:10px;color:#78350f}
.partial ul{margin:6px 0 0;padding-left:20px}
.complete{color:var(--ok);font-weight:600}
.empty{padding:40px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:12px}
@media(prefers-color-scheme:dark){
:root{color-scheme:dark;--ink:#f4f5fa;--muted:#bdc3d0;--soft:#262937;--line:#414758;--accent:#cbcaff;--ok:#ace5bf;--okbg:#173728;--bad:#ffbeb8;--badbg:#48262a}
body,.top{background:#181a22}
.stage{border-color:var(--line)}
.recon{background:var(--soft);color:var(--ink);padding:2px 4px;border-radius:3px}
}
@media (max-width:800px){.wrap{grid-template-columns:minmax(0,1fr);padding:0 14px 40px}.side{display:none}.top{position:static}.top-inner{padding:10px 14px;flex-wrap:wrap;gap:2px 12px}.bars .row{grid-template-columns:80px 1fr 1fr}.bars .bar{max-width:100%}.wrap main{overflow-wrap:anywhere}.wrap table{display:block;overflow:auto}.type .row{grid-template-columns:1fr}}
`

const viewHTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design library · {{.Name}}{{with .S.Library}} · {{.}}{{end}}</title>
<style nonce="{{.Nonce}}">{{.CSS}}</style></head>
<body>
<div class="top"><div class="top-inner"><div class="brand"><b>agnt</b> design library{{with .S.Library}} · {{.}}{{end}}</div><div class="meta">{{.Name}} · {{.S.Pages}} {{plural .S.Pages "page" "pages"}} · built {{date .S}}{{with .S.Crawl}}{{if .Walk}} · recorded by walking the app{{else if ne .Stopped "done"}} · crawl {{.Stopped}} · {{.Visited}} visited{{end}}{{if .Failed}} · {{.Failed}} failed{{end}}{{end}}</div></div></div>
{{if and (not .Matrix) .S.Gaps (gt .S.Pages 0)}}<div class="partial">{{if not .S.Complete}}<b>Partial library.</b> Every count on this page is a count of what was read; it is not the whole app.{{end}}<ul>{{range .S.Gaps}}<li>{{.}}</li>{{end}}</ul></div>{{end}}
{{if not .Matrix}}{{with .S.Crawl.StateMessage}}<p class="lede">{{.}}</p>{{end}}{{end}}
{{if .Matrix}}{{template "matrix" .Matrix}}{{else if eq .S.Pages 0}}<div class="wrap"><div></div><div class="empty"><h2>No pages yet</h2><p>Ask your AI assistant to run <span class="mono">design_library {action: "crawl"}</span>, or run it yourself, and this page fills in.</p></div></div>{{else}}
<div class="wrap">
<nav class="side">
<a href="#overview">Overview</a>
{{if .S.Graph}}<a href="#states">Findings <span class="n" title="Findings">{{.S.Graph.Total.Findings}}</span></a>{{end}}
<a href="#differences">Differences <span class="{{if .S.Differences}}warn{{else}}n{{end}}">{{.S.DifferenceCount}}</span></a>
<a href="#colors">Colors <span class="n">{{len .Colors}}</span></a>
{{if .Gradients}}<a href="#gradients">Gradients <span class="n">{{len .Gradients}}</span></a>{{end}}
<a href="#type">Typography <span class="n">{{len .Styles}}</span></a>
<a href="#spacing">Spacing <span class="n">{{len .Spacing}}</span></a>
<a href="#shapes">Radii &amp; shadows <span class="n">{{len .Radii}} · {{len .Shadows}}</span></a>
<a href="#components">Components <span class="n">{{len .Components}}</span></a>
<a href="#offsystem">Off-system <span class="{{if .OffSystem}}warn{{else}}n{{end}}">{{.OffSystem}}</span></a>
<a href="#pages">Pages <span class="n">{{.S.Pages}}</span></a>
</nav>
<main>
<section id="overview"><h2>Overview</h2>
<p class="lede">What this app is built from, read from the rendered pages{{with .S.Crawl}}{{if .Walk}} that were opened{{else}} the crawl visited{{end}}{{end}}. Values are what the browser computed; names come from the site's own CSS custom properties where one holds the value.</p>
{{template "highlights" .Highlights}}
<div class="stats">
<div class="stat"><div class="v">{{.S.Pages}}</div><div class="l">pages read · inventory{{if .S.Complete}}  <span class="complete">complete</span>{{else}} partial{{end}}</div></div>
<div class="stat"><div class="v">{{len .Colors}}</div><div class="l">colors</div></div>
<div class="stat"><div class="v">{{len .Styles}}</div><div class="l">text styles</div></div>
<div class="stat"><div class="v">{{len .Components}}</div><div class="l">components</div></div>
<div class="stat"><div class="v">{{len .Spacing}}</div><div class="l">spacing values</div></div>
<div class="stat{{if .S.Differences}} bad{{end}}"><div class="v">{{.S.DifferenceCount}}</div><div class="l"><a href="#differences">spacing differences</a></div></div>
<div class="stat{{if .OffSystem}} bad{{end}}"><div class="v">{{.OffSystem}}</div><div class="l">off-system values</div></div>
</div>

{{if .Outliers}}<div class="drift">{{range .TopOutliers}}<a href="#o-{{.Anchor}}">{{if .Class}}<span class="pair"><span class="dot {{.Class}}"></span><span class="dot {{.NClass}}"></span></span>{{end}}<span class="conf {{.Confidence}}">{{.Confidence}}</span> <span>{{.Why}}</span></a>{{end}}</div>{{end}}
</section>

{{with .S.Graph}}<section id="states"><h2>Findings and state coverage</h2>
{{with .Recheck}}<p>{{.Summary}}</p>{{end}}
{{with .Total}}<p><strong>{{.Findings}} {{plural .Findings "finding" "findings"}} · {{.Pure}} {{plural .Pure "state" "states"}} checked in isolation</strong>{{if .Impure}} · {{.Impure}} with interference{{end}}{{if .NotRendered}} · {{.NotRendered}} not rendered{{end}}</p>{{end}}
{{range $.Components}}{{$c:=$.S.Crawl.StateCoverage $.S.Graph .Family}}<div class="plan"><strong><a href="?matrix={{.Family}}#matrix">{{.Name}} →</a></strong><div>{{if .Plan.Core}}{{.Plan.Core}}{{if $c.Findings}} · <b>{{$c.Findings}} {{plural $c.Findings "finding" "findings"}}</b>{{end}}
<br>{{template "rendered" .}}
<details class="mx-accounting"><summary>{{.Plan.Disclosure}}</summary>{{template "counts" .Plan}}</details>{{else}}{{$c.ReasonsText}}{{end}}</div></div>{{end}}
<details><summary>How we counted</summary>{{with .Total}}<p>{{.Breakdown}}</p><p>{{.Records}}</p><p class="lede">{{.Gloss}}</p>{{end}}</details>
</section>{{end}}
<section id="differences"><h2>Spacing differences</h2>
<p class="lede">The same kind of element, spaced differently in different places. Each one is drawn from a saved copy of its HTML and CSS: padding is tinted green, margin orange, the gap between children violet. Read in a window {{spacingWidth .S}}px wide.</p>
{{range $g := .S.Differences}}<div class="diff" id="g-{{.ID}}"><header><h3><code>{{.Selector}}</code> {{.Prop}}</h3>
<span class="dim">{{if .Split}}no usual value: {{len .Versions}} versions in use{{else}}usually <b>{{.UsualValue}}</b>{{with .UsualSides}} on {{.}}{{end}}, {{len .Versions}} {{plural (len .Versions) "difference" "differences"}}{{end}}</span></header>
<div class="cards">{{with .Usual}}{{template "copy" (card $g . true $.S)}}{{end}}{{range .Versions}}{{template "copy" (card $g . false $.S)}}{{end}}</div>
{{if .NamedVariants}}<p class="dim">{{.NamedVariants}} more {{plural .NamedVariants "has" "have"}} a size class of its own, so {{plural .NamedVariants "it is" "they are"}} not compared.</p>{{end}}</div>
{{else}}{{if not .S.SpacingPages}}<p class="empty">Not compared yet. This library was read before agnt compared spacing: run the crawl again.</p>{{else if or .S.VariedKinds (lt .S.SpacingPages .S.Pages)}}<p class="empty">No differences among what was compared.</p>{{else}}<p class="empty">No differences: every kind of element that repeats has the same padding, margin and gap wherever it appears.</p>{{end}}{{end}}
{{if and .S.SpacingPages (lt .S.SpacingPages .S.Pages)}}<p class="dim">Spacing was read on {{.S.SpacingPages}} of {{.S.Pages}} pages. Run the crawl again to compare the rest.</p>{{end}}
{{if .S.VariedKinds}}<p class="dim">{{.S.VariedKinds}} {{plural .S.VariedKinds "kind" "kinds"}} of element had too many different spacings to have a usual one, so {{plural .S.VariedKinds "it is" "they are"}} not listed.</p>{{end}}
</section>

<details><summary>DESIGN.md export</summary><p>Colors · {{.S.ColorTokens}}</p><p>Spacing · {{len .Spacing}} observed values</p></details>
<section id="colors"><h2>Colors</h2>
<p class="lede">Every color the pages render, most used first, with where it is used. A red outline is a near-duplicate of a color the site uses far more.</p>
<div class="swatches">{{range .Colors}}
<div class="sw{{if .Light}} light{{end}}{{if .Outlier}} off{{end}}" id="c-{{.Class}}"><div class="chip {{.Class}}"></div><div class="info">
<div class="name">{{.Name}}{{if .Outlier}} <span class="flag">off-system</span>{{end}}</div>
<div class="mono">{{.Value}}{{if .Var}} · {{.Var}}{{end}}</div>
{{if .Aliases}}<div class="mono dim">also {{join .Aliases}}</div>{{end}}
<div class="dim">{{roles .Roles}} · {{.Uses}}× on {{.Pages}} {{plural .Pages "page" "pages"}}</div>
{{if .Near}}<div class="dim">≈ <span class="mono">{{.Near}}</span></div>{{end}}
<details><summary class="dim">where</summary>{{range .Examples}}<div class="mono">{{.Path}} · {{.Sel}}</div>{{end}}{{if .Props}}<div class="dim">{{join .Props}}</div>{{end}}</details>
</div></div>{{end}}
</div></section>

{{if .Gradients}}<section id="gradients"><h2>Gradients</h2>
<p class="lede">Background gradients in use, most used first.</p>
<div class="swatches">{{range .Gradients}}
<div class="sw" id="g-{{.Class}}"><div class="chip {{.Class}}"></div><div class="info">
<div class="name">{{.Name}}</div>
<div class="mono">{{short .Value 80}}{{if .Var}} · {{.Var}}{{end}}</div>
{{if .Aliases}}<div class="mono dim">also {{join .Aliases}}</div>{{end}}
<div class="dim">{{.Uses}}× on {{.Pages}} {{plural .Pages "page" "pages"}}</div>
<details><summary class="dim">where</summary>{{range .Examples}}<div class="mono">{{.Path}} · {{.Sel}}</div>{{end}}{{if .Props}}<div class="dim">{{join .Props}}</div>{{end}}</details>
</div></div>{{end}}
</div></section>{{end}}

<section id="type"><h2>Typography</h2>
<p class="lede">Text styles (family, size, line height and weight used together), largest first.</p>
<div class="type">{{range .Styles}}
<div class="row"><div><b>{{.Name}}</b>{{with .Headings}} <span class="pill">{{join .}}</span>{{end}}<div class="dim">{{.Uses}}× · {{.Pages}} {{plural .Pages "page" "pages"}}</div></div>
<div class="spec {{.Class}}">The quick brown fox jumps over the lazy dog</div>
<div class="mono dim">{{.Family}} · {{.Size}}/{{.LineHeight}} · {{.Weight}}</div></div>{{end}}
</div>
{{template "fonts" .S.Fonts}}</section>

<section id="spacing"><h2>Spacing</h2>
<p class="lede">Padding, vertical margin and gap values in use, smallest first; bar length grows with the square root of the value.{{if .S.SpacingGrid.Base}} {{pct .S.SpacingGrid.OnGrid}} of uses sit on a {{.S.SpacingGrid.Base}}px grid; values off it are red.{{end}}</p>
<div class="bars">{{range .Spacing}}
<div class="row"><div><b>{{.Name}}</b> <span class="mono dim">{{.Value}}</span></div><div><div class="bar {{.Class}}{{if .Outlier}} off{{end}}"></div></div><div class="dim">{{.Uses}}× on {{.Pages}} {{plural .Pages "page" "pages"}}{{if .Outlier}} <span class="flag">off-system</span>{{end}}</div></div>{{end}}
</div></section>

<section id="shapes"><h2>Radii &amp; shadows</h2>
<div class="shapes">{{range .Radii}}<div class="shape"><div class="box {{.Class}}"></div><b>{{.Name}}</b><div class="mono dim">{{.Value}} · {{.Uses}}×</div>{{if .Outlier}}<span class="flag">off-system</span>{{end}}</div>{{end}}</div>
{{if .Shadows}}<div class="shapes">{{range .Shadows}}<div class="shape"><div class="shadow {{.Class}}"></div><b>{{.Name}}</b><div class="dim">{{.Uses}}×</div><div class="mono dim">{{short .Value 90}}</div></div>{{end}}</div>{{end}}
</section>

<section id="components"><h2>Components</h2>
<p class="lede">Repeated pieces of UI, grouped by structure into families; each family's variants differ in style. Most-used first, with previews where available.</p>
{{with .S.KindStyles}}<ul class="kinds">{{range .}}<li>{{.}}</li>{{end}}</ul>{{end}}
{{range .Components}}<div class="comp" id="component-{{.Family}}"><header><h3>{{.Name}}</h3>{{if not $.S.Library}}<a href="?matrix={{.Family}}#matrix">Matrix</a>{{end}}{{if ne .Name .Kind}}<span class="pill">{{.Kind}}</span>{{end}}<span class="dim">{{len .Variants}} {{plural (len .Variants) "variant" "variants"}} · {{.Uses}}× on {{.Pages}} {{plural .Pages "page" "pages"}}</span></header>
{{if $.S.Graph}}{{with $.S.Crawl.StateCoverage $.S.Graph .Family}}<p>{{if .Pure}}{{.Pure}} {{plural .Pure "state" "states"}} checked in isolation{{else}}{{.ReasonsText}}{{end}}{{if .Findings}} · <strong>{{.Findings}} {{plural .Findings "finding" "findings"}}</strong>{{end}}{{if .Impure}} · {{.Impure}} with interference{{end}}{{if .NotRendered}} · {{.NotRendered}} not rendered{{end}}</p>{{end}}{{end}}
<div class="variants">{{range .Variants}}<div class="var" id="v-{{.FP}}">
<div class="stage">{{if .ShotURL}}<img src="{{.ShotURL}}"{{if and .ShotWidth .ShotHeight}} width="{{.ShotWidth}}" height="{{.ShotHeight}}"{{end}} alt="{{.Name}} as rendered" loading="lazy">{{if .ShotStale}}<span class="recon">screenshot from an earlier crawl</span>{{end}}{{else}}<span class="fallback {{.Class}}">{{.Name}}</span><span class="recon">no screenshot: drawn from its styles</span>{{end}}</div>
{{if .Off}}<div class="flag">off-system</div><div class="dim">{{.Off}}</div>{{end}}<div><b>{{.Name}}</b> <span class="dim">{{.Uses}}× · {{.Pages}} {{plural .Pages "page" "pages"}}</span>{{if eq .State "open"}} <span class="pill">in an opened menu</span>{{end}}</div>
<div class="badges">{{if .AA}}<span class="aa {{if eq .AA "fails AA"}}no{{else}}ok{{end}}" title="Text contrast at rest against the WCAG AA minimum. Not a conformance claim for the component.">Base text {{printf "%.2f" .Contrast}}:1{{if ne .AA "AA"}} · {{.AA}}{{end}}</span>{{end}}
{{range .Findings}}<a href="{{.Href}}" class="aa {{if eq .Raw "high"}}no{{else}}review{{end}}">{{.Label}}</a>{{end}}</div>
<dl class="kv">
{{if .Style.BG}}<dt>background</dt><dd class="mono"><span class="dot {{.BGClass}}"></span>{{.Style.BG}}</dd>{{end}}
{{if .Style.BGImage}}<dt>gradient</dt><dd class="mono">{{short .Style.BGImage 60}}</dd>{{end}}
{{if .Style.Color}}<dt>text</dt><dd class="mono"><span class="dot {{.FGClass}}"></span>{{.Style.Color}}</dd>{{end}}
{{if .Style.Border}}<dt>border</dt><dd class="mono">{{.Style.Border}}</dd>{{end}}
<dt>radius</dt><dd class="mono">{{.Style.Radius}}</dd>
<dt>padding</dt><dd class="mono">{{.Style.Padding}}</dd>
<dt>font</dt><dd class="mono">{{.Style.Font}}</dd>
{{if .Style.Shadow}}<dt>shadow</dt><dd class="mono">{{short .Style.Shadow 60}}</dd>{{end}}
{{range .ViewStates}}<dt>{{.Label}}</dt><dd class="mono">{{range $i, $it := .Items}}{{if $i}} · {{end}}{{if $it.SwatchClass}}<span class="dot {{$it.SwatchClass}}"></span>{{end}}{{$it.Label}} {{$it.Value}}{{end}}</dd>{{end}}
<dt>example</dt><dd><details><summary>{{if .Label}}{{.Label}}{{else}}{{.Name}}{{end}}</summary><span class="mono">{{.Example.Path}} · {{.Example.Sel}}</span></details></dd>
{{with .Owners}}<dt>drawn by</dt><dd class="mono">{{range $i, $o := .}}{{if $i}}, {{end}}{{$o.Name}}{{with $o.Source}} <span class="dim src">{{range pathParts .}}{{.}}<wbr>{{end}}</span>{{end}}{{end}}</dd>{{end}}
{{if and (not $.S.OnDisk) (openable .Example.Path)}}<dt></dt><dd><a href="{{live .FP $.S}}">Show on the live page</a></dd>{{end}}
</dl></div>{{end}}</div></div>{{end}}
</section>

<section id="offsystem"><h2>Off-system values</h2>
<p class="lede">Values that are almost, but not quite, one the site uses far more often: the drift to fix. Each names where it is used.</p>
{{if .Outliers}}<table><thead><tr><th>Kind</th><th>Value</th><th>Instead of</th><th>Why</th><th>Where</th></tr></thead><tbody>
{{range .Outliers}}<tr id="o-{{.Anchor}}"><td>{{.Kind}}<div><span class="conf {{.Confidence}}">{{.Confidence}}</span></div></td>
<td class="mono">{{if .Class}}<span class="pair"><span class="dot {{.Class}}"></span></span>{{end}}{{.Value}}<div class="dim">{{.Uses}}×</div></td>
<td class="mono">{{if .NClass}}<span class="pair"><span class="dot {{.NClass}}"></span></span>{{end}}{{.Nearest}}{{if .NearestVar}} <span class="dim">{{.NearestVar}}</span>{{end}}{{if .NearestUses}}<div class="dim">{{.NearestUses}}×</div>{{end}}</td>
<td>{{.Why}}<div class="fix">Fix: {{.Fix}}</div>{{if .FP}}<div><a href="#v-{{.FP}}">see this variant</a>{{if .TargetFP}} · <a href="#v-{{.TargetFP}}">see {{.Nearest}}</a>{{end}}</div>{{end}}</td>
<td class="mono">{{range .Examples}}<div>{{.Path}} · {{short .Sel 70}}</div>{{else}}{{range .Routes}}<div>{{.}}</div>{{end}}{{end}}</td></tr>{{end}}
</tbody></table>{{else}}<p class="empty">No off-system values: every color, spacing, radius and font size is either a system value or used on its own.</p>{{end}}
</section>

<section id="pages"><h2>Pages</h2>
{{with .S.Crawl}}
{{if or .AssetsFetched .AssetsRefused}}<div class="lede">Fetched from other origins for this crawl: {{.AssetsFetched}} assets ({{.AssetsRefused}} refused)
{{range .StaticAssets}}{{if .Refused}}<div><span class="mono">{{.URL}}</span> — {{.Refused}}</div>{{end}}{{end}}
{{if gt .AssetLogCut 0}}<div>{{.AssetLogCut}} more not listed</div>{{end}}</div>{{end}}
{{if or .UnsafeSkipped .Blocked .Redirects}}<div class="lede">{{if .UnsafeSkipped}}<div>Not visited, because the link looks state-changing: <span class="mono">{{join .UnsafeSkipped}}</span></div>{{end}}{{if .Blocked}}<div>Refused by the crawl's browser (left the app or looked state-changing): <span class="mono">{{join .Blocked}}</span></div>{{end}}{{if .Redirects}}<div>Redirected: <span class="mono">{{join .Redirects}}</span></div>{{end}}</div>{{end}}{{end}}
<table><thead><tr><th>Route</th><th>Title</th><th>Components</th><th>Read</th></tr></thead><tbody>
{{range .S.Routes}}<tr><td class="mono">{{.Route}}{{if ne .Route .Path}}<div class="dim">{{.Path}}</div>{{end}}</td><td>{{.Title}}</td><td>{{.Components}}</td><td class="dim">{{.VisitedAt.Format "2 Jan 15:04"}}{{if eq .Settle "low"}} · still changing{{end}}{{range .Truncated}} · {{.}} capped{{end}}</td></tr>{{end}}
</tbody></table></section>
</main></div>{{end}}
</body></html>`

const copyHTML = `{{define "copy"}}<article class="copy{{if .Usual}} usual{{end}}" id="d-{{.V.FP}}">
<h4>{{if .Usual}}Usual: {{end}}{{.V.Value}}{{if and .V.Instead (not .Usual)}} <span class="dim">instead of {{.V.Instead}}</span>{{end}}</h4>
<p class="dim">{{with .V.Sides}}{{.}}, {{end}}{{.V.Uses}}× on {{.V.Pages}} {{plural .V.Pages "page" "pages"}}</p>
{{if .V.HasCopy}}<div class="frame"><iframe class="as" src="{{.Src}}" loading="lazy" tabindex="-1" title="{{.G.Selector}} with {{.V.Value}} {{.G.Prop}}"></iframe>{{if .Merge}}<iframe class="mg" src="{{.Src}}?merged=1" loading="lazy" tabindex="-1" title="{{.G.Selector}} with {{.V.Instead}} {{.G.Prop}}"></iframe>{{end}}</div>
{{else}}<div class="frame none">No saved copy</div>{{end}}
{{if .Merge}}<div class="sw2"><input type="radio" name="s-{{.V.FP}}" id="a-{{.V.FP}}" checked><label for="a-{{.V.FP}}">As it is</label><input class="m" type="radio" name="s-{{.V.FP}}" id="m-{{.V.FP}}"><label for="m-{{.V.FP}}">Merged: {{.V.Instead}}</label></div>{{end}}
{{with .V.Fix}}<p class="fix">{{.}}</p>{{end}}
{{if or .V.CSS .V.Tag}}<pre>{{range .V.Tag}}<span class="l{{if eq .Op "-"}} del{{else if eq .Op "+"}} add{{end}}">{{.Op}} {{.Text}}</span>{{end}}{{range .V.CSS}}<span class="l{{if eq .Op "-"}} del{{else if eq .Op "+"}} add{{end}}">{{.Op}} {{.Text}}</span>{{end}}</pre>{{end}}
{{with .V.Partial}}<p class="dim">Note: {{.}}.</p>{{end}}
<p>{{if and .Live (not .Usual)}}<a class="go" href="{{.Live}}">Open on the live page</a> {{end}}<span class="mono dim">{{range $i, $r := .V.Routes}}{{if lt $i 6}}{{if $i}}, {{end}}{{$r}}{{end}}{{end}}{{if gt (len .V.Routes) 6}} and {{len (slice .V.Routes 6)}} more{{end}}</span></p>
</article>{{end}}`
