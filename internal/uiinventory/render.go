package uiinventory

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"html/template"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// Mode is where a catalogue will be read, which decides what "Show on the
// page" links to.
type Mode int

const (
	// Served by the proxy: links go through its goto route, which outlines the
	// element once the page opens.
	Served Mode = iota
	// OnDisk: links go straight to the page on the proxy's address.
	OnDisk
)

// File is one rendered catalogue page and the policy it is served with.
type File struct {
	Body []byte
	CSP  string
}

// baseCSS styles the catalogue itself. No external file, font or script.
const baseCSS = `:root{color-scheme:light dark;--bg:#fff;--fg:#1b1f24;--mut:#59636e;--line:#d9dee3;--card:#f6f8fa;--acc:#4338ca;--warn:#9a3412}
@media (prefers-color-scheme:dark){:root{--bg:#14171a;--fg:#e6e9ec;--mut:#9aa4ae;--line:#2d343b;--card:#1c2126;--acc:#a5b4fc;--warn:#fdba74}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 20px 64px}a{color:var(--acc)}a:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
nav.top{display:flex;flex-wrap:wrap;gap:4px 16px;padding:12px 20px;border-bottom:1px solid var(--line);font-size:14px}nav.top strong{margin-right:8px}
h1{font-size:26px;line-height:1.2;margin:0 0 6px;text-wrap:balance}h2{font-size:19px;margin:36px 0 10px}h3{font-size:16px;margin:0}
.mut{color:var(--mut)}.big{display:flex;flex-wrap:wrap;gap:12px 32px;margin:18px 0;padding:0;list-style:none}.big b{display:block;font-size:26px;line-height:1.1;font-variant-numeric:tabular-nums}
.finds{padding-left:20px}.finds li{margin:0 0 14px}.finds p{margin:2px 0}.v{border:1px solid var(--line);border-radius:10px;margin:0 0 18px;overflow:hidden}
.v>header{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;padding:12px 16px}.v>section{padding:0 16px 14px}
.stage{padding:22px 16px;overflow:auto;contain:paint;background:#fff;border-block:1px solid var(--line)}.stage.dark{background:#23272e}
table{border-collapse:collapse;font-size:14px;width:100%}th,td{text-align:left;padding:5px 12px 5px 0;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600}
code{font:13px/1.45 ui-monospace,monospace;overflow-wrap:anywhere}.wide{overflow-x:auto}details{margin-top:10px}summary{cursor:pointer}
.sw{display:inline-block;width:18px;height:18px;border-radius:4px;border:1px solid var(--line);vertical-align:-4px;margin-right:8px}.warn{color:var(--warn)}
`

var pageTmpl = template.Must(template.New("page").Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{{.MetaCSP}}">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>{{.Title}} · {{.Inv.Name}}</title><style>{{.CSS}}</style></head><body>
<nav class="top" aria-label="Catalogue"><strong>{{.Inv.Name}}</strong>{{range .Nav}}<a href="{{.Href}}"{{if .Current}} aria-current="page"{{end}}>{{.Text}}</a>{{end}}</nav>
<main>{{template "body" .}}</main></body></html>
{{define "variant"}}<article class="v" id="{{.ID}}"><header><h3><a href="{{.Href}}">{{.Name}}</a></h3>{{if .Sub}}<span class="mut">{{.Sub}}</span>{{end}}{{if .State}}<span class="warn">{{.State}}</span>{{end}}<span class="mut">used {{.Times}}</span></header>
{{if .Picture}}<div class="stage{{if .Dark}} dark{{end}}" aria-hidden="true">{{.Picture}}</div>{{end}}
<section><p>Pages: {{range $i,$p := .Pages}}{{if $i}}, {{end}}<a href="{{$p.Href}}">{{$p.Text}}</a> ({{$p.N}}){{end}}<br>Components: {{range $i,$c := .Components}}{{if $i}}, {{end}}{{if $c.Href}}<a href="{{$c.Href}}">{{$c.Text}}</a>{{else}}<span class="mut">{{$c.Text}}</span>{{end}} ({{$c.N}}){{end}}</p>
{{range .Near}}<p class="warn">Almost the same as <a href="{{.Href}}">{{.Name}}</a>: {{range $i,$d := .Diffs}}{{if $i}}; {{end}}{{$d.Prop}} <code>{{$d.A}}</code> here, <code>{{$d.B}}</code> there{{end}}</p>{{end}}
<details><summary>Measured values</summary><table>{{range .Props}}<tr><th scope="row">{{.Prop}}</th><td><code>{{.A}}</code></td></tr>{{end}}</table></details>
{{range .Declared}}<details><summary>:{{.State}} (declared in the CSS, not measured)</summary><table>{{range .Props}}<tr><th scope="row">{{.Prop}}</th><td><code>{{.A}}</code></td></tr>{{end}}</table></details>{{end}}
<details><summary>Where it is ({{len .Samples}})</summary>{{template "samples" .Samples}}{{if .Dropped}}<p class="mut">{{.Dropped}} more not listed.</p>{{end}}</details></section></article>{{end}}
{{define "used"}}<article class="v"><header><h3><a href="{{.Href}}">{{.Name}}</a></h3>{{if .Sub}}<span class="mut">{{.Sub}}</span>{{end}}{{if .State}}<span class="warn">{{.State}}</span>{{end}}<span class="mut">used {{.Times}} here</span></header>
{{if .Picture}}<div class="stage{{if .Dark}} dark{{end}}" aria-hidden="true">{{.Picture}}</div>{{end}}
<section><p>{{if .Pages}}Pages: {{range $i,$p := .Pages}}{{if $i}}, {{end}}<a href="{{$p.Href}}">{{$p.Text}}</a>{{end}}{{end}}{{if .Components}}Components: {{range $i,$c := .Components}}{{if $i}}, {{end}}{{if $c.Href}}<a href="{{$c.Href}}">{{$c.Text}}</a>{{else}}<span class="mut">{{$c.Text}}</span>{{end}}{{end}}{{end}}</p>
<details><summary>Where it is ({{len .Samples}})</summary>{{template "samples" .Samples}}</details></section></article>{{end}}
{{define "samples"}}<div class="wide"><table><tr><th>Page</th><th>Element</th><th>Component</th><th>Source</th></tr>{{range .}}<tr><td>{{.Page}}{{if .Href}}<br><a href="{{.Href}}">Show on the page</a>{{end}}</td><td>{{if .Label}}{{.Label}}<br>{{end}}<code>{{.Selector}}</code></td><td>{{if .Component}}{{.Component}}{{else}}<span class="mut">unknown</span>{{end}}</td><td>{{if .Source}}<code>{{.Source}}</code>{{else}}<span class="mut">unknown</span>{{end}}</td></tr>{{end}}</table></div>{{end}}
{{define "findings"}}<ol class="finds">{{range .}}<li><strong>{{.Title}}</strong>{{range .Evidence}}<p class="mut">{{.}}</p>{{end}}<p>{{.Fix}}{{range .Links}} <a href="{{.Href}}">{{.Text}}</a>{{end}}</p></li>{{end}}</ol>{{end}}
{{define "fonts"}}<div class="wide"><table><tr><th>Shown in</th><th>Size</th><th>Weight</th><th>Line height</th><th>Used</th><th>Pages</th><th>Components</th><th></th></tr>{{range .}}<tr id="{{.ID}}"><td>{{.Family}}{{if .Missing}}<br><span class="warn">asked for {{.Missing}}</span>{{end}}</td><td>{{.Size}}</td><td>{{.Weight}}</td><td>{{.LineHeight}}</td><td>{{.Count}}</td><td>{{range $i,$p := .Pages}}{{if $i}}, {{end}}<a href="{{$p.Href}}">{{$p.Text}}</a>{{end}}</td><td>{{range $i,$c := .Components}}{{if $i}}, {{end}}{{if $c.Href}}<a href="{{$c.Href}}">{{$c.Text}}</a>{{else}}<span class="mut">{{$c.Text}}</span>{{end}}{{end}}</td><td>{{if .Show}}<a href="{{.Show}}">Show on the page</a>{{end}}</td></tr>{{end}}</table></div>{{end}}`))

var bodies = map[string]string{
	"index": `<h1>UI inventory: {{.Inv.Name}}</h1><p class="mut">Measured {{.Inv.Start.Format "2006-01-02 15:04"}} from {{.Inv.Captures}} measurement(s) of the running app.</p>
<ul class="big">{{range .Counts}}<li><b>{{.Before}}</b>{{.Label}}</li>{{end}}</ul>
<h2>Findings</h2>{{if .Findings}}{{template "findings" .Findings}}{{else}}<p>None.</p>{{end}}
<h2>Not seen or left out</h2><ul>{{range .Inv.Limits}}<li>{{.}}</li>{{end}}<li>Pages and window widths nobody opened, and anything inside a closed shadow root.</li>{{if .Omitted}}<li>{{.Omitted}} page or component file(s) of this catalogue list no styles: together they reached {{.MaxMB}} MB.</li>{{end}}</ul>
<h2>How it was measured</h2><p>Styles are the browser's computed values. Two elements share a style when every measured property is equal. "Almost the same" means at most 3 properties differ: colours by at most {{.T.Color}} in CIE Lab distance, lengths by {{.T.Length}} px, font sizes by {{.T.Font}} px, weights by {{.T.Weight}}. Counts are the most seen at once on a page.</p>
<p>The font shown is found by measuring Latin text. A system that answers one font name with another's file reads as the name asked for. Pictures are redrawn from the measured values with masked text, and use a page's web fonts only if they are installed here.</p>`,
	"kind":   `<h1>{{.Title}}</h1><p class="mut">{{.Lead}}</p>{{range .Variants}}{{template "variant" .}}{{else}}<p>None were on the pages measured.</p>{{end}}`,
	"fonts":  `<h1>Fonts</h1><p class="mut">Every type style as the browser drew it.</p>{{template "fonts" .Fonts}}`,
	"tokens": `<h1>Colours, radii, shadows and spacing</h1>{{range .Roles}}<h2>{{.Text}} ({{len .Tokens}})</h2><div class="wide"><table><tr><th>Value</th><th>Used</th><th>Pages</th><th>Components</th><th></th></tr>{{range .Tokens}}<tr id="{{.ID}}"><td>{{if .Swatch}}<span class="sw {{.Swatch}}"></span>{{end}}<code>{{.Value}}</code></td><td>{{.Count}}</td><td>{{range $i,$p := .Pages}}{{if $i}}, {{end}}<a href="{{$p.Href}}">{{$p.Text}}</a>{{end}}</td><td>{{range $i,$c := .Components}}{{if $i}}, {{end}}{{if $c.Href}}<a href="{{$c.Href}}">{{$c.Text}}</a>{{else}}<span class="mut">{{$c.Text}}</span>{{end}}{{end}}</td><td>{{if .Show}}<a href="{{.Show}}">Show on the page</a>{{end}}</td></tr>{{end}}</table></div>{{end}}`,
	"list":   `<h1>{{.Title}}</h1><p class="mut">{{.Lead}}</p><div class="wide"><table><tr>{{range .Head}}<th>{{.}}</th>{{end}}</tr>{{range .Rows}}<tr><td><a href="{{.Href}}">{{.Text}}</a></td>{{range .Cells}}<td>{{.}}</td>{{end}}</tr>{{end}}</table></div>`,
	"one": `<h1>{{.Title}}</h1><p class="mut">{{.Lead}}</p>{{if .Links}}<p>{{range .Links}}<a href="{{.Href}}">{{.Text}}</a> {{end}}</p>{{end}}
{{if .Fonts}}<h2>Fonts</h2>{{template "fonts" .Fonts}}{{end}}<h2>Styles</h2>{{if .Omitted}}<p class="warn">Not repeated here: this catalogue's page and component files reached {{.MaxMB}} MB. Every style is in the lists above.</p>{{else}}{{range .Variants}}{{template "used" .}}{{else}}<p>No buttons, links, fields, headings, surfaces or icons were measured here.</p>{{end}}{{end}}`,
}

var bodyTmpls = func() map[string]*template.Template {
	m := map[string]*template.Template{}
	for name, body := range bodies {
		t := template.Must(pageTmpl.Clone())
		template.Must(t.New("body").Parse(body))
		m[name] = t
	}
	return m
}()

type link struct {
	Href, Text string
	N          int
	Current    bool
}

type variantView struct {
	ID, Href, Name, Sub, State, Times string
	Picture                           template.HTML
	Dark                              bool
	Pages, Components                 []link
	Near                              []nearView
	Props                             []Diff
	Declared                          []declaredView
	Samples                           []sampleView
	Dropped                           int
}

type nearView struct {
	Href, Name string
	Diffs      []Diff
}

type declaredView struct {
	State string
	Props []Diff
}

type sampleView struct {
	Sample
	Href string
}

type fontView struct {
	ID, Family, Missing, Size, Weight, LineHeight, Show string
	Count                                               int
	Pages, Components                                   []link
}

type tokenView struct {
	ID, Value, Swatch, Show string
	Count                   int
	Pages, Components       []link
}

type roleView struct {
	Text   string
	Tokens []tokenView
}

type findingView struct {
	Finding
	Links []link
}

type rowView struct {
	Href, Text string
	Cells      []string
}

type thresholds struct{ Color, Length, Font, Weight float64 }

type pageData struct {
	Inv         *Inventory
	Title, Lead string
	MetaCSP     string
	CSS         template.CSS
	Nav, Links  []link
	Counts      []Count
	Findings    []findingView
	Variants    []variantView
	Fonts       []fontView
	Roles       []roleView
	Head        []string
	Rows        []rowView
	Omitted     int // files without their styles, over maxOutput
	MaxMB       int
	T           thresholds
}

type renderer struct {
	inv   *Inventory
	mode  Mode
	near  map[string][]Near
	comps map[string]string // component name → file
	out   map[string]File
	css   strings.Builder // extra rules of the page being built
	limit int             // for size
	size  int             // bytes of the page and component files so far
	omit  int             // how many of them hold no styles
	n     int             // class counter of the page being built
}

// Render builds the catalogue: file name → page. Names are fixed or derived
// from hashes, never from measured text.
func Render(inv *Inventory, mode Mode) (map[string]File, error) { return render(inv, mode, maxOutput) }

func render(inv *Inventory, mode Mode, limit int) (map[string]File, error) {
	r := &renderer{inv: inv, mode: mode, limit: limit, near: map[string][]Near{}, comps: map[string]string{}, out: map[string]File{}}
	for _, n := range inv.Near {
		r.near[n.A] = append(r.near[n.A], n)
		flip := Near{A: n.B, B: n.A}
		for _, d := range n.Diffs {
			flip.Diffs = append(flip.Diffs, Diff{Prop: d.Prop, A: d.B, B: d.A})
		}
		r.near[n.B] = append(r.near[n.B], flip)
	}
	comps := inv.Components()
	for _, c := range comps {
		r.comps[c.Name] = hashID("component", c.Name) + ".html"
	}

	var fv []findingView
	for _, f := range inv.Findings {
		v := findingView{Finding: f}
		for i, id := range f.Variants {
			if x := inv.Variant(id); x != nil && i < 12 {
				v.Links = append(v.Links, link{Href: kindFile(x.Kind) + "#" + x.ID, Text: x.Name})
			}
		}
		fv = append(fv, v)
	}
	steps := []func() error{
		func() error { return r.page("fonts.html", "fonts", pageData{Title: "Fonts", Fonts: r.fonts(nil)}) },
		func() error {
			var roles []roleView
			for _, role := range TokenRoles {
				if tv := r.tokens(role); len(tv) > 0 {
					roles = append(roles, roleView{Text: title(role), Tokens: tv})
				}
			}
			return r.page("tokens.html", "tokens", pageData{Title: "Colours and sizes", Roles: roles})
		},
	}
	for _, k := range Kinds {
		steps = append(steps, func() error {
			var vv []variantView
			for i := range inv.Variants {
				if inv.Variants[i].Kind == k {
					vv = append(vv, r.variant(&inv.Variants[i]))
				}
			}
			return r.page(kindFile(k), "kind", pageData{Title: title(k) + "s", Variants: vv,
				Lead: plural(len(inv.Resting(k)), "style") + " at rest, most used first."})
		})
	}
	var cr, pr []rowView
	for _, c := range comps {
		cr = append(cr, rowView{Href: r.comps[c.Name], Text: c.Name, Cells: []string{sourceOr(c.Source), fmt.Sprint(len(c.Variants)), strings.Join(c.Pages, ", ")}})
		steps = append(steps, func() error { return r.component(c) })
	}
	for i := range inv.Pages {
		p := &inv.Pages[i]
		var w []string
		for _, x := range p.Widths {
			w = append(w, fmt.Sprint(x))
		}
		pr = append(pr, rowView{Href: p.ID + ".html", Text: p.Template, Cells: []string{strings.Join(w, ", "), fmt.Sprint(p.Elements),
			fmt.Sprintf("%.0f ms in up to %s, longest %.1f ms", p.CostMs, plural(p.Slices, "piece"), p.SliceMs)}})
		steps = append(steps, func() error { return r.appPage(p) })
	}
	steps = append(steps, func() error {
		return r.page("components.html", "list", pageData{Title: "Components", Lead: plural(len(comps), "named component") + ". Elements whose framework gives no readable name are listed as unknown on their style.",
			Head: []string{"Component", "Source", "Styles", "Pages"}, Rows: cr})
	}, func() error {
		return r.page("pages.html", "list", pageData{Title: "Pages", Lead: "Addresses with changing parts are one page.",
			Head: []string{"Page", "Window widths", "Elements", "Cost of measuring"}, Rows: pr})
	}, func() error { // last: it says what the others left out
		return r.page("index.html", "index", pageData{Title: "Overview", Counts: inv.Counts(), Findings: fv, Omitted: r.omit, MaxMB: maxOutput >> 20,
			T: thresholds{NearColor, NearLength, NearFontSize, NearWeight}})
	})
	for _, s := range steps {
		if err := s(); err != nil {
			return nil, err
		}
	}
	return r.out, nil
}

func kindFile(kind string) string { return kind + "s.html" }

func sourceOr(s string) string {
	if s == "" {
		return "unknown"
	}
	return s
}

// component and appPage show a style as it is used there and link to its full
// record in its kind's list, which alone holds the values and every place.
func (r *renderer) component(c *Component) error {
	var links []link
	for _, p := range c.Pages {
		links = append(links, link{Href: hashID("page", p) + ".html", Text: p})
	}
	return r.one(r.comps[c.Name], pageData{Title: c.Name, Lead: "Source: " + sourceOr(c.Source) + ". On these pages:", Links: links},
		func(v *Variant) *variantView {
			i := slices.IndexFunc(v.Components, func(o Owner) bool { return o.Name == c.Name })
			if i < 0 {
				return nil
			}
			x := r.used(v, v.Components[i].N, func(s Sample) bool { return s.Component == c.Name })
			for _, p := range v.Components[i].Pages {
				x.Pages = append(x.Pages, link{Href: hashID("page", p) + ".html", Text: p})
			}
			return x
		},
		func(f *Font) bool {
			return slices.ContainsFunc(f.Components, func(o Owner) bool { return o.Name == c.Name })
		})
}

func (r *renderer) appPage(p *Page) error {
	here := func(u Use) bool { return u.Page == p.Template }
	var links []link
	if href := r.pageURL(p.Path); href != "" {
		links = []link{{Href: href, Text: "Open this page in the app"}}
	}
	return r.one(p.ID+".html", pageData{Title: p.Template, Lead: plural(p.Elements, "element") + " measured.", Links: links},
		func(v *Variant) *variantView {
			i := slices.IndexFunc(v.Pages, here)
			if i < 0 {
				return nil
			}
			x := r.used(v, v.Pages[i].N, func(s Sample) bool { return s.Page == p.Template })
			var on []Owner
			for _, o := range v.Components {
				if slices.Contains(o.Pages, p.Template) {
					on = append(on, o)
				}
			}
			x.Components = r.owners(on)
			return x
		},
		func(f *Font) bool { return slices.ContainsFunc(f.Pages, here) })
}

// one renders a page or component file, within maxOutput for all of them.
func (r *renderer) one(file string, d pageData, view func(*Variant) *variantView, font func(*Font) bool) error {
	d.MaxMB = maxOutput >> 20
	if r.size >= r.limit {
		r.omit++
		d.Omitted = 1
	} else {
		for i := range r.inv.Variants {
			if x := view(&r.inv.Variants[i]); x != nil {
				d.Variants = append(d.Variants, *x)
			}
		}
		d.Fonts = r.fonts(font)
	}
	err := r.page(file, "one", d)
	r.size += len(r.out[file].Body)
	return err
}

// used is a style as one page or component uses it.
func (r *renderer) used(v *Variant, n int, own func(Sample) bool) *variantView {
	x := &variantView{Href: kindFile(v.Kind) + "#" + v.ID, Name: v.Name, Sub: v.Sub, State: v.State, Times: times(n)}
	r.draw(x, v)
	for _, s := range v.Samples {
		if own(s) {
			x.Samples = append(x.Samples, sampleView{Sample: s, Href: r.show(s)})
		}
	}
	return x
}

// draw adds the style's picture.
func (r *renderer) draw(x *variantView, v *Variant) {
	if v.Picture == nil {
		return
	}
	var b strings.Builder
	r.picture(&b, v.Picture, 0)
	x.Picture = template.HTML(b.String()) // span tags, generated classes and escaped text only
	x.Dark = wantsDark(v.Picture)
}

func (r *renderer) pages(uses []Use) []link {
	var out []link
	for _, u := range uses {
		out = append(out, link{Href: hashID("page", u.Page) + ".html", Text: u.Page, N: u.N})
	}
	return out
}

func (r *renderer) owners(os []Owner) []link {
	var out []link
	for _, o := range os {
		l := link{Text: o.Name, Href: r.comps[o.Name], N: o.N}
		switch o.Name {
		case "":
			l.Text = "unknown"
		case OtherComponents:
			l.Text = "others"
		}
		out = append(out, l)
	}
	return out
}

// pageURL is the app address of a stored path, "" when there is none.
func (r *renderer) pageURL(path string) string {
	if path == "" || !proxy.LocalPath(path) {
		return ""
	}
	if r.mode == Served {
		return path
	}
	u, err := url.Parse(r.inv.Origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host + path
}

func (r *renderer) show(s Sample) string {
	if s.Path == "" {
		return ""
	}
	if r.mode == Served {
		return "goto?e=" + url.QueryEscape(s.ID)
	}
	return r.pageURL(s.Path)
}

func props(m map[string]string) []Diff {
	var out []Diff
	for _, p := range slices.Sorted(maps.Keys(m)) {
		out = append(out, Diff{Prop: p, A: m[p]})
	}
	return out
}

func (r *renderer) variant(v *Variant) variantView {
	x := variantView{ID: v.ID, Href: kindFile(v.Kind) + "#" + v.ID, Name: v.Name, Sub: v.Sub, State: v.State, Times: times(v.Count),
		Pages: r.pages(v.Pages), Components: r.owners(v.Components), Props: props(v.Style), Dropped: v.SamplesDropped}
	r.draw(&x, v)
	for _, n := range r.near[v.ID] {
		if o := r.inv.Variant(n.B); o != nil {
			x.Near = append(x.Near, nearView{Href: kindFile(o.Kind) + "#" + o.ID, Name: o.Name, Diffs: n.Diffs})
		}
	}
	for _, st := range slices.Sorted(maps.Keys(v.Declared)) {
		x.Declared = append(x.Declared, declaredView{State: st, Props: props(v.Declared[st])})
	}
	for _, s := range v.Samples {
		x.Samples = append(x.Samples, sampleView{Sample: s, Href: r.show(s)})
	}
	return x
}

func (r *renderer) fonts(keep func(*Font) bool) []fontView {
	var out []fontView
	for i := range r.inv.Fonts {
		f := &r.inv.Fonts[i]
		if keep != nil && !keep(f) {
			continue
		}
		v := fontView{ID: f.ID, Family: familyText(f.Family), Missing: f.Fallback(), Size: f.Size, Weight: f.Weight, LineHeight: f.LineHeight,
			Count: f.Count, Pages: r.pages(f.Pages), Components: r.owners(f.Components)}
		if len(f.Samples) > 0 {
			v.Show = r.show(f.Samples[0])
		}
		out = append(out, v)
	}
	return out
}

func (r *renderer) tokens(role string) []tokenView {
	var out []tokenView
	for _, t := range r.inv.TokensOf(role) {
		v := tokenView{ID: t.ID, Value: t.Value, Count: t.Count, Pages: r.pages(t.Pages), Components: r.owners(t.Components), Show: r.show(t.Sample)}
		if slices.Contains(ColorRoles, role) {
			v.Swatch = r.class(map[string]string{"background-color": t.Value})
		}
		out = append(out, v)
	}
	return out
}

// class adds one rule to the page's stylesheet and returns its class. Values
// are checked again here: an inventory.json can have been edited on disk.
func (r *renderer) class(style map[string]string) string {
	r.n++
	name := fmt.Sprintf("p%d", r.n)
	fmt.Fprintf(&r.css, ".%s{", name)
	for _, p := range slices.Sorted(maps.Keys(style)) {
		v := cleanValue(style[p])
		if !styleProps[p] || v == "" || v == "image" {
			continue
		}
		if p == "font-family" {
			v = familyCSS(v)
		}
		fmt.Fprintf(&r.css, "%s:%s;", p, v)
	}
	r.css.WriteString("}\n")
	return name
}

var genericFamily = regexp.MustCompile(`^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|math|emoji|fangsong)$`)
var familyName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]*$`)

func familyCSS(v string) string {
	if genericFamily.MatchString(v) {
		return v
	}
	if familyName.MatchString(v) && v != "browser default" && v != "unknown" {
		return `"` + v + `",sans-serif`
	}
	return "initial"
}

// picture redraws a node tree from spans.
func (r *renderer) picture(b *strings.Builder, n *Node, depth int) {
	if n == nil || depth > 8 {
		return
	}
	switch n.Type {
	case "text":
		b.WriteString(template.HTMLEscapeString(n.Text))
	case "icon":
		st := map[string]string{"display": "inline-block", "border-radius": "3px", "width": n.Style["width"], "height": n.Style["height"]}
		st["background-color"] = n.Style["stroke"]
		if st["background-color"] == "" {
			st["background-color"] = n.Style["fill"]
		}
		if st["background-color"] == "" {
			st["background-color"] = "rgb(148, 163, 184)"
		}
		fmt.Fprintf(b, `<span class="%s"></span>`, r.class(st))
	case "box":
		st := maps.Clone(n.Style)
		if st == nil {
			st = map[string]string{}
		}
		if depth == 0 && st["display"] == "inline" {
			st["display"] = "inline-block"
		}
		fmt.Fprintf(b, `<span class="%s">`, r.class(st))
		for _, k := range n.Kids {
			r.picture(b, k, depth+1)
		}
		b.WriteString("</span>")
	}
}

// wantsDark reports whether a picture is light drawing on no background of its
// own, which a white stage would hide.
func wantsDark(n *Node) bool {
	if n.Type != "box" && n.Type != "icon" {
		return false
	}
	if bg := n.Style["background-color"]; bg != "" {
		if _, a, ok := parseRGB(bg); !ok || a > 0.5 {
			return false
		}
	}
	if n.Style["background-image"] != "" {
		return false
	}
	c := n.Style["color"]
	if n.Type == "icon" {
		if c = n.Style["stroke"]; c == "" {
			c = n.Style["fill"]
		}
	}
	lab, _, ok := parseRGB(c)
	return ok && lab[0] > 72
}

// page renders one file. The stylesheet is authorised by its hash, so nothing
// else on the page can style it, and nothing at all can run or load.
func (r *renderer) page(file, body string, d pageData) error {
	d.Inv = r.inv
	nav := []link{{Href: "index.html", Text: "Overview"}, {Href: "fonts.html", Text: "Fonts"}}
	for _, k := range Kinds {
		nav = append(nav, link{Href: kindFile(k), Text: title(k) + "s"})
	}
	nav = append(nav, link{Href: "tokens.html", Text: "Colours and sizes"}, link{Href: "components.html", Text: "Components"}, link{Href: "pages.html", Text: "Pages"})
	for i := range nav {
		nav[i].Current = nav[i].Href == file
	}
	d.Nav = nav
	css := baseCSS + r.css.String()
	r.css.Reset()
	r.n = 0
	sum := sha256.Sum256([]byte(css))
	d.CSS = template.CSS(css)
	d.MetaCSP = "default-src 'none'; style-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'; base-uri 'none'; form-action 'none'"
	var b bytes.Buffer
	if err := bodyTmpls[body].Execute(&b, d); err != nil {
		return fmt.Errorf("render %s: %w", file, err)
	}
	r.out[file] = File{Body: b.Bytes(), CSP: d.MetaCSP + "; frame-ancestors 'none'"}
	return nil
}
