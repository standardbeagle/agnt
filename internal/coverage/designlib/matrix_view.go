package designlib

// All controls are ordinary links and disclosures. The existing nonce and
// same-origin screenshot policy apply unchanged, including in comparisons.
const matrixHTML = `
{{define "chips"}}<div class="mx-chips">{{range .}}<a href="{{.Href}}" {{if .Raw}}title="{{.Raw}}"{{end}} {{if .Active}}aria-current="true"{{end}}>{{.Label}}</a>{{end}}</div>{{end}}

{{define "finding"}}<p>{{.Message}} {{range .Links}}<a href="{{.Href}}">{{.Label}}</a> {{end}}</p>{{end}}
{{define "preview"}}{{if .ShotURL}}<span class="mx-frame"><span class="mx-shot shot-{{.Number}}"><img src="{{.ShotURL}}" loading="lazy" alt="{{.Label}} preview"></span></span>{{else}}<span class="dim">No preview</span>{{end}}{{end}}
{{define "card"}}
<article class="mx-card" data-kind="{{.Kind}}">
<div><div class="mx-heading"><span class="mx-pill" data-status="{{.Severity}}">{{.Severity}}</span><h3>{{.Title}}</h3>{{if .Status}}<span class="dim">{{.Status}}</span>{{end}}</div>
{{if .Selector}}<code>{{.Selector}}{{if .Declaration}} { {{.Declaration}} }{{end}}</code> <span class="dim" title="{{.Source}}">{{.Location}}</span>{{end}}
<p>{{.Description}} <b>{{.Next}}</b></p>
{{if .Affected.Count}}<p class="dim">{{.Affected}}{{with .Untested}}{{if .Count}} · Not tested on {{.}}{{end}}{{end}}</p>{{end}}
<div class="mx-actions">{{if .Primary.Href}}<a href="{{.Primary.Href}}">View evidence {{.Primary.Label}}</a>{{end}}
<details><summary>How we checked</summary>{{template "finding" .}}<p>{{.Contract}}</p></details></div></div>
{{if .State}}<div><div class="mx-subject">{{.Subject}}</div><div class="mx-pair">
<figure><figcaption>Base</figcaption>{{template "preview" .BaseCell}}</figure>
<figure><figcaption>{{.State}}</figcaption>{{template "preview" .StateCell}}</figure>
</div></div>{{end}}</article>
{{end}}

{{define "matrix"}}
<main id="matrix">
<header><a href="./#component-{{.Family}}">← Variants</a><h1>{{.Name}}</h1>
<nav aria-label="Component states"><a href="#matrix" aria-current="page">Matrix</a><a href="#compare">Compare</a><a href="#records">Evidence</a><a href="#graph">Graph</a></nav></header>
<div class="mx-report">
<p class="mx-summary">{{.Coverage.Breakdown}} · {{len .Findings}} {{plural (len .Findings) "finding" "findings"}}</p>
<p>{{.Coverage.Records}} · Crawl {{if .CrawlComplete}}complete{{else}}partial{{end}}</p>
<p class="dim">{{.Coverage.Gloss}}</p>
{{if and (not .Coverage.Pure) .Coverage.Planned}}<b>{{.Coverage.ReasonsText}}</b>{{end}}
{{if .Message}}<p>{{.Message}}</p>{{end}}
<details><summary>{{if .NotRendered}}Why {{.NotRendered}} didn’t render and how we counted{{else}}How we counted{{end}}</summary>
{{with .Counts}}
{{range $reason,$number:=.NotRendered}}<div>{{$number}} not rendered — {{$reason}}</div>{{end}}
{{range $reason,$number:=.RenderedImpure}}<div>{{$number}} impure — {{$reason}}</div>{{end}}
{{range $reason,$number:=.UnmeasuredImpure}}<div>{{$number}} impure before measurement — {{$reason}}</div>{{end}}
{{if .StateCoverage}}
<h3>Coverage</h3>
<p>{{.Raw}} raw · {{.Infeasible}} infeasible · {{.NotPlanned}} not planned · {{.Captured}} captures{{if .CapturesCut}} · {{.CapturesCut}} captures omitted{{end}}{{if .InvalidWitnesses}} · {{.InvalidWitnesses}} invalid witnesses{{end}}{{if .UnplannedWitnesses}} · {{.UnplannedWitnesses}} unplanned witnesses{{end}}{{if .PlanningCut}} · planning time limit reached{{end}}</p>
<p>{{.Pairs.Covered}} of {{.Pairs.Total}} pairs · {{len .RulesWithoutWitness}} rules without a witness</p>
{{range .RulesWithoutWitness}}<div><code>{{.}}</code></div>{{end}}
{{with .Checks}}<p>{{.UnusedHere}} rules without a captured example · {{.Undetermined}} contrast checks inconclusive · {{.Removals}} declaration tests ({{.RemovalFailed}} failed, {{.RemovalSkipped}} skipped){{if .FindingsCut}} · {{.FindingsCut}} findings omitted{{end}}</p>{{end}}
{{end}}{{end}}
<h3>Across the crawl</h3><p>{{.Model}} · {{pct .LowShare}} low/global dimensions · {{pct .ThinShare}} thin variants</p>
{{range .Gaps}}<p>{{.}}</p>{{end}}
<p>{{.Limits}}</p></details></div>
{{range .Reviews}}<aside class="mx-review"><strong>{{if eq .Status "resolved"}}Resolved since last crawl{{else}}Not rechecked{{end}}</strong> · {{.Title}} <code>{{.Rule}}</code> · {{.Rechecked}} of {{.Previous}} previously failing checks passed
{{if .Evidence}}<details><summary>Inspect rechecked examples</summary><div class="mx-rechecked">
{{range .Evidence}}{{$c:=$.Cell .}}{{$e:=index $.Frames .}}<a href="{{$c.Href}}">{{template "preview" $c}}#{{$c.Number}} · {{$e.Name}}</a>{{end}}
</div></details>{{end}}</aside>{{end}}
{{if .Findings}}<section aria-labelledby="findings"><h2 id="findings">Findings <small>{{len .Findings}}</small></h2>
{{range .Findings}}{{template "card" .}}{{end}}</section>{{end}}
<section id="compare" aria-label="Compare"><h2>Compare</h2>
{{if .Horizontal}}<details {{if not .DefaultGrid}}open{{end}}><summary>Choose two CSS conditions</summary><a href="?matrix={{.Family}}#compare">Reset to variants</a><h3>Columns</h3>{{template "chips" .Horizontal}}<h3>Rows</h3>{{template "chips" .Vertical}}</details>{{end}}
{{if .Grid}}<div class="mx-scroll" role="region" aria-label="Comparison grid" tabindex="0"><table><caption>{{if not .DefaultGrid}}Base example · {{end}}{{.GridTitle}} · Select a cell for evidence</caption><thead><tr><th>Variant</th>{{range .GridHeaders}}<th>{{.}}</th>{{end}}</tr></thead>
<tbody>{{range .Grid}}<tr><th>{{.Label}}</th>{{range .Cells}}<td {{if .Issue}}class="mx-issue"{{end}}>{{if .Href}}<a href="{{.Href}}">{{if .ShotURL}}{{template "preview" .}}{{end}}<span>{{if .Issue}}Finding · {{end}}{{.Status}} · #{{.Number}}</span></a>{{else}}<span class="dim">{{.Status}}</span>{{end}}</td>{{end}}</tr>{{end}}</tbody></table></div>
{{else}}No planned comparisons for this family.{{end}}</section>
<section id="records" aria-labelledby="evidence"><h2 id="evidence">Evidence <small>{{len .Rows}}</small></h2>
<p class="dim">Open a row for matched rules, measurements and changes from base.</p>
{{template "chips" .Filters}}
<div class="mx-scroll" role="region" aria-label="State records" tabindex="0"><table aria-label="Evidence by state"><thead><tr><th><div class="mx-row"><span>State · Node detail</span><span>Preview</span><span>Render</span><span>Text contrast</span><span>Related findings</span></div></th></tr></thead>
<tbody>{{range .Rows}}<tr id="record-{{.Number}}">
<td><details><summary class="mx-row" title="{{join .Assignment}}"><span><span class="dim">#{{.Number}}</span> {{.Label}}<br>{{.Variant}}{{if .Evidence.Label}} · {{.Evidence.Label}}{{end}}<br><span class="dim">{{.Example.Route}}</span></span>
{{template "preview" .Preview}}
<span><span class="mx-pill" data-status="{{.Status}}">{{.Status}}</span>{{if .Reason}}<br>{{.Reason}}{{end}}</span>
<span>{{with .Measurement}}{{if .Ratio}}{{printf "%.2f" .Ratio}}:1{{else}}Undetermined<br><span class="dim">{{.ContrastReason}}</span>{{end}}{{else}}—{{end}}</span>
<span>{{range .Findings}}<span class="mx-related">{{.Title}}</span>{{else}}—{{end}}</span></summary>
<div class="mx-detail">{{if .ShotURL}}<a href="{{.ShotURL}}">Open original screenshot</a> · {{end}}{{if .Clamped}}Padding clamped at document edge ({{join .Clamped}}) · {{end}}<code>{{.Example.Selector}}</code><p>{{.Example.Route}} · {{.Example.BaseFP}} · {{.Origin}}</p>
<h3>Reachability</h3>{{.Reachable}}{{if eq .Reachable "unknown"}} · {{$.Model}}{{end}}
{{range .Assignment}}<div><code>{{.}}</code></div>{{end}}
{{with .CapturedStyle}}<p>Captured style · {{.Color}} on {{.BG}} · {{.Border}} · {{.Font}} · {{.Padding}} · {{.Radius}} · {{.Shadow}} · {{.BGImage}}</p>{{end}}
{{with .Witness}}<p>Witness <code>{{.Selector}}</code></p>{{end}}
<h3>Matched rules</h3>{{range .MatchedRules}}<details><summary><code>{{range .At}}{{.}} {{end}}{{.Selector}}</code> <span class="dim" title="{{.SourceFile}}">{{.Location}}</span> {{.PseudoElement}}</summary>
Selector index {{.Index}}{{if .Source}} · Authored rule <code>{{.Source}}</code>{{end}}</details>{{else}}None recorded{{end}}
<h3>Longhand changes from base</h3>{{range .Diff}}<div><code>{{.}}</code></div>{{else}}No comparable measurement{{end}}
{{with .Measurement}}<p>{{printf "%.1f" .Width}} × {{printf "%.1f" .Height}} CSS px · contrast {{if .Ratio}}{{printf "%.2f" .Ratio}}:1 ({{.Foreground}} on {{.Background}}){{else}}undetermined{{with .ContrastReason}} · {{.}}{{end}}{{end}}</p>
{{range .Missing}}<p>{{.}}</p>{{end}}{{range .Removals}}<div>Removal · {{.Rule}} · {{.Declaration}} · {{.Render}}{{if .Unchanged}} · unchanged{{end}}</div>{{end}}{{end}}
<h3>Findings</h3>{{range .Findings}}{{template "finding" .}}{{if .Declaration}}<code>{{.Rule}} { {{.Declaration}} }</code> {{.Location}}{{end}}<p>{{.Next}}</p><p><b>How we checked</b> {{.Contract}}</p>{{else}}None recorded{{end}}{{range .Diagnostics}}<p>{{.}}</p>{{end}}</div></details>
</td></tr>{{end}}</tbody></table></div></section>
<section id="graph" aria-label="Graph"><h2>Graph</h2>
<p><b>What is this?</b> Each transition changes one condition on the same example in the same environment.</p>
{{if .Examples}}<p class="dim">Transitions across variants · {{join .Totals}}</p>
<details><summary>Change example · {{.Selected}}</summary>{{template "chips" .Examples}}</details>
{{range .Transitions}}<article class="mx-card"><div><h3>{{.Condition}}</h3>{{range .Diff}}<div><code>{{.}}</code></div>{{end}}</div>
<div class="mx-pair"><figure><figcaption><a href="{{.Before.Href}}">{{.Before.Label}} · #{{.Before.Number}}</a></figcaption>{{template "preview" .Before}}</figure>
<figure><figcaption><a href="{{.After.Href}}">{{.After.Label}} · #{{.After.Number}}</a></figcaption>{{template "preview" .After}}</figure></div></article>{{end}}
{{else}}No comparable measured pairs. Check the render reasons above.{{end}}</section>
</main>{{end}}`

const matrixCSS = `
body:has(#matrix){color-scheme:light dark;color:CanvasText;background:Canvas;--ink:CanvasText;--muted:light-dark(#535968,#bcc3d1);--line:light-dark(#dde1ea,#424858);--soft:light-dark(#f6f7fb,#242733);--accent:light-dark(#4338ca,#b4b0ff)}
body:has(#matrix) .top{background:Canvas;flex-wrap:wrap;gap:4px 16px}
#matrix{container-type:inline-size;max-width:1240px;margin:0 auto;padding:20px 3% 60px;overflow-wrap:anywhere;scroll-margin-top:70px}
#matrix h1{margin:6px 0;font-size:24px}
#matrix h1::first-letter,.mx-pair figcaption::first-letter{text-transform:uppercase}
#matrix h2 small{color:var(--muted);font-size:14px}
#matrix h3{font-size:14px;margin:12px 0 4px}
#matrix p{margin:8px 0}
#matrix section{padding-top:16px}
#matrix nav{display:flex;gap:20px;border-bottom:1px solid var(--line)}
#matrix nav a{padding:8px 4px;text-decoration:none}
#matrix nav [aria-current]{border-bottom:3px solid currentColor;font-weight:650}
#matrix :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
#matrix summary{cursor:pointer;color:var(--accent);font-weight:600;min-height:24px}
.mx-report{background:var(--soft);margin:16px 0 12px;padding:12px 18px;border-radius:10px}
#matrix .mx-summary{font-size:18px;font-weight:650;margin:0 0 4px}
.mx-card{display:grid;grid-template-columns:1fr 410px;align-items:center;gap:16px;padding:16px 20px;border-radius:12px;border:1px solid var(--line);margin-top:12px}
.mx-heading,.mx-actions,.mx-chips{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px}
#matrix .mx-heading h3{font-size:17px;margin:0}
.mx-card code{display:inline-block;margin-top:6px;font-size:13px}
.mx-actions{gap:4px 20px;font-size:13px}
.mx-actions a{font-weight:600}
.mx-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.mx-pair figure{margin:0;display:grid;justify-items:center;align-content:start;gap:6px;border-radius:8px;background:var(--soft);padding:8px}
.mx-pair figcaption{font-weight:600;font-size:13px;color:var(--muted)}
.mx-pair img,.mx-scroll img{width:176px;height:86px;display:block;object-fit:contain}
.mx-pair img{max-width:100%}
.mx-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:650;font-size:12px;background:var(--soft);color:var(--muted)}
.mx-pill[data-status="High"],.mx-pill[data-status="not rendered"]{color:light-dark(#a3231b,#ffbeb8);background:light-dark(#feeceb,#552325)}
.mx-pill[data-status="Review"],.mx-pill[data-status="impure"]{color:light-dark(#854410,#ffda99);background:light-dark(#fff1d4,#513815)}
.mx-pill[data-status="pure"]{color:light-dark(#146334,#a1ebc0);background:light-dark(#e3f6eb,#153d2b)}
.mx-chips{gap:6px;margin:8px 0 16px}
.mx-chips a{border:1px solid var(--line);border-radius:16px;padding:5px 12px;text-decoration:none;font-size:13px}
.mx-chips [aria-current],.mx-chips a:hover{background:var(--accent);color:Canvas;border-color:var(--accent)}
.mx-scroll{max-width:100%;overflow:auto;border-radius:10px;border:1px solid var(--line)}
.mx-scroll th,.mx-scroll td{min-width:120px;max-width:240px;vertical-align:middle;padding:10px 14px}
.mx-scroll th{background:var(--soft);font-size:13px}
.mx-scroll td:first-child{min-width:180px}
.mx-scroll td a:has(img){display:inline-block}
#matrix tr{scroll-margin-top:70px}
#matrix tr:target,#matrix tr:hover{background:var(--soft)}
#matrix tr:target{box-shadow:inset 4px 0 var(--accent)}
#matrix caption{text-align:left;font-weight:600;padding:12px}
#matrix .mx-detail{width:100%;padding:16px;background:var(--soft);border-radius:8px;margin:10px 0;columns:2 380px;column-gap:32px}
.mx-detail h3{break-after:avoid}
.mx-detail p,.mx-detail div{break-inside:avoid}
.mx-detail code{white-space:pre-wrap}
.mx-subject{font-weight:600;text-align:center;margin-bottom:6px}
.mx-review{border-left:4px solid var(--accent);padding:10px 16px;background:var(--soft)}
.mx-rechecked{display:grid;grid-template-columns:repeat(auto-fit,minmax(164px,1fr));gap:12px;margin:8px 0;font-size:13px}
.mx-frame{display:grid;place-items:center;min-height:72px;background:light-dark(#f0f1f5,#545762);padding:4px;border-radius:6px;width:100%}
.mx-shot{position:relative;display:block;overflow:hidden;width:100%;max-width:178px;border-radius:3px}
.mx-shot:after{content:"";position:absolute;box-shadow:0 0 0 2000px light-dark(rgb(213 217 226 / 94%),rgb(66 69 80 / 92%));pointer-events:none}
#matrix .mx-shot img{width:100%;height:auto;max-height:none}
.mx-pair figure{grid-template-rows:auto 1fr}
#matrix .mx-row{display:grid;grid-template-columns:1.3fr 194px 1fr 1fr 1fr;gap:16px;align-items:center;min-width:0}
.mx-related{display:block}
.mx-related+.mx-related{margin-top:5px}
#matrix .mx-row>span:not(:first-child){color:var(--ink);font-weight:400}
#matrix summary.mx-row>span:first-child:before{content:"▸ ";color:var(--accent)}
#matrix details[open] summary.mx-row>span:first-child:before{content:"▾ "}
#records td,#records th{max-width:none}
#compare .mx-scroll{margin-top:12px}
#compare tbody th{position:sticky;left:0;z-index:1}
#compare td{min-width:150px}
#compare td a{display:block;text-decoration:none;font-size:13px}
#compare td a:hover{text-decoration:underline}
#compare .mx-issue{background:light-dark(#fff1ed,#48272b);box-shadow:inset 0 -3px #d85f48}
#compare .mx-issue a{color:light-dark(#9c2518,#ffbbae);font-weight:700}
@container (width < 840px){#matrix .mx-row{grid-template-columns:minmax(85px,1fr) 174px;gap:8px}#records thead{display:none}.mx-row>span:last-child{grid-column:1/-1}}
@container (width < 840px){.mx-card{grid-template-columns:1fr}.mx-scroll td,.mx-scroll th{padding:8px}.mx-pair{max-width:440px}}
@container (width < 420px){.mx-card{padding:12px}.mx-pair{gap:6px}.mx-pair figure{padding:4px}#matrix .mx-summary{font-size:16px}}
`
