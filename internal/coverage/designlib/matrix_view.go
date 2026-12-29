package designlib

// Controls use links, disclosures and a same-origin GET form. The existing nonce and
// same-origin screenshot policy apply unchanged, including in comparisons.
const matrixHTML = `
{{define "highlights"}}{{if .}}<ul class="mx-highlights" aria-label="Top findings">
{{range .}}<li><span class="mx-pill" data-status="{{if eq .Severity "high"}}High{{else}}Review{{end}}">{{if eq .Severity "high"}}High{{else}}Review{{end}}</span>
<div><a href="{{.Card}}"><b>{{.Title}}</b></a><span class="mx-family"> · {{.FamilyName}}</span>{{if .Affected.Count}} · {{.Affected}}{{if .Affected.Truncated}}…{{end}}{{end}}{{if .Status}} · <b>{{.Status}}</b>{{end}}
<div class="dim">{{if eq .Kind "no_match"}}<code>{{.Rule}}</code> · {{.Message}}{{else}}{{.Measurement}}{{end}}</div></div>
<div>{{with .Where}}{{if .Edit}}<code>{{.Edit}}</code>{{else if .Served}}<code>{{.Served}}</code>{{end}}{{end}}{{if .Evidence}} <a href="{{.Evidence}}">Evidence →</a>{{end}}</div></li>{{end}}
</ul>{{end}}{{end}}
{{define "where"}}{{if .Edit}}<code class="mx-where">{{.Edit}}</code>{{if .Served}} <span class="dim" title="{{.URL}}">served as {{.Served}}</span>{{end}}{{else if .Served}}<span class="dim" title="{{.URL}}">{{.Served}}</span>{{if .Unavailable}} <span class="dim">· no source line: {{.Unavailable}}</span>{{end}}{{end}}{{end}}
{{define "chips"}}<div class="mx-chips">{{range .}}<a href="{{.Href}}" {{if .Raw}}title="{{.Raw}}"{{end}} {{if .Active}}aria-current="true"{{end}}>{{.Label}}</a>{{end}}</div>{{end}}

{{define "axes"}}{{range axisGroups .}}<optgroup label="{{.Group}}">{{range .Links}}<option value="{{.Value}}"{{if .Active}} selected{{end}}{{if .Disabled}} disabled{{end}}>{{.Label}}</option>{{end}}</optgroup>{{end}}{{end}}
{{define "rendered"}}<span class="dim mx-rendered">{{if .Plan.Extra}}{{.Plan.CoreRendered}} core + <a href="?matrix={{.Family}}&amp;filter=extra#records">{{.Plan.Extra}} more</a> = {{end}}{{.Plan.Rendered}} {{plural .Plan.Rendered "state" "states"}} rendered</span>{{end}}
{{define "finding"}}<p>{{.Message}}</p>{{template "references" .}}{{end}}
{{define "references"}}<div class="mx-refs">{{range $i,$l:=.Links}}{{if lt $i 5}}<a href="{{.Href}}" title="{{.Raw}}">{{.Label}}</a>{{end}}{{end}}</div>
{{if gt (len .Links) 5}}<details><summary>More evidence ({{len .Links}} total)</summary><div class="mx-refs">{{range slice .Links 5}}<a href="{{.Href}}" title="{{.Raw}}">{{.Label}}</a>{{end}}</div></details>{{end}}{{end}}
{{define "preview"}}{{if .ShotURL}}<span class="mx-frame"><span class="mx-shot shot-{{.Number}}"><img src="{{.ShotURL}}" loading="lazy" alt="{{.Label}} preview"></span></span>{{else}}<span class="mx-frame mx-frame-empty"><span class="dim">No preview</span></span>{{end}}{{end}}
{{define "card"}}
<article id="finding-{{.ID}}" class="mx-card" data-kind="{{.Kind}}">
<div><div class="mx-heading"><span class="mx-pill" data-status="{{.Severity}}">{{.Severity}}</span><h3>{{.Title}}</h3>{{if .Status}}<span class="dim">{{.Status}}</span>{{end}}</div>
{{if .Selector}}<code>{{.Selector}}{{if .Declaration}} { {{.Declaration}} }{{end}}</code> {{template "where" .Where}}{{end}}
{{if and .Measurement (ne .Kind "no_match")}}<p class="mx-measure">{{.Measurement}}</p>{{end}}
<p>{{with .Description}}{{.}} {{end}}<b>{{.Next}}</b></p>
{{with .NeedsFullCrawl}}<div class="mx-needs-full"><span class="mx-note-label">Needs a full crawl</span> <span>{{.}}</span></div>{{end}}
{{if .Affected.Count}}<p class="dim">{{.Affected}}{{with .Untested}}{{if .Count}} · Not tested on {{.}}{{end}}{{end}}</p>{{end}}
<div class="mx-actions">{{if .Primary.Href}}<a href="{{.Primary.Href}}" title="{{.Primary.Label}}">View evidence</a>{{end}}
<details><summary>How we checked</summary><p>Finding <code>{{.ID}}</code></p>{{template "finding" .}}<p>{{.Contract}}</p></details></div></div>
{{if .State}}<div><div class="mx-subject">{{.Subject}}</div><div class="mx-pair">
{{if ne .State "base"}}<figure><figcaption>Base</figcaption>{{template "preview" .BaseCell}}</figure>{{end}}
<figure><figcaption>{{.State}}</figcaption>{{template "preview" .StateCell}}</figure>
</div></div>{{end}}</article>
{{end}}

{{define "counts"}}
{{if .Single}}<p class="mx-budget-why">This component crawl had a budget of {{.Budget}} checks (the room left in the {{crawlBudget}}-check library), so core checks on real variants ran first.</p>{{else}}<p class="mx-budget-why">State rendering uses a fixed budget of {{.Budget}} checks per component ({{crawlBudget}} per crawl), so core checks on real variants run first.</p>{{end}}
<div class="mx-space">{{spaceExplanation}}<br>{{.Isolated}} isolated · {{.Omissions}} · {{.Model}}</div>
{{range .Exclusive}}<div>Active rule · <code>{{.}}</code></div>{{end}}
{{if .SpaceChange}}<strong>{{.SpaceChange}}</strong>{{end}}
{{if .Categories}}<div class="mx-categories"><b>Untested by category</b> · {{.Categories}}</div>{{end}}
{{end}}

{{define "rowDetail"}}
<div class="mx-detail"><strong title="#{{.ID}}">{{.Evidence.Name}}</strong>{{if .ShotURL}} · <a href="{{.ShotURL}}">Open original screenshot</a>{{end}}
{{if .Clamped}} · Padding clamped at document edge ({{join .Clamped}}){{end}}
{{range .Findings}}<div class="mx-diagnosis"><strong>{{.Title}}</strong> · <a href="#finding-{{.ID}}">View finding</a>
{{if eq .Kind "no_match"}}<div>{{.Message}}</div>{{end}}
{{if .Rule}}<div><code>{{.Rule}}{{if .Declaration}} { {{.Declaration}} }{{end}}</code> {{template "where" .Where}}</div>{{end}}
<p>{{.Next}}</p></div>{{end}}
{{if and (not .Measurement) (or .Base.ShotURL .Preview.ShotURL)}}<div class="mx-pair">
{{if and .Assignment .Base.Number}}<figure><figcaption>Base</figcaption>{{template "preview" .Base}}</figure>{{end}}
<figure><figcaption>{{.Label}}</figcaption>{{template "preview" .Preview}}</figure></div>{{end}}
{{if .Findings}}<details><summary>Related examples</summary>{{range .Findings}}{{template "references" .}}{{end}}</details>{{end}}
<details><summary>Reachability</summary>{{if and .Evidence.Measurement .Evidence.Measurement.TabReachable}}<p>Tab-reachable · checked that the control was visible, enabled, focusable in the accessibility tree and had a nonnegative tabIndex.</p>{{end}}{{if eq .Reachable "captured"}}Observed on the page.{{else if eq .Reachable "model"}}Allowed by the component model.{{else if eq .Reachable "not-in-model"}}Excluded by the component model.{{else}}App-flow reachability unknown. The crawl did not follow a user journey to this state.{{end}}
{{with .CapturedStyle}}<p>Captured style · {{.Color}} on {{.BG}} · {{.Border}} · {{.Font}} · {{.Padding}} · {{.Radius}} · {{.Shadow}} · {{.BGImage}}</p>{{end}}
{{with .Witness}}<p>Witness <code>{{.Selector}}</code></p>{{end}}
</details><details><summary>Matched rules</summary>{{range .MatchedRules}}<details><summary><code>{{range .At}}{{.}} {{end}}{{.Selector}}</code> {{template "where" .Where}} {{.PseudoElement}}</summary>
{{range .Declarations}}<div><code>{{.Property}}: {{.Value}}</code>{{with .Edit}} <code>{{.Label}}</code>{{end}}</div>{{end}}
{{if .SourceFile}}<code>{{.SourceFile}}</code> · {{end}}Selector index {{.Index}}{{if .Source}} · Authored rule <code>{{.Source}}</code>{{end}}</details>{{else}}None recorded{{end}}
</details><details><summary>All longhand changes</summary>{{range .FullDiff}}<div><code>{{.}}</code></div>{{else}}No comparable measurement{{end}}
{{with .Evidence.Measurement}}<p>{{printf "%.1f" .Width}} × {{printf "%.1f" .Height}} CSS px · {{if .Ratio}}contrast {{printf "%.2f" .Ratio}}:1 ({{.Foreground}} on {{.Background}}){{else if .ContrastReason}}Not measured: {{.ContrastReason}}{{else}}Not measured{{end}}</p>
{{range .Missing}}<p>Unmatched rule · {{requirement .}}</p>{{end}}{{range .Removals}}<div>Removal · {{.Rule}} · {{.Declaration}} · {{.Render}}{{if .Unchanged}} · unchanged{{end}}</div>{{end}}{{end}}
{{range .Diagnostics}}<p>{{.}}</p>{{end}}</details>
<details><summary>Selector and assignment</summary><code>{{.Example.Selector}}</code>{{range .Assignment}}<div><code>{{.}}</code></div>{{end}}</details></div>
{{end}}

{{define "evidenceRow"}}<tr{{if .AnchorID}} id="{{.AnchorID}}"{{end}}>
<td><details><summary class="mx-ev-finding-row" title="{{join .Assignment}}"><span><strong>{{.Variant}}</strong>{{if .Evidence.Label}} · {{.Evidence.Label}}{{end}}{{if ne .Example.Route "/"}} <span class="dim">({{.Example.Route}})</span>{{end}}<br>{{range .Tags}}<span class="mx-tag"><small>{{.Group}}</small> {{.Label}}</span>{{else}}{{.Label}}{{end}}
{{if ne .Status "Isolated"}}<br><span class="mx-pill" data-status="{{.Status}}">{{.Status}}</span>{{if and .Reason (ne .Reason .Status)}} {{.Reason}}{{end}}{{end}}</span>
<span class="mx-ev-pair">{{if and .Assignment .Base.Number}}<span class="mx-ev-shot"><span class="dim">Base</span>{{template "preview" .Base}}</span>{{end}}<span class="mx-ev-shot"><span class="dim">{{.Label}}</span>{{template "preview" .Preview}}</span></span>
<span class="mx-ev-measure">{{if .Measurement}}<div>{{.Measurement}}</div>{{end}}{{if .Assignment}}{{with .InlineDiff}}<code title="{{.}}">{{.}}</code>{{end}}{{end}}</span></summary>
{{template "rowDetail" .}}</details></td></tr>{{end}}

{{define "matrix"}}
<main id="matrix"{{if not .DefaultGrid}} class="comparing"{{end}}>
<a class="mx-skip" href="#records">Skip to evidence</a>
<header><div class="mx-title"><a href="./#component-{{.Family}}">← Components</a><h1>{{.Name}}</h1><details class="mx-switch"><summary>Switch component</summary><div>{{range .Components}}<a href="?matrix={{.Family}}#matrix">{{.Name}}</a>{{end}}</div></details></div>
<nav aria-label="Component states"><a href="?matrix={{.Family}}#matrix" {{if .DefaultGrid}}aria-current="page"{{end}}>Matrix</a>{{if .CompareURL}}<a href="{{.CompareURL}}" {{if not .DefaultGrid}}aria-current="page"{{end}}>Compare</a>{{end}}<a href="#records">Evidence</a><a href="#graph">Transitions</a></nav></header>
{{if or .RenderedAt .CrawlURL .CrawlHint}}<p class="mx-age"><span class="mx-age-text">{{if .RenderedAt}}<span>{{.Name}} rendered {{.RenderedAt}} by {{.RenderedBy}}{{with .RefreshedPages}} ({{.}}){{end}}.</span>{{with .OthersAt}} <span class="mx-age-others">Other components: {{.}}.</span>{{end}}{{end}}</span>{{if .CrawlURL}}<a class="mx-crawl-btn" href="{{.CrawlURL}}">Crawl this component</a>{{else if .CrawlHint}}<span class="mx-crawl-hint">{{.CrawlHint}}</span>{{end}}</p>{{end}}
<div class="mx-report">
{{if or .Plan.Core .Coverage.Planned .Findings}}<p class="mx-summary">{{if .Plan.Core}}{{.Plan.Core}} · {{end}}{{if .Findings}}<a href="#findings">{{len .Findings}} {{plural (len .Findings) "finding" "findings"}}</a>{{else}}No findings{{end}}</p>{{end}}
<div class="mx-subline">{{if .Plan.Core}}{{template "rendered" .}}{{end}}{{if .Findings}}<span class="dim mx-total">{{.High}} high · {{.Review}} review</span>{{end}}{{if .Coverage.Impure}}<span class="dim">{{.Coverage.Impure}} with interference</span>{{end}}{{if .NotRendered}}<span class="dim">{{.NotRendered}} not rendered</span>{{end}}
<details class="mx-accounting"><summary>{{if .Plan.Disclosure}}{{.Plan.Disclosure}}{{else}}How we counted{{end}}</summary>
{{if .Plan.Core}}{{template "counts" .Plan}}{{else}}<p class="mx-budget-why">State rendering budgets {{budget}} checks per component in a full crawl ({{crawlBudget}} per library), so core checks on real variants run first.</p>{{end}}
{{with .Counts}}{{if .StateCoverage}}<div>{{.Checked}} reached measurement · budget {{.Budget}}{{if not $.Plan.Single}} per component{{end}}{{if .Exhausted}} · budget reached{{end}}{{if .NotApplicable}} · Interactive probes not applicable to {{.NotApplicable}} {{plural .NotApplicable "example" "examples"}}{{end}}</div>{{end}}{{end}}
{{with .Plan.ForcedPairs}}<h3>Unplanned pairs with forced colors</h3>{{range $axis,$count:=.}}<div><code>{{$axis}}</code> · {{$count}} {{plural $count "example" "examples"}}</div>{{end}}{{end}}
<p>{{.Coverage.Breakdown}} · {{len .Findings}} {{plural (len .Findings) "finding" "findings"}}</p>
<p>{{.Coverage.Records}} · Page inventory {{if .CrawlComplete}}complete{{else}}partial{{end}}</p>

{{if .GraphID}}<p>Graph <code>{{.GraphID}}</code>{{if .PreviousID}} · previous <code>{{.PreviousID}}</code>{{end}}</p>{{end}}
{{with .Counts}}
{{range $reason,$number:=.NotRendered}}<div>{{$number}} not rendered — {{$reason}}</div>{{end}}
{{range $reason,$number:=.RenderedImpure}}<div>{{$number}} with interference — {{$reason}}</div>{{end}}
{{range $reason,$number:=.UnmeasuredImpure}}<div>{{$number}} with interference before measurement — {{$reason}}</div>{{end}}
{{if .StateCoverage}}
<h3>Coverage</h3><p>{{.Priority}} A class intervention changes a variant. An <code>exclusive</code> group removes combinations that use two of its classes together.</p>
<p>{{.Raw}} raw · {{.Infeasible}} infeasible · {{.NotPlanned}} not planned · {{.Captured}} captures{{if .CapturesCut}} · {{.CapturesCut}} captures omitted{{end}}{{if .InvalidWitnesses}} · {{.InvalidWitnesses}} invalid witnesses{{end}}{{if .UnplannedWitnesses}} · {{.UnplannedWitnesses}} unplanned witnesses{{end}}{{if .PlanningCut}} · planning time limit reached{{end}}</p>
<p>{{.Pairs.Covered}} of {{.Pairs.Total}} pairs · {{len .RulesWithoutWitness}} rules without a witness</p>
{{range .RulesWithoutWitness}}<div><code>{{.}}</code></div>{{end}}
{{with .Checks}}<p>{{.UnusedHere}} rules without a captured example · {{.Undetermined}} contrast checks inconclusive · {{.Removals}} declaration tests ({{.RemovalFailed}} failed, {{.RemovalSkipped}} skipped){{if .FindingsCut}} · {{.FindingsCut}} findings omitted{{end}}</p>{{end}}
{{end}}{{end}}
<h3>Across the crawl</h3><p>{{.Model}} · {{pct .LowShare}} low/global dimensions · {{pct .ThinShare}} thin variants</p>
{{range .Gaps}}<p>{{.}}</p>{{end}}
<p>{{.Limits}}</p></details></div>
{{if .Suggestions}}<details><summary>Suggested exclusive groups from BEM names</summary>Only add a group to <code>design-library</code> in <code>.agnt.kdl</code> if its modifiers can never coexist. Review the file, run <code>agnt allow</code> and crawl again.{{range .Suggestions}}<div><code>{{.}}</code></div>{{end}}</details>{{end}}
{{with .Recheck}}<p>{{.Summary}}</p>{{end}}
{{if .Message}}<p>{{.Message}}</p>{{end}}
{{if .Findings}}<ul class="mx-jumps" aria-label="Findings summary">{{range .Findings}}
<li><span class="mx-pill" data-status="{{.Severity}}">{{.Severity}}</span> <a href="#finding-{{.ID}}">{{.Title}}</a>{{if and .Measurement (ne .Kind "no_match")}} <span class="dim mx-jump-meta">{{.Measurement}}</span>{{else if .Rule}} <code class="mx-jump-meta">{{.Rule}}</code>{{end}}{{with .Where.Edit}} <code class="mx-jump-meta mx-jump-file">{{.}}</code>{{end}}</li>{{end}}</ul>{{end}}</div>
{{range $i,$review:=.Reviews}}<aside class="mx-review"><strong>{{if eq .Status "resolved"}}Resolved since the previous crawl{{else}}Open, not rechecked{{end}}</strong> · {{.Title}} <code>{{.Rule}}</code> · {{.Rechecked}} of {{.Previous}} previous failures resolved
{{if and (eq $i 0) $.Plan.SpaceChange}}<div class="dim">{{$.Plan.SpaceChange}}</div>{{end}}
{{if .Evidence}}<details><summary>Inspect rechecked examples</summary><div class="mx-rechecked">
{{range .Evidence}}{{$c:=$.Cell .}}{{$e:=index $.Frames .}}<a href="{{$c.Href}}" title="#{{$c.ID}}">{{template "preview" $c}} {{$e.Name}}</a>{{end}}
</div></details>{{end}}</aside>{{end}}
<section id="compare" aria-label="State matrix">
<header class="mx-grid-title"><h2>{{if .DefaultGrid}}Matrix <small>Variant × state</small>{{else}}Compare <small>{{.GridTitle}}</small>{{end}}</h2>
{{with .IssueFilter.Href}}<a href="{{.}}">{{$.IssueFilter.Label}}</a>{{end}}
{{if .Horizontal}}<details class="mx-picker" {{if not .DefaultGrid}}open{{end}}><summary>Choose axes</summary>
<div class="mx-controls"><form method="get" action="#compare">
{{range $name,$values:=.Form}}<input type="hidden" name="{{$name}}" value="{{index $values 0}}">{{end}}
<label>Columns <select name="x">{{template "axes" .Horizontal}}</select></label>
<label>Rows <select name="y">{{template "axes" .Vertical}}</select></label>
<button type="submit">Compare</button><a href="?matrix={{.Family}}#compare">Reset</a></form>
{{if .CompareExamples}}<details><summary>Change example · {{.CompareSelected}}</summary>{{template "chips" .CompareExamples}}</details>{{end}}
</div></details>{{end}}</header>
{{if .Grid}}<div class="mx-scroll{{if gt (len .Grid) 12}} mx-tall{{end}}" role="region" aria-label="Comparison grid" tabindex="0"><table><caption title="{{.Coverage.Gloss}}">Select a cell for evidence<span class="dim"> · Ratio = text contrast · Exempt = WCAG has no contrast minimum for inactive controls<span class="mx-legend-more">; aria-disabled alone does not make one inactive</span>.</span></caption><thead><tr><th scope="col">{{if .DefaultGrid}}Variant{{else}}Condition{{end}}</th>{{range .GridHeaders}}<th scope="col">{{.}}</th>{{end}}</tr></thead>
<tbody>{{range $row:=.Grid}}<tr><th scope="row" class="mx-variant">{{.Label}}</th>{{range $i,$cell:=.Cells}}<td {{if .Issue}}class="mx-issue" data-severity="{{.Severity}}"{{end}}><span class="mx-mobile-heading">{{index $.GridHeaders $i}}</span>{{if .Href}}<a href="{{.Href}}" title="{{.Label}} · {{.OutcomeTitle}}{{if ne .Status "Isolated"}} · {{.Status}}{{end}}{{with .Note}} · {{.}}{{end}} · #{{.ID}}" aria-label="{{$row.Label}} · {{.Label}} · {{.AriaOutcome}}{{if ne .Status "Isolated"}} · {{.Status}}{{end}}{{with .Detail}} · {{.}}{{end}}{{with .Note}} · {{.}}{{end}}">{{template "preview" .}}<span class="mx-label" data-outcome="{{.Outcome}}">{{if .Issue}}<span class="mx-warning">{{.OutcomeLabel}}</span>{{else}}<span class="mx-outcome">{{.OutcomeLabel}}</span>{{end}}{{if .Note}}<span class="dim mx-note">{{.Note}}</span>{{end}}</span></a>{{else}}<span class="dim">{{.Status}}</span>{{end}}</td>{{end}}</tr>{{end}}</tbody></table></div>
{{else}}No planned comparisons for this family.{{end}}</section>
{{if .Findings}}<section aria-labelledby="findings"><h2 id="findings">Findings <small>{{len .Findings}}</small></h2>
{{with .SourceMapHint}}<p class="dim">Some findings have no source line because the stylesheet has no source map. {{.}}</p>
{{end}}{{range .Findings}}{{template "card" .}}{{end}}</section>{{end}}
<section id="records" tabindex="-1" aria-labelledby="evidence"><h2 id="evidence">Evidence <small>{{.EvidenceTotal}}</small></h2>
<p class="dim">Checks ran in isolation unless marked otherwise. Captures come from the page crawl.<br>Synthetic tags show class changes to the named example. Keyboard focus forces both <code>:focus</code> and <code>:focus-visible</code>. Plain <code>:focus</code> tests only the first.</p>
{{template "chips" (index .Filters 0)}}
<details {{if or .ExtraOnly (index .Filters 0 0).Active (index .Filters 0 1).Active}}{{else}}open{{end}}><summary>Filter by variant, state or media</summary>
<div class="mx-axes">{{with index .Filters 1}}<div><b>Variant</b>{{template "chips" .}}</div>{{end}}
{{with index .Filters 2}}<div><b>State</b>{{template "chips" .}}</div>{{end}}
{{with index .Filters 3}}<div><b>Media</b>{{template "chips" .}}</div>{{end}}</div></details>
{{range .FindingGroups}}<div class="mx-ev-group" data-severity="{{.Finding.Severity}}">
<header class="mx-ev-head"><span class="mx-pill" data-status="{{.Finding.Severity}}">{{.Finding.Severity}}</span><h3><a href="#finding-{{.Finding.ID}}">{{.Finding.Title}}</a></h3><span class="dim">{{len .Rows}} {{plural (len .Rows) "example" "examples"}}</span>{{if .Finding.Selector}}<div class="mx-ev-rule"><code>{{.Finding.Selector}}{{if .Finding.Declaration}} { {{.Finding.Declaration}} }{{end}}</code> {{template "where" .Finding.Where}}</div>{{end}}</header>
<div class="mx-scroll" role="region" aria-label="{{.Finding.Title}} evidence" tabindex="0"><table aria-label="{{.Finding.Title}} examples"><thead><tr><th><div class="mx-ev-finding-row"><span>Example · State</span><span>Base &amp; state previews</span><span>Measurement &amp; CSS change</span></div></th></tr></thead>
<tbody>{{range .First}}{{template "evidenceRow" .}}{{end}}</tbody></table></div>
{{with .More}}<details class="mx-more"><summary>{{len .}} more with the same finding</summary><div class="mx-scroll" role="region" aria-label="More evidence" tabindex="0"><table aria-label="More examples"><tbody>{{range .}}{{template "evidenceRow" .}}{{end}}</tbody></table></div></details>{{end}}</div>{{end}}
{{if .OtherRows}}{{if .FindingGroups}}<h3 class="mx-ev-other">Other checks <small>{{len .OtherRows}}</small>{{if .EvidenceOverlap}} <span class="dim">({{.EvidenceOverlap}} {{plural .EvidenceOverlap "record" "records"}} in multiple findings)</span>{{end}}</h3>{{end}}
<div class="mx-scroll" role="region" aria-label="State records" tabindex="0"><table aria-label="Evidence by state"><thead><tr><th><div class="mx-row"><span>State · Node detail</span><span>Preview</span><span>CSS changes from base</span><span>Outcome</span></div></th></tr></thead>
<tbody>{{range $i,$row:=.OtherRows}}{{if .Group}}{{if $i}}</tbody><tbody>{{end}}<tr class="mx-group"><th scope="rowgroup">{{.Group}}</th></tr>{{end}}<tr id="{{.AnchorID}}">
<td><details><summary class="mx-row" title="{{join .Assignment}}"><span>{{range .Tags}}<span class="mx-tag"><small>{{.Group}}</small> {{.Label}}</span>{{else}}{{.Label}}{{end}}<br>{{.Variant}}{{if .Evidence.Label}} · {{.Evidence.Label}}{{end}}{{if ne .Example.Route "/"}} <span class="dim">({{.Example.Route}})</span>{{end}}
{{if ne .Status "Isolated"}}<br><span class="mx-pill" data-status="{{.Status}}">{{.Status}}</span>{{if and .Reason (ne .Reason .Status)}} {{.Reason}}{{end}}{{end}}</span>
{{template "preview" .Preview}}
<span class="mx-diff">{{if .Assignment}}{{with .InlineDiff}}<code title="{{.}}">{{.}}</code>{{else}}—{{end}}{{else}}—{{end}}</span>
<span title="{{.Preview.OutcomeTitle}}">{{if .Preview.OutcomeLabel}}{{.Preview.OutcomeLabel}}{{else}}—{{end}}</span></summary>
{{template "rowDetail" .}}</details>
</td></tr>{{end}}</tbody></table></div>{{end}}
{{if and (not .FindingGroups) (not .OtherRows)}}<p class="dim">No evidence records match this filter.</p>{{end}}</section>
<section id="graph" aria-label="Transitions"><h2>Transitions</h2>
{{if .Examples}}<p class="dim">Each transition changes one condition · {{.PairScope}}<br>Counts are the pairs measured for each condition. Keyboard focus forces <code>:focus</code> and <code>:focus-visible</code>; plain <code>:focus</code> is focus from a click or script.</p>
<div class="mx-counts">{{range .CountGroups}}<div><b>{{(index . 0).Group}}</b><dl>{{range .}}<div><dt>{{.Label}}</dt><dd>{{.Count}}</dd></div>{{end}}</dl></div>{{end}}</div>
<details><summary>Change example{{with .Selected}} · {{.}}{{end}}</summary>{{template "chips" .Examples}}</details>
{{range .Transitions}}<article class="mx-card"{{if .NewIssue}} data-severity="{{.After.Severity}}"{{end}}><div><div class="dim">{{$.Selected}}</div><h3>{{.Condition}}</h3>{{if .Before.Issue}}<div><span class="mx-pill">Existing</span> Already in the starting state: {{lower .Before.Warning}}</div>{{end}}{{if .NewIssue}}<div><span class="mx-pill" data-status="{{.After.Severity}}">{{.After.Severity}}</span> <b>{{.After.Warning}}</b>{{if .Measurement}} <span class="dim">{{.Measurement}}</span>{{end}}</div>{{end}}{{if and .After.Note (not .Before.Issue)}}<p>{{.After.Note}}</p>{{end}}{{with .Before.Note}}<p>{{.}}</p>{{end}}{{range .Diff}}<div><code>{{.}}</code></div>{{end}}</div>
<div class="mx-pair"><figure><figcaption><a href="{{.Before.Href}}" title="{{.Before.Label}} · #{{.Before.ID}}">Start</a></figcaption>{{template "preview" .Before}}</figure>
<figure><figcaption><a href="{{.After.Href}}" title="{{.After.Label}} · #{{.After.ID}}">End</a></figcaption>{{template "preview" .After}}</figure></div></article>{{end}}
{{else}}No comparable measured pairs. Check the render reasons above.{{end}}</section>
{{with .Fonts}}<section id="fonts"><p class="dim">On the pages that show this component:</p>{{template "fonts" .}}</section>{{end}}
</main>{{end}}`

const matrixCSS = `
body:has(#matrix){color-scheme:light dark;color:CanvasText;background:Canvas;--ink:CanvasText;--muted:light-dark(#535968,#bcc3d1);--line:light-dark(#dde1ea,#424858);--soft:light-dark(#f6f7fb,#242733);--accent:light-dark(#4338ca,#cbcaff)}
body:has(#matrix) .top{position:static;background:Canvas}
body:has(#matrix) .top-inner{max-width:1240px;margin:0 auto;padding:6px 3%;flex-wrap:wrap;gap:2px 14px;line-height:1.35}
body:has(#matrix) .top .brand{font-size:14px}
body:has(#matrix) .top .meta{font-size:12px}
#matrix{container-type:inline-size;max-width:1240px;margin:0 auto;padding:6px 3% 60px;overflow-wrap:anywhere;scroll-margin-top:70px}
#matrix h1{margin:0;font-size:24px}
.mx-switch{position:relative}.mx-switch div{position:absolute;right:0;display:grid;background:Canvas;border:1px solid var(--line);border-radius:8px;padding:8px;max-height:50vh;overflow:auto;min-width:180px;z-index:6}.mx-switch a{padding:5px}
.mx-more{margin-top:8px}.mx-more .mx-scroll{margin-top:8px}
.comparing #compare table{table-layout:fixed}.comparing #compare thead th:first-child{width:22%}
.mx-title{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}
#matrix>header{position:sticky;top:0;z-index:4;background:Canvas;display:flex;flex-wrap:wrap;align-items:center;gap:0 32px;border-bottom:1px solid var(--line)}
.mx-crawl-btn{margin-left:auto;display:inline-flex;align-items:center;padding:3px 10px;border-radius:6px;border:1px solid var(--accent);background:light-dark(#eef2ff,#2c2f4a);color:var(--accent);font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;line-height:1.3}
.mx-crawl-btn:hover{background:var(--accent);color:Canvas}
.mx-crawl-hint{margin-left:auto;font-size:12px;color:var(--muted)}
#matrix{--bar:44px}
#matrix>header{min-height:var(--bar)}
#matrix :is(section,tr,article,aside,#findings){scroll-margin-top:var(--bar)}
/* Fragment navigation also works for direct links to individual records.
   Browsers without :has retain the complete anchor-based document. */
@supports selector(:has(:target)){
#matrix:not(:has(#records:target,#records :target)) #records,
#matrix:not(:has(#graph:target)) #graph,
#matrix:has(#records:target,#records :target,#graph:target)>:is(.mx-report,#compare,.mx-review,section[aria-labelledby="findings"]),
#matrix.comparing:not(:has(#findings:target,.mx-card:target))>:is(.mx-report,.mx-review,section[aria-labelledby="findings"]){display:none}
}
@media(max-width:660px){#matrix{--bar:77px}#matrix>header{display:grid;align-content:center}}
@media(max-width:445px){#matrix{--bar:64px}}
@media(max-width:385px){#matrix{--bar:100px}}
#matrix .mx-space,.mx-categories,.mx-budget-why{font-size:13px;color:var(--muted);margin-bottom:4px}
.mx-axes>div{display:flex;align-items:baseline;gap:10px}
.mx-axes b,.mx-tag small{font-size:12px;letter-spacing:.03em;text-transform:uppercase;color:var(--muted)}
.mx-axes b{min-width:58px}
#matrix .mx-axes .mx-chips{margin:2px 0}
.mx-axes a{padding:3px 10px}
.mx-tag{display:inline-block;margin-right:6px}
#graph article[data-severity=High]{border-left:4px solid #d85f48}
#graph article[data-severity=Review]{border-left:4px solid #c18113}
#matrix .mx-accounting>summary,#states .mx-accounting>summary{color:var(--muted);font-size:13px;font-weight:400;text-decoration:underline;text-underline-offset:3px}
.mx-diagnosis{margin:8px 0}
.mx-measure{font-weight:600;font-size:13px}
.mx-highlights .mx-pill{white-space:nowrap;justify-self:start}
.mx-subline{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;font-size:13px}
.mx-accounting:not([open]){display:inline-block}
#matrix .mx-accounting[open]{flex-basis:100%;margin-top:8px}
#matrix h1::first-letter,.mx-pair figcaption::first-letter,.mx-ev-shot>.dim::first-letter{text-transform:uppercase}
#matrix h2 small,#matrix h3 small{color:var(--muted);font-size:14px;font-weight:500}
#matrix h3{font-size:14px;margin:12px 0 4px}
#matrix p{margin:8px 0}
#matrix section{padding-top:16px}
#matrix nav{display:flex;flex-wrap:wrap;gap:4px 16px}
#matrix nav a{padding:8px 4px;text-decoration:none}
#matrix:not(:has(#records:target,#records :target,#graph:target)) nav [aria-current],
#matrix:has(#records:target,#records :target) nav [href="#records"],
#matrix:has(#graph:target) nav [href="#graph"]{border-bottom:3px solid currentColor;font-weight:650}
#matrix :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
#matrix summary{cursor:pointer;color:var(--accent);font-weight:600;min-height:24px}
.mx-report{background:var(--soft);margin:6px 0 6px;padding:10px 14px;border-radius:10px}
#matrix .mx-age{display:flex;align-items:center;gap:4px 10px;font-size:12px;line-height:1.35;color:var(--muted);margin:6px 0 4px;font-variant-numeric:tabular-nums}
#matrix .mx-age-text{flex:1 1 0;min-width:0}
#matrix .mx-age-text::first-letter{text-transform:uppercase}
#matrix .mx-needs-full{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;margin:8px 0;padding:7px 10px;border-radius:6px;background:var(--soft);border:1px solid var(--line);font-size:12px;line-height:1.45;color:var(--muted)}
#matrix .mx-note-label{font-weight:650;font-size:11px;letter-spacing:.02em;text-transform:uppercase;color:var(--ink);white-space:nowrap}
#matrix .mx-report a{text-decoration-thickness:1px;text-underline-offset:3px}

#matrix .mx-summary{font-size:17px;line-height:1.3;font-weight:650;margin:0 0 2px}
.mx-jumps{display:grid;gap:4px;list-style:none;margin:8px 0 0;padding:6px 0 0;border-top:1px solid var(--line)}
.mx-jumps li{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;font-size:13px}
.mx-jumps a{font-weight:600}
.mx-jumps .mx-pill{min-width:68px;text-align:center}
.mx-jump-file{margin-left:auto}
#matrix code+.mx-where,#matrix .mx-where+.dim{margin-left:8px}
#matrix thead .mx-ev-finding-row span{color:var(--muted);font-weight:600}
.mx-card{display:grid;grid-template-columns:1fr 410px;align-items:center;gap:16px;padding:16px 20px;border-radius:12px;border:1px solid var(--line);margin-top:12px}
.mx-heading,.mx-actions,.mx-chips{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px}
#matrix .mx-heading h3{font-size:17px;margin:0}
.mx-card code{display:inline-block;margin-top:6px;font-size:13px}
.mx-actions{gap:4px 20px;font-size:13px}
.mx-actions a{font-weight:600}
.mx-pair{display:grid;grid-template-rows:auto 1fr;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.mx-pair figure{margin:0;display:grid;justify-items:center;align-content:start;gap:6px;padding:4px}
.mx-pair figcaption{font-weight:600;font-size:13px;color:var(--muted)}
.mx-pair img,.mx-scroll img{display:block}
.mx-pair img{max-width:100%}
.mx-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:650;font-size:12px;white-space:nowrap;background:var(--soft);color:var(--muted);border:1px solid var(--line)}
.mx-pill[data-status="High"],.mx-pill[data-status="not rendered"]{color:light-dark(#a3231b,#ffbeb8);background:light-dark(#feeceb,#552325);border-color:transparent}
.mx-pill[data-status="Review"],.mx-pill[data-status="Interference"]{color:light-dark(#854410,#ffda99);background:light-dark(#fff1d4,#513815);border-color:transparent}
.mx-highlights{padding:0;list-style:none;margin:10px 0 16px;font-size:13px}
.mx-highlights li{display:grid;grid-template-columns:64px 1fr auto;gap:4px 12px;align-items:baseline;padding:8px 0;border-bottom:1px solid var(--line)}
.mx-highlights a{text-underline-offset:3px}
.mx-highlights code{margin-right:12px}
.mx-counts{display:grid;gap:4px;margin:12px 0}
.mx-counts>div{display:grid;grid-template-columns:64px 1fr;align-items:baseline;background:var(--soft);padding:6px 12px;border-radius:6px}
.mx-counts b{color:var(--muted)}
.mx-counts dl,.mx-counts dl div{display:flex;flex-wrap:wrap;gap:4px 22px;margin:0}
.mx-counts dl div{gap:6px}
.mx-counts dd{margin:0;font-weight:650}
#graph .mx-card{align-items:start;grid-template-columns:minmax(0,1fr) 410px;border-left:4px solid var(--line)}
#graph .mx-pair{grid-template-columns:repeat(2,minmax(0,1fr))}
#graph h3{margin:3px 0}
@container (width < 840px){#graph .mx-card{grid-template-columns:minmax(0,1fr)}}
@media(max-width:760px){.mx-highlights li{grid-template-columns:max-content 1fr;gap:1px 8px;line-height:1.4;padding:6px 0}.mx-highlights li>div:last-child{grid-column:2}}
.mx-chips{gap:6px;margin:8px 0 16px}
.mx-chips a{border:1px solid var(--line);border-radius:16px;padding:5px 12px;text-decoration:none;font-size:13px}
.mx-chips [aria-current],.mx-chips a:hover{background:var(--accent);color:Canvas;border-color:var(--accent)}
.mx-scroll{max-width:100%;overflow:auto;border-radius:10px;border:1px solid var(--line)}
.mx-scroll th,.mx-scroll td{min-width:120px;max-width:240px;vertical-align:middle;padding:10px 14px}
.mx-scroll th{background:var(--soft);font-size:13px}
.mx-scroll td:first-child{min-width:180px}

#matrix tr:target,#matrix tr:hover{background:var(--soft)}
#matrix tr:target{box-shadow:inset 4px 0 var(--accent)}
#matrix caption{text-align:left;font-weight:600;padding:12px}
#matrix .mx-detail{width:100%;padding:16px;background:var(--soft);border-radius:8px;margin:10px 0}
.mx-detail>.mx-pair{max-width:420px;margin:10px 0}
.mx-detail>details{border-top:1px solid var(--line);padding:6px 0}
.mx-group th{text-align:left}
.mx-detail code{white-space:pre-wrap}
.mx-subject{font-weight:600;text-align:center;margin-bottom:6px}
.mx-review{border-left:4px solid var(--accent);padding:10px 16px;background:var(--soft)}
.mx-rechecked{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(146px,100%),1fr));gap:12px;margin:8px 0;font-size:13px}
.mx-rechecked a{display:grid;grid-template-rows:subgrid;grid-row:span 2;gap:4px;text-align:center;align-items:start;text-wrap:balance}
.mx-refs{display:flex;gap:4px 12px;flex-wrap:wrap;font:12px/1.6 ui-monospace,monospace}
.mx-frame{display:grid;background:var(--soft);border:1px solid var(--line);border-radius:6px;place-items:center;height:64px;padding:5px;width:100%;overflow:hidden}
@media(prefers-color-scheme:dark){.mx-frame:not(.mx-frame-empty){background:#f3f5f9}}
.mx-frame-empty{font-size:12px}
.mx-shot{position:relative;display:block;overflow:hidden;max-width:100%;clip-path:inset(var(--crop,0))}
#matrix .mx-shot img{display:block;width:auto;height:auto;max-width:none}
.mx-variant{overflow-wrap:normal;word-break:keep-all;white-space:nowrap}
#compare .mx-scroll td{min-width:156px;padding:8px 6px;text-align:center;vertical-align:top}
#compare td a{border-radius:6px;display:grid;grid-template-rows:64px auto;gap:4px;align-items:start;justify-items:stretch;text-decoration:none;font-size:12px;color:var(--ink)}
#compare td a:hover{text-decoration:underline}
#compare td a:focus-visible{outline-offset:1px}
#compare thead th{position:sticky;top:0;z-index:2;text-align:center}
#compare thead th:first-child{left:0;z-index:3;text-align:left}
#compare .mx-tall{max-height:85vh}
#compare .mx-scroll{scroll-padding:52px 8px 8px 200px}
#compare caption{padding:8px 12px;font-size:13px}
#compare caption .dim{font-weight:400}
#matrix #compare{padding-top:0}
.mx-grid-title{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px 12px}
.mx-grid-title>.mx-picker[open]{flex-basis:100%;padding:12px;background:var(--soft);border-radius:10px}
.mx-grid-title summary{padding:4px 0}
.mx-grid-title a{font-weight:600}
#matrix .mx-grid-title h2{margin:0 auto 0 0}
.mx-grid-title small{margin-left:8px}
.mx-skip{position:fixed;top:8px;left:8px;z-index:5;background:Canvas;padding:10px;transform:translateY(-150%)}
.mx-skip:focus{transform:none}
#matrix a,#matrix summary{scroll-margin-block:90px}
.mx-omitted{margin-top:4px}
#matrix section[aria-labelledby="findings"]{min-height:calc(100vh - var(--bar) - 60px)}
.mx-mobile-heading{display:none}
#matrix .mx-row .dim,#matrix .mx-ev-finding-row .dim{font-size:12px}
.mx-pair figure{grid-row:span 2;grid-template-rows:subgrid;align-items:center}
.mx-pair figcaption{text-align:center;text-wrap:balance;align-self:end}
#compare .mx-label{display:grid;line-height:1.35;align-content:start;font-size:12px}
#compare .mx-outcome{color:var(--muted);font-weight:500}
#compare .mx-note{font-weight:400;margin:2px auto 0;max-width:36ch}
#compare .mx-issue .mx-frame{border:2px solid light-dark(#c93b2b,#ef7a6b);padding:4px}
#compare .mx-issue a{color:light-dark(#9c2518,#ffbbae);font-weight:650}
#compare .mx-issue[data-severity="Review"] .mx-frame{border:2px solid light-dark(#b4690e,#e3a840);padding:4px}
#compare .mx-issue[data-severity="Review"] a{color:light-dark(#814208,#ffda99)}
#records .mx-chips{margin:4px 0 8px}
.mx-ev-group{margin:16px 0 20px}
.mx-ev-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;margin-bottom:8px}
#matrix .mx-ev-head h3{font-size:16px;margin:0}
.mx-ev-head h3 a{text-decoration-thickness:1px;text-underline-offset:3px}
.mx-ev-rule{flex-basis:100%;font-size:13px}
.mx-ev-other{margin-top:20px}
#matrix .mx-ev-finding-row{display:grid;grid-template-columns:1.1fr minmax(260px,340px) minmax(0,1.4fr);gap:14px;align-items:center;min-width:0}
.mx-ev-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:end}
.mx-ev-shot{display:grid;gap:3px;text-align:center}
.mx-ev-measure{min-width:0;display:grid;gap:4px;font-size:13px}
.mx-ev-measure code{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:12px}
#matrix .mx-row{display:grid;grid-template-columns:1.35fr 174px minmax(0,1.6fr) .9fr;gap:16px;align-items:center;min-width:0}
.mx-diff{min-width:0}
.mx-diff code{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:12px}
#matrix .mx-row>span:not(:first-child),#matrix .mx-ev-finding-row>span:not(:first-child){color:var(--ink);font-weight:400}
#matrix summary.mx-row>span:first-child:before,#matrix summary.mx-ev-finding-row>span:first-child:before{content:"▸ ";color:var(--accent)}
#matrix details[open] summary.mx-row>span:first-child:before,#matrix details[open] summary.mx-ev-finding-row>span:first-child:before{content:"▾ "}
#records table{table-layout:fixed}
#records td,#records th{max-width:none}
#compare .mx-scroll{margin-top:6px}
#compare tbody th{position:sticky;left:0;z-index:1}

@container (width < 840px){#matrix .mx-row,#matrix .mx-ev-finding-row{grid-template-columns:minmax(0,1fr);gap:8px}#records thead{display:none}.mx-card{grid-template-columns:1fr}.mx-scroll td,.mx-scroll th{padding:8px}.mx-pair{max-width:440px}}
.mx-title>a{color:var(--accent);text-underline-offset:3px}
.mx-controls,.mx-controls form,.mx-controls label{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px}
.mx-controls label{gap:6px;font-weight:600}
.mx-controls :is(select,button){font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;max-width:100%;background:Canvas;color:CanvasText}
.mx-controls select{width:160px}
.mx-controls button{background:var(--accent);color:Canvas;cursor:pointer}
.mx-controls,.mx-controls form,.mx-controls label,.mx-controls details{min-width:0}
.mx-controls details{flex:1 1 260px}
@container (width < 560px){.mx-crawl-btn{padding:3px 8px}.mx-controls label{width:100%;justify-content:space-between}.mx-controls select{width:65%}}
@media(forced-colors:active){#compare .mx-issue .mx-frame{border:2px solid Highlight}.mx-crawl-btn{border-color:ButtonText;color:LinkText;background:ButtonFace}#matrix :focus-visible{outline-color:Highlight}}
@container (width < 740px){
#compare .mx-scroll{max-height:none;overflow:visible;scroll-padding:0}
#compare thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
#compare table,#compare caption,#compare tbody{display:block}
#compare tbody tr{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr))}
#compare tbody th{grid-column:1/-1;position:static;max-width:none;white-space:normal;overflow-wrap:anywhere}
#compare .mx-scroll td{min-width:0;max-width:none}
.mx-mobile-heading{display:block;font-size:13px;font-weight:600;color:var(--muted);margin-bottom:4px}
}
@container (width < 420px){
#matrix nav{gap:2px 10px;font-size:13px}
#matrix nav a{padding:5px 3px}
#matrix h1{font-size:19px}
#matrix .mx-age{font-size:12px;line-height:1.25;margin:4px 0 2px;gap:4px 8px}
#matrix .mx-report{line-height:1.3;font-size:13px;margin:4px 0 4px;padding:6px 10px}
#matrix .mx-subline{gap:2px 10px}
#matrix .mx-jumps{margin-top:6px;padding-top:6px;gap:3px}
#compare .mx-scroll{margin-top:4px}
.mx-jumps li{display:grid;grid-template-columns:68px 1fr;align-items:baseline;gap:4px 8px}
.mx-jump-meta,#matrix .mx-total,#matrix .mx-legend-more{display:none}
#matrix .mx-space,.mx-categories,.mx-budget-why{font-size:12px}
#compare caption{font-size:12px;line-height:1.3;padding:6px 8px}
.mx-card{padding:12px}.mx-pair{gap:6px}.mx-pair figure{padding:4px}#matrix .mx-summary{font-size:clamp(12px,3.35cqw,15px)}#matrix .mx-grid-title small{display:none}#matrix .mx-grid-title{font-size:13px;gap:4px 10px}.mx-highlights{margin:4px 0 12px}}
`
