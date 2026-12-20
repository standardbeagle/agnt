package designlib

import (
	"bytes"
	"fmt"
	"html/template"
	"net/url"
	"time"
)

// FreeOption is the sentence every refusal of the library adds: one
// component and its states need no licence.
const FreeOption = `One component and its states are free: design_library {action: "crawl", selector: "...", start: ["/page"]}.`

// CrawlPlan is what a crawl of one component would do: the checks its
// planner schedules (base included) on the pages that hold the component.
type CrawlPlan struct {
	Family              string   `json:"family"`
	Name                string   `json:"name"`
	States              int      `json:"states"`
	Variants            int      `json:"variants"`
	Routes              []string `json:"routes"`
	RoutesWithComponent int      `json:"routes_with_component"`
	// Basis is "last crawl" (stored page readings, BasisAt their time) or
	// "page" (read just now).
	Basis           string    `json:"basis"`
	BasisAt         time.Time `json:"basis_at,omitzero"`
	OtherComponents int       `json:"other_components"`
	// NotPlanned counts the further combinations the plan leaves out, in
	// decimal: it can exceed every integer type.
	NotPlanned string `json:"not_planned"`
}

// CrawlProgress is one crawl run as the crawl page follows it.
type CrawlProgress struct {
	RunID         string
	Running       bool
	Kind          string // app, component, recheck, plan
	Family, Name  string
	Phase         string
	PagesRead     int
	PagesTotal    int
	StatesDone    int
	StatesPlanned int
	Elapsed       time.Duration
	Error         string
	Selector      string
	Path          string
	Plan          *CrawlPlan // a plan run's result
}

// Succeeded is a finished run that published its result.
func (p *CrawlProgress) Succeeded() bool { return p != nil && !p.Running && p.Error == "" }

// CrawlView is the data of the crawl page for one component.
type CrawlView struct {
	Family, Name   string
	Selector, Path string // while the family is not known yet
	Plan           *CrawlPlan
	Progress       *CrawlProgress // the run this page follows
	RenderedAt     time.Time      // zero: never rendered
	RenderedBy     string         // "component crawl" or "full crawl"
	OthersAt       time.Time
	Error          string // an action the page refused
	Free           bool   // the one-component store
	Now            time.Time
}

type crawlPage struct {
	CrawlView
	Phase, Name, CSS      string
	Nonce                 string
	Title                 string
	Rendered, Others      string
	Elapsed               string
	MatrixURL, LibraryURL string
	ActionURL             string
}

// Phase is what the page shows: failed, reading (a plan run), running,
// read (the page must be read before a plan), or before (ready to start).
func (v CrawlView) phase() string {
	p := v.Progress
	switch {
	case v.Error != "" || p != nil && !p.Running && p.Error != "":
		return "failed"
	case p != nil && p.Running && p.Kind == "plan":
		return "reading"
	case p != nil && p.Running:
		return "running"
	case v.Plan == nil:
		return "read"
	}
	return "before"
}

// When formats t for a reader in now's zone, with an unambiguous date.
func When(t, now time.Time) string {
	if t.IsZero() {
		return ""
	}
	t = t.In(now.Location())
	y, m, d := t.Date()
	ny, nm, nd := now.Date()
	switch {
	case y == ny && m == nm && d == nd:
		return t.Format("15:04") + " today"
	case y == ny:
		return t.Format("2 Jan 15:04")
	}
	return t.Format("2 Jan 2006 15:04")
}

// RenderCrawlView renders the crawl page. It runs no script: the Start and
// Stop buttons are same-origin form posts, and a running crawl's page
// refreshes itself with a meta refresh.
func RenderCrawlView(v CrawlView, name, nonce string) ([]byte, error) {
	if v.Now.IsZero() {
		v.Now = time.Now()
	}
	page := crawlPage{CrawlView: v, Phase: v.phase(), Name: name, Nonce: nonce, CSS: baseCSS + crawlCSS,
		Rendered: When(v.RenderedAt, v.Now), Others: When(v.OthersAt, v.Now), ActionURL: ViewPath + "crawl", LibraryURL: ViewPath}
	page.Title = v.Name
	if page.Title == "" && v.Plan != nil {
		page.Title = v.Plan.Name
	}
	if page.Title == "" {
		page.Title = "a component"
	}
	if v.Family != "" {
		page.MatrixURL = ViewPath + "?matrix=" + url.QueryEscape(v.Family) + "#matrix"
	}
	if p := v.Progress; p != nil {
		page.Elapsed = p.Elapsed.Round(time.Second).String()
	}
	var b bytes.Buffer
	if err := crawlTmpl.Execute(&b, page); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

const crawlCSS = `
.crawl{max-width:760px;margin:0 auto;padding:24px 28px 60px}
.crawl h1{font-size:22px;margin:0 0 8px}
.crawl dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:16px 0}
.crawl dt{color:var(--muted)}.crawl dd{margin:0}
.crawl progress{width:100%;height:14px}
.crawl form{display:inline-block;margin:12px 16px 0 0}
.crawl button{font:inherit;font-weight:650;padding:8px 18px;border-radius:7px;border:1px solid var(--accent);background:var(--accent);color:Canvas;cursor:pointer}
.crawl button.secondary{background:transparent;color:var(--accent)}
.crawl .error{border-left:4px solid var(--bad);background:var(--badbg);padding:10px 14px;border-radius:6px}
.crawl :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
`

var crawlTmpl = template.Must(template.New("crawl").Funcs(template.FuncMap{"plural": plural}).Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
{{if or (eq .Phase "running") (eq .Phase "reading")}}<meta http-equiv="refresh" content="2">{{end}}
<title>Crawl {{.Title}} · {{.Name}}</title>
<style nonce="{{.Nonce}}">{{.CSS}}</style></head>
<body>
<div class="top"><div class="top-inner"><div class="brand"><b>agnt</b> design library</div><div class="meta">{{.Name}}</div></div></div>
<main class="crawl" id="crawl">
<p><a href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">← Back</a></p>
<h1>Crawl {{.Title}}</h1>
{{if eq .Phase "failed"}}
<div class="error" role="alert"><p><b>{{if .Error}}{{.Error}}{{else}}{{.Progress.Error}}{{end}}</b></p><p>Nothing was changed.</p></div>
{{template "start" .}}
{{else if eq .Phase "reading"}}
<p role="status">Reading {{with .Progress.Path}}<code>{{.}}</code>{{else}}the page{{end}} to plan the crawl. This page refreshes itself.</p>
{{template "stop" .}}
{{else if eq .Phase "running"}}
{{with .Progress}}<p role="status">{{if .Phase}}{{.Phase}}{{else}}starting{{end}} · {{$.Elapsed}}</p>
<dl><dt>Pages read</dt><dd>{{.PagesRead}}{{if .PagesTotal}} of {{.PagesTotal}}{{end}}</dd>
<dt><label for="states-done">States</label></dt><dd><progress id="states-done" value="{{.StatesDone}}" max="{{if .StatesPlanned}}{{.StatesPlanned}}{{else}}1{{end}}">{{.StatesDone}} of {{.StatesPlanned}}</progress> {{.StatesDone}} of {{.StatesPlanned}}</dd></dl>{{end}}
<p class="dim">This page refreshes itself until the crawl ends.</p>
{{template "stop" .}}
{{else if eq .Phase "read"}}
<p>Read {{if .Path}}<code>{{.Path}}</code>{{else}}the page{{end}} first to see what the crawl would check{{with .Selector}} for <code>{{.}}</code>{{end}}.</p>
{{if or .Family .Path}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="plan"><input type="hidden" name="family" value="{{.Family}}"><input type="hidden" name="selector" value="{{.Selector}}"><input type="hidden" name="path" value="{{.Path}}"><button type="submit">Read the page</button></form>{{end}}
{{else}}
{{with .Plan}}<p><b>{{.States}} {{plural .States "state" "states"}} on {{len .Routes}} {{plural (len .Routes) "page" "pages"}}</b> · {{.Variants}} {{plural .Variants "variant" "variants"}}{{if gt .RoutesWithComponent (len .Routes)}} · {{.RoutesWithComponent}} {{plural .RoutesWithComponent "page shows" "pages show"}} it{{end}}</p>
<dl><dt>Pages</dt><dd>{{range $i,$r:=.Routes}}{{if $i}}, {{end}}<code>{{$r}}</code>{{end}}</dd>
<dt>Last rendered</dt><dd>{{if $.Rendered}}{{$.Rendered}} by a {{$.RenderedBy}}{{else}}not rendered yet{{end}}</dd>
<dt>Plan from</dt><dd>{{if eq .Basis "page"}}the page, read just now{{else}}the last crawl{{end}}</dd></dl>
{{if $.Free}}<p>Free crawls keep one component at a time: this replaces the component kept before.</p>{{else}}<p>Replaces {{.Name}}'s results only.{{if .OtherComponents}} {{.OtherComponents}} other {{plural .OtherComponents "component keeps its" "components keep theirs"}}{{with $.Others}} from {{.}}{{end}}.{{end}}</p>{{end}}
{{if and .NotPlanned (ne .NotPlanned "0")}}<p class="dim">{{.NotPlanned}} further combinations are not planned.</p>{{end}}{{end}}
{{template "start" .}}
{{end}}
<p><a href="{{.LibraryURL}}">Design library</a>{{if .MatrixURL}} · <a href="{{.MatrixURL}}">{{.Title}} matrix</a>{{end}}</p>
</main></body></html>
{{define "start"}}{{if or .Family .Path}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="start"><input type="hidden" name="family" value="{{if .Family}}{{.Family}}{{else if .Plan}}{{.Plan.Family}}{{end}}"><input type="hidden" name="selector" value="{{.Selector}}"><input type="hidden" name="path" value="{{.Path}}"><button type="submit">{{if eq .Phase "failed"}}Try again{{else}}Start{{end}}</button></form>{{end}}{{end}}
{{define "stop"}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="stop"><input type="hidden" name="family" value="{{.Family}}"><button type="submit" class="secondary">Stop</button></form>{{end}}`))

// CrawlURL is the crawl page of a family.
func CrawlURL(family string) string {
	return fmt.Sprintf("?crawl=%s", url.QueryEscape(family))
}
