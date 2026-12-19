package designlib

// All controls are ordinary links and disclosures. The existing nonce and
// same-origin screenshot policy apply unchanged, including in comparisons.
const matrixHTML = `
{{define "chips"}}<div class="mx-chips">{{range .}}<a href="{{.Href}}" {{if .Raw}}title="{{.Raw}}"{{end}} {{if .Active}}aria-current="true"{{end}}>{{.Label}}</a>{{end}}</div>{{end}}

{{define "finding"}}<p>{{.Message}} {{range .Links}}<a href="{{.Href}}">{{.Label}}</a> {{end}}</p>{{end}}
{{define "card"}}
<article class="mx-card" data-kind="{{.Kind}}">
<div><div class="mx-heading"><span class="mx-pill" data-status="{{.Severity}}">{{.Severity}}</span><h3>{{.Title}}</h3></div>
{{if .Selector}}<code>{{.Selector}}</code>{{end}}
<p>{{.Description}}</p>
<div class="mx-actions">{{if .Primary.Href}}<a href="{{.Primary.Href}}">View evidence {{.Primary.Label}}</a>{{end}}
<details><summary>How we checked</summary>{{template "finding" .}}<p>{{.Contract}}</p></details></div></div>
{{if .State}}<div class="mx-pair">
<figure><figcaption>Base</figcaption>{{if .Before}}<img src="{{.Before}}" alt="Base appearance">{{else}}No preview{{end}}</figure>
<figure><figcaption>{{.State}}</figcaption>{{if .After}}<img src="{{.After}}" alt="Appearance for {{.State}}">{{else}}No preview{{end}}</figure>
</div>{{end}}</article>
{{end}}

{{define "matrix"}}
<main id="matrix">
<header><a href="./#component-{{.Family}}">← Variants</a><h1>{{.Name}}</h1>
<nav aria-label="Component states"><a href="#matrix" aria-current="page">Matrix</a><a href="#compare">Compare</a><a href="#graph">Graph</a></nav></header>
<div class="mx-report">
<p class="mx-summary">{{.Rendered}} {{plural .Rendered "state" "states"}} rendered from your CSS · {{len .Findings}} {{plural (len .Findings) "finding" "findings"}} · {{.NotRendered}} not rendered</p>
{{if .Message}}<p>{{.Message}}</p>{{end}}
<details><summary>{{if .NotRendered}}Why {{.NotRendered}} didn’t render and how we counted{{else}}How we counted{{end}}</summary>
{{with .Counts}}
{{range $reason,$number:=.NotRendered}}<div>{{$number}} not rendered — {{$reason}}</div>{{end}}
{{range $reason,$number:=.UnmeasuredImpure}}<div>{{$number}} impure before measurement — {{$reason}}</div>{{end}}
<p>{{.Planned}} planned · {{$.Rendered}} rendered ({{.RenderedPure}} pure{{range $reason,$number:=.RenderedImpure}}, {{$number}} impure — {{$reason}}{{end}})</p>
{{if .StateCoverage}}
<h3>Coverage</h3>
<p>{{.Raw}} raw · {{.Infeasible}} infeasible · {{.NotPlanned}} not planned · {{.Captured}} captures{{if .CapturesCut}} · {{.CapturesCut}} captures omitted{{end}}{{if .InvalidWitnesses}} · {{.InvalidWitnesses}} invalid witnesses{{end}}{{if .UnplannedWitnesses}} · {{.UnplannedWitnesses}} unplanned witnesses{{end}}{{if .PlanningCut}} · planning time limit reached{{end}}</p>
<p>{{.Pairs.Covered}} of {{.Pairs.Total}} pairs · {{len .RulesWithoutWitness}} rules without a witness</p>
{{range .RulesWithoutWitness}}<div><code>{{.}}</code></div>{{end}}
{{with .Checks}}<p>{{.UnusedHere}} unused here · {{.Undetermined}} contrast undetermined · {{.Removals}} removals · {{.RemovalFailed}} failed · {{.RemovalSkipped}} skipped · {{.FindingsCut}} findings omitted</p>{{end}}
{{end}}{{end}}
<h3>Across the crawl</h3><p>{{.Model}} · {{pct .LowShare}} low/global dimensions · {{pct .ThinShare}} thin variants</p>
{{range .Gaps}}<p>{{.}}</p>{{end}}
<p>{{.Limits}}</p></details></div>
<p class="dim"><b>What is this?</b> The state graph links previews of the same component when one CSS condition changes, such as hover or keyboard focus.</p>
{{if .Findings}}<section aria-labelledby="findings"><h2 id="findings">Findings <small>{{len .Findings}}</small></h2>
{{range .Findings}}{{template "card" .}}{{end}}</section>{{end}}
<section id="records" aria-labelledby="evidence"><h2 id="evidence">Evidence <small>{{len .Rows}}</small></h2>
<p class="dim">Open a state to inspect its rules and style changes. Pure renders passed the isolation checks. Impure renders may include other changes.</p>
{{template "chips" .Filters}}
<div class="mx-scroll" role="region" aria-label="State records" tabindex="0"><table aria-label="Evidence by state"><thead><tr><th>State · Node detail</th><th>Preview</th><th>Render</th><th>Text contrast</th><th>Related findings</th></tr></thead>
<tbody>{{range .Rows}}<tr id="record-{{.Number}}">
<td><details><summary title="{{join .Assignment}}"><span class="dim">#{{.Number}}</span> {{.Label}}</summary>
<div class="mx-detail"><code>{{.Example.Selector}}</code><p>{{.Example.Route}} · {{.Example.BaseFP}} · {{.Origin}}</p>
<h3>Reachability</h3>{{.Reachable}}{{if eq .Reachable "unknown"}} · {{$.Model}}{{end}}
{{range .Assignment}}<div><code>{{.}}</code></div>{{end}}
{{with .CapturedStyle}}<p>Captured style · {{.Color}} on {{.BG}} · {{.Border}} · {{.Font}} · {{.Padding}} · {{.Radius}} · {{.Shadow}} · {{.BGImage}}</p>{{end}}
{{with .Witness}}<p>Witness <code>{{.Selector}}</code></p>{{end}}
<h3>Matched rules</h3>{{range .MatchedRules}}<div><code>{{range .At}}{{.}} {{end}}{{.Selector}}</code> [{{.Index}}] {{.PseudoElement}}{{if .Source}} <code>{{.Source}}</code>{{end}}</div>{{else}}None recorded{{end}}
<h3>Longhand changes from base</h3>{{range .Diff}}<div><code>{{.}}</code></div>{{else}}No comparable measurement{{end}}
{{with .Measurement}}<p>{{.Width}} × {{.Height}} CSS px · contrast {{if .Ratio}}{{printf "%.2f" .Ratio}}:1 ({{.Foreground}} on {{.Background}}){{else}}undetermined{{with .ContrastReason}} · {{.}}{{end}}{{end}}</p>
{{range .Missing}}<p>{{.}}</p>{{end}}{{range .Removals}}<div>Removal · {{.Rule}} · {{.Declaration}} · {{.Render}}{{if .Unchanged}} · unchanged{{end}}</div>{{end}}{{end}}
<h3>Findings</h3>{{range .Findings}}{{template "finding" .}}<p><b>Contract</b> {{.Contract}}</p>{{else}}None recorded{{end}}{{range .Diagnostics}}<p>{{.}}</p>{{end}}</div></details>
<div class="dim">{{.Example.Route}}</div></td>
<td>{{if .ShotURL}}<a href="{{.ShotURL}}"><img loading="lazy" src="{{.ShotURL}}" alt="Enlarge {{.Label}} preview, record {{.Number}}"></a>{{else}}No preview{{end}}</td>
<td><span class="mx-pill" data-status="{{.Status}}">{{.Status}}</span>{{if .Reason}}<div>{{.Reason}}</div>{{end}}</td>
<td>{{with .Measurement}}{{if .Ratio}}{{printf "%.2f" .Ratio}}:1{{else}}Undetermined<div class="dim">{{.ContrastReason}}</div>{{end}}{{else}}—{{end}}</td>
<td>{{range .Findings}}<div>{{.Title}}</div>{{else}}—{{end}}</td>
</tr>{{end}}</tbody></table></div></section>
<section id="compare" aria-label="Compare"><h2>Compare</h2>
{{if .Grid}}<h3>Columns</h3>{{template "chips" .Horizontal}}<h3>Rows</h3>{{template "chips" .Vertical}}
<div class="mx-scroll" role="region" aria-label="Comparison grid" tabindex="0"><table><caption>Base example · {{.GridTitle}}</caption><thead><tr><th></th>{{range .GridHeaders}}<th>{{.}}</th>{{end}}</tr></thead>
<tbody>{{range .Grid}}<tr><th>{{.Label}}</th>{{range .Cells}}<td>{{if .ShotURL}}<img src="{{.ShotURL}}" loading="lazy" alt="State preview">{{end}}<div>{{.Status}}</div></td>{{end}}</tr>{{end}}</tbody></table></div>
{{else}}Choose a family with at least two dimensions.{{end}}</section>
<section id="graph" aria-label="Graph"><h2>Graph</h2>
<p>{{if .Collapsed}}Collapsed to one node per dimension value (over 40 records).{{else}}Each link changes one dimension on the same example in the same environment.{{end}}</p>
<ul>{{range .Nodes}}<li><span title="{{.Raw}}">{{.Label}}</span> ↔ {{range .Links}}{{if .Href}}<a href="{{.Href}}">{{.Label}}</a>{{else}}<span class="pill" title="{{.Raw}}">{{.Label}}</span>{{end}} {{else}}<span class="dim">No comparable neighbor</span>{{end}}</li>{{end}}</ul></section>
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
.mx-detail{width:min(420px,70cqi);padding:8px 0}
#matrix td:has(details[open]){max-width:none}
#matrix tr:has(details[open]) td{vertical-align:top}
#graph ul{list-style:none;padding:0}
#graph li{padding:8px 0;border-bottom:1px solid var(--line)}
#graph .pill{font-size:13px}
@container (width < 840px){.mx-card{grid-template-columns:1fr}.mx-scroll td,.mx-scroll th{padding:8px}.mx-pair{max-width:440px}}
@container (width < 420px){.mx-card{padding:12px}.mx-pair{gap:6px}.mx-pair figure{padding:4px}#matrix .mx-summary{font-size:16px}}
`
