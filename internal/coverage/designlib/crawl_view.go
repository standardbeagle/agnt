package designlib

import (
	"bytes"
	"html/template"
	"net/url"
	"strings"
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
	Kind          string // app, component, recheck, plan; empty: a run the caller may only stop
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
	Phase, Name           string
	CSS                   template.CSS
	Nonce                 string
	Title                 string
	ErrMsg                string
	Stopped               bool
	NeedsStartPath        bool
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
	page := crawlPage{CrawlView: v, Phase: v.phase(), Name: name, Nonce: nonce, CSS: template.CSS(baseCSS + crawlCSS),
		NeedsStartPath: v.Free && v.Path == "",
		Rendered:       When(v.RenderedAt, v.Now), Others: When(v.OthersAt, v.Now), ActionURL: ViewPath + "crawl", LibraryURL: ViewPath}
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
	if v.Error != "" {
		page.ErrMsg = v.Error
	} else if v.Progress != nil {
		page.ErrMsg = v.Progress.Error
	}
	page.Stopped = strings.Contains(strings.ToLower(page.ErrMsg), "was stopped")
	var b bytes.Buffer
	if err := crawlTmpl.Execute(&b, page); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

const crawlCSS = `
body:has(#crawl){color-scheme:light dark;color:CanvasText;background:Canvas;--ink:CanvasText;--muted:light-dark(#535968,#bcc3d1);--line:light-dark(#dde1ea,#424858);--soft:light-dark(#f6f7fb,#242733);--accent:light-dark(#4338ca,#cbcaff)}
body:has(#crawl) .top{position:static;background:Canvas}
body:has(#crawl) .top-inner{max-width:1240px;margin:0 auto;padding:12px 3%;flex-wrap:wrap;gap:4px 16px}
.crawl{container-type:inline-size;max-width:720px;margin:0 auto;padding:24px 3% 60px;overflow-wrap:anywhere}
.crawl :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.cr-head{display:grid;gap:6px;margin-bottom:16px}
.cr-back{justify-self:start;font-size:13px;color:var(--accent);text-decoration:none;text-underline-offset:3px}
.cr-back:hover{text-decoration:underline}
.crawl h1{font-size:24px;line-height:1.25;margin:0}
.cr-card{border:1px solid var(--line);border-radius:12px;background:Canvas;padding:22px 24px;display:grid;gap:16px}
.cr-card[data-phase="running"],.cr-card[data-phase="reading"]{min-height:224px;align-content:start}
.cr-headline{font-size:20px;font-weight:650;line-height:1.3;margin:0;font-variant-numeric:tabular-nums}
.cr-submeta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;font-size:13px;color:var(--muted);margin:0;font-variant-numeric:tabular-nums}
.cr-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 18px;margin:0;padding:12px 14px;background:var(--soft);border-radius:10px;font-size:13px}
.cr-facts dt{color:var(--muted);font-weight:500}
.cr-facts dd{margin:0;min-width:0;font-variant-numeric:tabular-nums}
.cr-facts code,.crawl code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;overflow-wrap:anywhere}
.cr-scope{margin:0;font-size:14px;line-height:1.5;font-variant-numeric:tabular-nums}
.cr-dim{margin:0;font-size:13px;color:var(--muted)}
.cr-num{font-variant-numeric:tabular-nums}
.cr-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:650;font-size:12px;white-space:nowrap;background:var(--soft);color:var(--muted);border:1px solid var(--line)}
.cr-pill[data-status="High"]{color:light-dark(#a3231b,#ffbeb8);background:light-dark(#feeceb,#552325);border-color:transparent}
.cr-pill[data-status="Review"]{color:light-dark(#854410,#ffda99);background:light-dark(#fff1d4,#513815);border-color:transparent}
.cr-pill[data-status="running"]{color:var(--accent);background:light-dark(#eef2ff,#2c2f4a);border-color:transparent}
.cr-notice{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px;padding:10px 14px;border-radius:10px;background:var(--soft);border:1px solid var(--line);font-size:13px}
.cr-notice p{margin:0;flex:1 1 240px;color:var(--ink)}
.cr-alert{display:grid;gap:8px;padding:14px 16px;border-radius:10px;border-left:4px solid light-dark(#c93b2b,#ef7a6b);background:light-dark(#feeceb,#3c1f22)}
.cr-alert[data-tone="stopped"]{border-left-color:light-dark(#b4690e,#e3a840);background:light-dark(#fff1d4,#3a2b14)}
.cr-alert-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px}
.cr-alert-msg{margin:0;font-weight:650;font-size:14px;color:var(--ink)}
.cr-alert-next{margin:0;font-size:13px;color:var(--ink)}
.cr-run-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 12px;min-height:26px}
.cr-elapsed{font-size:13px;font-weight:600;color:var(--muted);min-width:4ch;text-align:right}
.cr-progress-block{display:grid;gap:8px}
.cr-progress-meta{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px;font-size:14px;min-height:22px}
.cr-progress-meta label{font-weight:600;color:var(--ink)}
.cr-progress-count{font-weight:650;color:var(--ink)}
.crawl progress{width:100%;height:12px;display:block;appearance:none;-webkit-appearance:none;border:1px solid var(--line);border-radius:999px;background:var(--soft);overflow:hidden;accent-color:var(--accent)}
.crawl progress::-webkit-progress-bar{background:var(--soft);border-radius:999px}
.crawl progress::-webkit-progress-value{background:var(--accent);border-radius:999px}
.crawl progress::-moz-progress-bar{background:var(--accent);border-radius:999px}
.cr-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;padding-top:4px}
.cr-actions form{margin:0}
.cr-btn{font:inherit;font-weight:650;font-size:14px;padding:8px 18px;border-radius:7px;border:1px solid var(--accent);background:var(--accent);color:Canvas;cursor:pointer;line-height:1.35}
.cr-btn:hover{filter:brightness(1.06)}
.cr-btn-secondary{background:transparent;color:var(--ink);border-color:var(--line)}
.cr-btn-secondary:hover{background:var(--soft);filter:none}
.cr-quiet{font-size:13px;color:var(--muted);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.cr-quiet:hover{color:var(--accent)}
.cr-foot{margin-top:16px;font-size:13px;color:var(--muted)}
.cr-foot a{color:var(--muted);text-decoration-thickness:1px;text-underline-offset:3px}
.cr-foot a:hover{color:var(--accent)}
@container (width < 480px){
.crawl h1{font-size:20px}
.cr-card{padding:16px;gap:14px}
.cr-headline{font-size:18px}
.cr-facts{grid-template-columns:minmax(0,1fr);gap:2px 0;padding:10px 12px}
.cr-facts dt{margin-top:6px;font-size:12px}
.cr-facts dt:first-child{margin-top:0}
.cr-actions{gap:10px 14px}
}
@media(forced-colors:active){
.crawl progress{border-color:CanvasText}
.crawl progress::-webkit-progress-value{background:Highlight}
.crawl progress::-moz-progress-bar{background:Highlight}
.cr-btn{border-color:ButtonText}
.crawl :focus-visible{outline-color:Highlight}
}
`

var crawlTmpl = template.Must(template.New("crawl").Funcs(template.FuncMap{"plural": plural, "grouped": grouped}).Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
{{if or (eq .Phase "running") (eq .Phase "reading")}}<meta http-equiv="refresh" content="2">{{end}}
<title>Crawl {{.Title}} · {{.Name}}</title>
<style nonce="{{.Nonce}}">{{.CSS}}</style></head>
<body>
<div class="top"><div class="top-inner"><div class="brand"><b>agnt</b> design library</div><div class="meta">{{.Name}}</div></div></div>
<main class="crawl" id="crawl">
<header class="cr-head">
<a class="cr-back" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">← {{if .MatrixURL}}Back to the map{{else}}Design library{{end}}</a>
<h1>Crawl {{.Title}}</h1>
</header>
<section class="cr-card" data-phase="{{.Phase}}">
{{if eq .Phase "failed"}}
<div class="cr-alert" data-tone="{{if .Stopped}}stopped{{else}}failed{{end}}" role="alert">
<div class="cr-alert-head"><span class="cr-pill" data-status="{{if .Stopped}}Review{{else}}High{{end}}">{{if .Stopped}}Stopped{{else}}Failed{{end}}</span><p class="cr-alert-msg">{{.ErrMsg}}</p></div>
<p class="cr-alert-next">Nothing was changed. {{if .Stopped}}Start the crawl again when ready, or return to {{if .MatrixURL}}the map{{else}}the library{{end}}.{{else}}Check the reason above and try again, or return to {{if .MatrixURL}}the map{{else}}the library{{end}}.{{end}}</p>
</div>
<div class="cr-actions">{{template "start" .}}<a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{else if eq .Phase "reading"}}
<div class="cr-run-head" role="status"><span class="cr-pill" data-status="running">Reading page</span>{{if .Elapsed}}<span class="cr-elapsed cr-num">{{.Elapsed}}</span>{{end}}</div>
<p class="cr-headline">Reading {{with .Progress.Path}}<code>{{.}}</code>{{else}}the page{{end}} to plan the crawl</p>
<p class="cr-dim">This page refreshes every 2 seconds and shows the state count before anything is rendered.</p>
<div class="cr-actions">{{template "stop" .}}<a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{else if eq .Phase "running"}}
{{with .Progress}}
<div class="cr-run-head" role="status"><span class="cr-pill" data-status="running">{{if .Phase}}{{.Phase}}{{else}}starting{{end}}</span>{{if .Elapsed}}<span class="cr-elapsed cr-num">{{$.Elapsed}}</span>{{end}}</div>
<div class="cr-progress-block">
<div class="cr-progress-meta"><label for="states-done">States</label><span class="cr-progress-count cr-num">{{.StatesDone}} of {{.StatesPlanned}} states</span></div>
<progress id="states-done" value="{{.StatesDone}}" max="{{if .StatesPlanned}}{{.StatesPlanned}}{{else}}1{{end}}">{{.StatesDone}} of {{.StatesPlanned}}</progress>
</div>
<dl class="cr-facts"><dt>Pages read</dt><dd class="cr-num">{{.PagesRead}}{{if .PagesTotal}} of {{.PagesTotal}}{{end}}</dd></dl>
{{end}}
<p class="cr-dim">This page refreshes every 2 seconds until the crawl ends.</p>
<div class="cr-actions">{{template "stop" .}}<a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{else if eq .Phase "read"}}
{{if .NeedsStartPath}}
<p class="cr-headline">Open a page to crawl {{.Title}}</p>
<p class="cr-scope">Without the design library a crawl reads one page, and no start page is recorded for {{.Title}}. Open a page that shows it in the browser and choose <b>Check its states</b> from Inspect.</p>
<div class="cr-actions"><a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{else}}
<p class="cr-headline">Read {{if .Path}}<code>{{.Path}}</code>{{else}}the page{{end}} first</p>
<p class="cr-scope">Read the page to see how many states the crawl would render{{with .Selector}} for <code>{{.}}</code>{{end}}. Nothing is rendered until you start.</p>
<div class="cr-actions">{{if or .Family .Path}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="plan"><input type="hidden" name="family" value="{{.Family}}"><input type="hidden" name="selector" value="{{.Selector}}"><input type="hidden" name="path" value="{{.Path}}"><button type="submit" class="cr-btn">Read the page</button></form>{{end}}<a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{end}}
{{else}}
{{with .Plan}}
<div>
<p class="cr-headline">{{.States}} {{plural .States "state" "states"}} on {{len .Routes}} {{plural (len .Routes) "page" "pages"}}</p>
<p class="cr-submeta"><span>{{.Variants}} {{plural .Variants "variant" "variants"}}</span>{{if gt .RoutesWithComponent (len .Routes)}}<span>· {{.RoutesWithComponent}} {{plural .RoutesWithComponent "page shows" "pages show"}} it</span>{{end}}</p>
</div>
<dl class="cr-facts"><dt>Pages</dt><dd>{{range $i,$r:=.Routes}}{{if $i}}, {{end}}<code>{{$r}}</code>{{end}}</dd>
<dt>Last rendered</dt><dd>{{if $.Rendered}}{{$.Rendered}} by a {{$.RenderedBy}}{{else}}not rendered yet{{end}}</dd>
<dt>Plan from</dt><dd>{{if eq .Basis "page"}}the page, read just now{{else}}the last crawl{{end}}</dd></dl>
{{if $.Free}}<div class="cr-notice"><span class="cr-pill">Free</span><p>Free crawls keep one component at a time: this replaces the component kept before. agnt Pro keeps every component in one library.</p></div>{{else}}<p class="cr-scope">Replaces {{.Name}}'s results only.{{if .OtherComponents}} {{.OtherComponents}} other {{plural .OtherComponents "component keeps its" "components keep theirs"}}{{with $.Others}} from {{.}}{{end}}.{{end}}</p>{{end}}
{{if and .NotPlanned (ne .NotPlanned "0")}}<p class="cr-dim cr-num">{{grouped .NotPlanned}} further combinations are not planned.</p>{{end}}
{{end}}
<div class="cr-actions">{{template "start" .}}<a class="cr-quiet" href="{{if .MatrixURL}}{{.MatrixURL}}{{else}}{{.LibraryURL}}{{end}}">{{if .MatrixURL}}Back to the map{{else}}Back to the library{{end}}</a></div>
{{end}}
</section>
<nav class="cr-foot" aria-label="Library"><a href="{{.LibraryURL}}">Design library</a></nav>
</main></body></html>
{{define "start"}}{{if and (or .Family .Path) (not .NeedsStartPath)}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="start"><input type="hidden" name="family" value="{{if .Family}}{{.Family}}{{else if .Plan}}{{.Plan.Family}}{{end}}"><input type="hidden" name="selector" value="{{.Selector}}"><input type="hidden" name="path" value="{{.Path}}"><button type="submit" class="cr-btn">{{if eq .Phase "failed"}}Try again{{else}}Crawl {{.Title}}{{end}}</button></form>{{end}}{{end}}
{{define "stop"}}<form method="post" action="{{.ActionURL}}"><input type="hidden" name="do" value="stop"><input type="hidden" name="family" value="{{.Family}}"><input type="hidden" name="selector" value="{{.Selector}}"><input type="hidden" name="path" value="{{.Path}}"><button type="submit" class="cr-btn cr-btn-secondary">Stop</button></form>{{end}}`))

// CrawlURL is the crawl page of a family, carrying path when known.
func CrawlURL(family, path string) string {
	v := url.Values{"crawl": {family}}
	if path != "" {
		v.Set("path", path)
	}
	return "?" + v.Encode()
}
