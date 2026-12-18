package designlib

// All controls are ordinary links and disclosures. The existing nonce and
// same-origin screenshot policy apply unchanged, including in comparisons.
const matrixHTML = `
{{define "chips"}}<div class="mx-chips">{{range .}}<a href="{{.Href}}" {{if .Active}}aria-current="true"{{end}}>{{.Label}}</a>{{end}}</div>{{end}}
{{define "finding"}}<p>{{.Message}} {{range .Links}}<a href="{{.Href}}">{{.Label}}</a> {{end}}</p>{{end}}
{{define "matrix"}}
<main id="matrix">
<header><a href="./#component-{{.Family}}">← Variants</a><h1>{{.Name}}</h1>
<nav><a href="#matrix" aria-current="page">Matrix</a><a href="#compare">Compare</a><a href="#graph">Graph</a></nav></header>
<p class="mx-report"><b>{{.Model}}</b> · {{pct .LowShare}} low/global dimensions · {{pct .ThinShare}} thin variants across the crawl
{{with .Counts}} · {{.Planned}} planned · {{$.Rendered}} rendered ({{.RenderedPure}} pure{{range $reason,$number:=.RenderedImpure}}, {{$number}} impure — {{$reason}}{{end}})
{{range $reason,$number:=.UnmeasuredImpure}} · {{$number}} impure before measurement — {{$reason}}{{end}}
 · not rendered{{range $reason,$number:=.NotRendered}} · {{$number}} {{$reason}}{{else}} 0{{end}}
{{if .StateCoverage}} · {{.NotPlanned}} not planned{{end}}{{end}}</p>
{{if .Message}}<p>{{.Message}}</p>{{end}}
{{with .Counts}}{{if .StateCoverage}}
<details><summary>Coverage · {{.Pairs.Covered}} of {{.Pairs.Total}} pairs · {{len .RulesWithoutWitness}} rules without a witness</summary>
<p>{{.Raw}} raw · {{.Infeasible}} infeasible · {{.Captured}} captures{{if .CapturesCut}} · {{.CapturesCut}} captures omitted{{end}}{{if .InvalidWitnesses}} · {{.InvalidWitnesses}} invalid witnesses{{end}}{{if .UnplannedWitnesses}} · {{.UnplannedWitnesses}} unplanned witnesses{{end}}{{if .PlanningCut}} · planning time limit reached{{end}}</p>
{{range .RulesWithoutWitness}}<div><code>{{.}}</code></div>{{end}}</details>
{{end}}{{end}}
{{with .Counts}}{{if .StateCoverage}}{{with .Checks}}<p>{{.UnusedHere}} unused here · {{.Undetermined}} contrast undetermined · {{.Removals}} removals · {{.RemovalFailed}} failed · {{.RemovalSkipped}} skipped · {{.FindingsCut}} findings omitted</p>{{end}}{{end}}{{end}}
{{if .Findings}}<section><h2>Findings <small>{{len .Findings}}</small></h2>{{range .Findings}}{{template "finding" .}}{{end}}<p class="dim">{{.Limits}}</p></section>{{end}}
<section id="records"><h2>Evidence <small>{{len .Rows}}</small></h2>{{template "chips" .Filters}}
<div class="mx-scroll"><table><thead><tr><th>Node detail</th><th>Preview</th><th>Render</th><th>Findings</th>{{range .Columns}}<th>{{.}}</th>{{end}}</tr></thead>
<tbody>{{range .Rows}}<tr id="record-{{.Number}}">
<td><details><summary>#{{.Number}} · {{.Label}}{{if not .Assignment}} · base{{end}}</summary>
<div class="mx-detail"><p>{{.Example.Route}} · {{.Example.BaseFP}} · {{.Origin}}</p>
<h3>Reachability</h3>{{.Reachable}}{{if eq .Reachable "unknown"}} · {{$.Model}}{{end}}
{{range .Assignment}}<div><code>{{.}}</code></div>{{end}}
{{with .CapturedStyle}}<p>Captured style · {{.Color}} on {{.BG}} · {{.Border}} · {{.Font}} · {{.Padding}} · {{.Radius}} · {{.Shadow}} · {{.BGImage}}</p>{{end}}
{{with .Witness}}<p>Witness <code>{{.Selector}}</code></p>{{end}}
<h3>Matched rules</h3>{{range .MatchedRules}}<div><code>{{range .At}}{{.}} {{end}}{{.Selector}}</code> [{{.Index}}] {{.PseudoElement}}{{if .Source}} <code>{{.Source}}</code>{{end}}</div>{{else}}None recorded{{end}}
<h3>Longhand changes from base</h3>{{range .Diff}}<div><code>{{.}}</code></div>{{else}}No comparable measurement{{end}}
{{with .Measurement}}<p>{{.Width}} × {{.Height}} CSS px · contrast {{if .Ratio}}{{printf "%.2f" .Ratio}}:1 ({{.Foreground}} on {{.Background}}){{else}}undetermined{{end}}</p>
{{range .Missing}}<p>{{.}}</p>{{end}}{{range .Removals}}<div>Removal · {{.Rule}} · {{.Declaration}} · {{.Render}}{{if .Unchanged}} · unchanged{{end}}</div>{{end}}{{end}}
<h3>Findings</h3>{{range .Findings}}{{template "finding" .}}<p><b>Contract</b> {{.Contract}}</p>{{else}}None recorded{{end}}{{range .Diagnostics}}<p>{{.}}</p>{{end}}</div></details></td>
<td>{{if .ShotURL}}<a href="{{.ShotURL}}"><img loading="lazy" src="{{.ShotURL}}" alt="Node {{.Number}}"></a>{{else}}—{{end}}</td>
<td>{{if eq .Origin "captured"}}Captured{{else}}{{.Render}}{{end}}</td><td>{{range .Findings}}<span class="pill">{{.Kind}}</span>{{else}}—{{end}}</td>
{{range .Values}}<td>{{.}}</td>{{end}}</tr>{{end}}</tbody></table></div></section>
<section id="compare"><h2>Compare</h2>
{{if .Grid}}<h3>Columns</h3>{{template "chips" .Horizontal}}<h3>Rows</h3>{{template "chips" .Vertical}}
<div class="mx-scroll"><table><caption>Base example · {{.GridTitle}}</caption><thead><tr><th></th>{{range .GridHeaders}}<th>{{.}}</th>{{end}}</tr></thead>
<tbody>{{range .Grid}}<tr><th>{{.Label}}</th>{{range .Cells}}<td>{{if .ShotURL}}<img src="{{.ShotURL}}" loading="lazy" alt="State preview">{{end}}<div>{{.Status}}</div></td>{{end}}</tr>{{end}}</tbody></table></div>
{{else}}Choose a family with at least two dimensions.{{end}}</section>
<section id="graph"><h2>Graph</h2>
<p>{{if .Collapsed}}Collapsed to one node per dimension value (over 40 records).{{else}}Each link changes one dimension on the same example in the same environment.{{end}}</p>
<ul>{{range .Nodes}}<li><code>{{.Label}}</code> ↔ {{range .Links}}{{if .Href}}<a href="{{.Href}}">{{.Label}}</a>{{else}}<span class="pill">{{.Label}}</span>{{end}} {{else}}<span class="dim">No comparable neighbor</span>{{end}}</li>{{end}}</ul></section>
</main>{{end}}`

const matrixCSS = `
#matrix{container-type:inline-size;max-width:1240px;margin:0 auto;padding:24px 3% 60px;overflow-wrap:anywhere;scroll-margin-top:70px}
#matrix h1{margin:12px 0;font-size:24px}
#matrix h3{font-size:14px;margin:12px 0 4px}
#matrix nav{display:flex;gap:20px;border-bottom:1px solid var(--line)}
#matrix nav a{padding:8px 4px;text-decoration:none}
#matrix nav [aria-current]{border-bottom:3px solid currentColor;font-weight:650}
.mx-report{background:var(--soft);padding:14px 16px;border-radius:8px;line-height:1.8}
.mx-chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 16px}
.mx-chips a{border:1px solid var(--line);border-radius:16px;padding:4px 10px;text-decoration:none;font-size:13px}
.mx-chips [aria-current],.mx-chips a:hover{color:var(--ink);background:var(--soft);border-color:var(--accent)}
.mx-scroll{max-width:100%;overflow:auto;border-radius:10px;border:1px solid var(--line)}
.mx-scroll th,.mx-scroll td{min-width:110px;max-width:240px;vertical-align:middle}
.mx-scroll th{background:var(--soft)}
.mx-scroll td:first-child{min-width:170px}
.mx-scroll img{max-width:120px;max-height:76px;display:block;object-fit:contain}
#matrix summary{cursor:pointer;color:var(--accent)}
#matrix tr{scroll-margin-top:70px}
#matrix tr:target,#matrix tr:hover{background:var(--soft)}
#matrix caption{text-align:left;font-weight:600;padding:12px}
.mx-detail{width:min(420px,70cqi);padding:8px}
#matrix td:has(details[open]){max-width:none}
#graph li{padding:8px 0;border-bottom:1px solid var(--line)}
@container (width < 600px){.mx-scroll td,.mx-scroll th{padding:6px;font-size:12px}.mx-scroll img{max-width:80px}}
body:has(#matrix){color-scheme:light dark;color:CanvasText;background:Canvas;--ink:CanvasText;--muted:light-dark(#535968,#bcc3d1);--line:light-dark(#e5e7eb,#424858);--soft:light-dark(#f8f9fc,#242733);--accent:light-dark(#4338ca,#b4b0ff)}
body:has(#matrix) .top{background:Canvas}
`
