package designlib

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/pathutil"
)

// A Snapshot is a static HTML and CSS copy of one element, taken by the crawl
// so the library page can draw it as it is and as it would be with the usual
// spacing, and say which rule makes the difference.
//
// The markup is the app's own and is not trusted: it is served only as its
// own document under SnapshotCSP, which runs no script and submits no form.
type Snapshot struct {
	HTML    string         `json:"html"`
	CSS     string         `json:"css"`
	Tag     string         `json:"tag"` // the element's opening tag
	Rules   []SnapshotRule `json:"rules,omitempty"`
	Display string         `json:"display"`
	W       float64        `json:"w"`
	H       float64        `json:"h"`
	GapX    float64        `json:"gap_x,omitempty"`
	GapY    float64        `json:"gap_y,omitempty"`
	Root    SnapshotAttrs  `json:"root"`
	Body    SnapshotAttrs  `json:"body"`
	Border  [4]float64     `json:"border"`
	Margin  [4]float64     `json:"margin"`
	Padding [4]float64     `json:"padding"`
	Notes   []string       `json:"notes,omitempty"` // "css": a stylesheet could not be read; "cut": too large, shortened
}

// SnapshotRule is an authored rule that matches the element.
type SnapshotRule struct {
	Sel string `json:"sel"`
	CSS string `json:"css"`
}

// SnapshotAttrs are what <html> and <body> carry that rules can match.
type SnapshotAttrs struct {
	Class string `json:"class"`
	ID    string `json:"id"`
	Style string `json:"style"`
}

const (
	SnapPath = ViewPath + "snapshot/"
	LivePath = ViewPath + "live/"

	// MaxSnapshots and MaxSnapshotsTotal bound the copies one library keeps.
	MaxSnapshots      = 160
	MaxSnapshotBytes  = 384 << 10
	MaxSnapshotsTotal = 24 << 20

	// The part of an element a card shows, CSS pixels.
	snapCropW = 400
	snapCropH = 260
	snapPad   = 16
)

// SnapshotCSP is the policy a copy is served under: no script, no form, no
// frame; images and fonts from where the app itself loads them.
const SnapshotCSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin"

// SnapshotsWanted lists the copies the summary's differences need, by page
// path: every version, and the usual one beside it.
func (s *Summary) SnapshotsWanted() (byPath map[string][]SpacingVersion, over int) {
	byPath = map[string][]SpacingVersion{}
	seen := map[string]bool{}
	add := func(v SpacingVersion) {
		if seen[v.FP] {
			return
		}
		seen[v.FP] = true
		if len(seen) > MaxSnapshots {
			over++
			return
		}
		byPath[v.Examples[0].Path] = append(byPath[v.Examples[0].Path], v)
	}
	for _, g := range s.Differences {
		if g.Usual != nil {
			add(*g.Usual)
		}
		for _, v := range g.Versions {
			add(v)
		}
	}
	return byPath, over
}

func (s *Store) snapshotFile(fp string) string {
	return filepath.Join(s.dir, "snapshots", fp+".json")
}

// ReplaceSnapshots makes snaps the library's copies: those of an earlier crawl
// are removed, because the elements may look different now. It returns how
// many the storage limits left out.
func (s *Store) ReplaceSnapshots(snaps map[string]Snapshot) (dropped int, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureDirLocked(); err != nil {
		return 0, err
	}
	dir := filepath.Join(s.dir, "snapshots")
	if err := os.RemoveAll(dir); err != nil {
		return 0, err
	}
	s.data.Snapshots = map[string]snapshotMeta{}
	s.rev++
	if len(snaps) == 0 {
		return 0, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, err
	}
	fps := make([]string, 0, len(snaps))
	for fp := range snaps {
		fps = append(fps, fp)
	}
	sort.Strings(fps)
	total := 0
	for _, fp := range fps {
		if !fpRe.MatchString(fp) {
			return dropped, fmt.Errorf("bad fingerprint %q", fp)
		}
		raw, err := json.Marshal(snaps[fp])
		if err != nil {
			return dropped, err
		}
		if len(raw) > MaxSnapshotBytes || total+len(raw) > MaxSnapshotsTotal || len(s.data.Snapshots) >= MaxSnapshots {
			dropped++
			continue
		}
		if err := pathutil.ReplaceFile(s.snapshotFile(fp), ".snap-*", raw, 0o600, pathutil.NoSync); err != nil {
			return dropped, err
		}
		total += len(raw)
		s.data.Snapshots[fp] = metaOf(snaps[fp])
	}
	return dropped, nil
}

// snapshotMeta is what the library keeps in memory of a copy: enough to say
// how two elements differ without reading the copies.
type snapshotMeta struct {
	Tag   string         `json:"tag"`
	Rules []SnapshotRule `json:"rules,omitempty"`
	Notes []string       `json:"notes,omitempty"`
	W     float64        `json:"w"` // with its margins
	H     float64        `json:"h"`
}

func metaOf(sn Snapshot) snapshotMeta {
	m := snapshotMeta{Tag: clean(sn.Tag, 400), Notes: sn.Notes,
		W: sn.W + max(sn.Margin[1], 0) + max(sn.Margin[3], 0), H: sn.H + max(sn.Margin[0], 0) + max(sn.Margin[2], 0)}
	for _, r := range sn.Rules {
		var decls []string
		for _, p := range []string{"padding", "margin", "gap"} {
			if d := spacingDecls(r, p); d != "" {
				decls = append(decls, d)
			}
		}
		if len(decls) > 0 && len(m.Rules) < 40 {
			m.Rules = append(m.Rules, SnapshotRule{Sel: clean(r.Sel, 200), CSS: clean(strings.Join(decls, " "), 400)})
		}
	}
	return m
}

// frame is how a card shows the copy: enlarged by a whole number when it is
// small, and no taller than it needs.
func (m snapshotMeta) frame() (scale, height int) {
	w, h := m.W+2*snapPad, m.H+2*snapPad
	if !(w > 0 && h > 0) {
		return 1, snapCropH
	}
	scale = int(max(1, min(4, snapCropW/w, snapCropH/h)))
	// Room for the merged version, which can be taller.
	return scale, int(max(64, min(snapCropH, math.Ceil(h)*float64(scale)+8)))
}

// attachSnapshots fills in what the saved copies add to the differences.
func (s *Summary) attachSnapshots(metas map[string]snapshotMeta) {
	for i := range s.Differences {
		g := &s.Differences[i]
		var usual *snapshotMeta
		if g.Usual != nil {
			if m, ok := metas[g.Usual.FP]; ok {
				usual = &m
				g.Usual.HasCopy, g.Usual.Partial = true, copyNote(m.Notes)
				g.Usual.scale, g.Usual.height = m.frame()
				g.Usual.Tag, g.Usual.CSS = diffSnapshots(nil, &m, g.Prop)
			}
		}
		for j := range g.Versions {
			v := &g.Versions[j]
			if m, ok := metas[v.FP]; ok {
				v.HasCopy, v.Partial = true, copyNote(m.Notes)
				v.scale, v.height = m.frame()
				v.Tag, v.CSS = diffSnapshots(usual, &m, g.Prop)
			}
			if !g.Split {
				v.Fix = mergeAdvice(*v, usual != nil)
			}
		}
	}
}

func copyNote(notes []string) string {
	var out []string
	for _, n := range notes {
		switch n {
		case "css":
			out = append(out, "a stylesheet from another site could not be read, so the copy may look different")
		case "cut":
			out = append(out, "the element is large, so the copy stops part-way")
		}
	}
	return strings.Join(out, "; ")
}

// ErrNoSnapshot means the library holds no copy under that name.
var ErrNoSnapshot = errors.New("no saved copy of this element")

// Snapshot reads one copy.
func (s *Store) Snapshot(fp string) (*Snapshot, error) {
	s.mu.Lock()
	_, ok := s.data.Snapshots[fp]
	s.mu.Unlock()
	if !ok || !fpRe.MatchString(fp) {
		return nil, ErrNoSnapshot
	}
	raw, err := os.ReadFile(s.snapshotFile(fp))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNoSnapshot, err)
	}
	var sn Snapshot
	if err := json.Unmarshal(raw, &sn); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNoSnapshot, err)
	}
	return &sn, nil
}

// Shows reports whether a copy still has the spacing this version is about:
// the page may have changed between the reading and the copy.
func (v SpacingVersion) Shows(sn *Snapshot) bool {
	for _, c := range v.Changes {
		for i, p := range boxProps[:8] {
			if p != c.Prop {
				continue
			}
			got := sn.Padding[i%4]
			if i >= 4 {
				got = sn.Margin[i%4]
			}
			if math.Abs(got-px(c.Got)) > 0.02 {
				return false
			}
		}
	}
	return sn.W > 0 && sn.H > 0 && sn.HTML != ""
}

var attrEscape = strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;", ">", "&gt;")

func (a SnapshotAttrs) markup() string {
	var b strings.Builder
	for _, kv := range [][2]string{{"class", a.Class}, {"id", a.ID}, {"style", a.Style}} {
		if kv[1] != "" {
			fmt.Fprintf(&b, ` %s="%s"`, kv[0], attrEscape.Replace(kv[1]))
		}
	}
	return b.String()
}

func num(f float64) string {
	return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%.2f", f), "0"), ".")
}

// RenderSnapshot draws a copy as a document. merged applies the changes' usual
// values. The spacing in question is tinted: padding green, margin orange,
// gap violet.
func RenderSnapshot(sn *Snapshot, prop string, changes []SpacingChange, merged bool) []byte {
	pad, margin := sn.Padding, sn.Margin
	var apply strings.Builder
	changed := map[string]bool{}
	for _, c := range changes {
		v := c.Got
		if merged && c.Want != "" {
			v = c.Want
		}
		if !lenRe.MatchString(v) {
			continue
		}
		changed[c.Prop] = true
		for i, p := range boxProps[:8] {
			if p == c.Prop && i < 4 {
				pad[i] = px(v)
			} else if p == c.Prop {
				margin[i-4] = px(v)
			}
		}
		fmt.Fprintf(&apply, "%s:%s!important;", c.Prop, v)
	}

	// An inline element is as wide as its content or its own CSS says; any
	// other one is as wide as its container made it.
	bodyDisplay, width := "flow-root", "width:"+num(sn.W)+"px!important;"
	if strings.HasPrefix(sn.Display, "inline") {
		bodyDisplay, width = "flex", ""
	}
	height := ""
	for _, n := range sn.Notes {
		if n == "cut" {
			height = "min-height:" + num(sn.H) + "px!important;"
		}
	}

	// Move the element so the spacing in question is inside the crop.
	dx, dy := 0.0, 0.0
	total := sn.W + max(margin[1], 0) + max(margin[3], 0)
	bottom := false
	switch prop {
	case "gap":
		if changed["column-gap"] && sn.GapX > 0 {
			dx = max(0, sn.GapX-snapCropW/2+30)
		}
		if changed["row-gap"] && sn.GapY > 0 {
			dy = max(0, sn.GapY-snapCropH/2+20)
		}
	default:
		if changed[prop+"-right"] && !changed[prop+"-left"] && total > snapCropW-2*snapPad {
			dx = total - (snapCropW - 2*snapPad)
		}
		bottom = changed[prop+"-bottom"] && !changed[prop+"-top"] && !changed[prop+"-left"] && sn.H+max(margin[2], 0) > snapCropH-2*snapPad
	}
	anchor := "justify-content:flex-start"
	if bottom {
		anchor = "justify-content:flex-end"
	}

	var c strings.Builder
	fmt.Fprintf(&c, "*,*::before,*::after{animation:none!important;transition:none!important}")
	fmt.Fprintf(&c, "html{overflow:hidden!important;pointer-events:none;margin:0!important;padding:0!important;height:100vh!important;display:flex!important;flex-direction:column!important;%s!important;align-items:flex-start!important}", anchor)
	fmt.Fprintf(&c, "body{flex:none!important;display:%s!important;align-items:flex-start!important;position:relative!important;box-sizing:content-box!important;width:fit-content!important;min-width:0!important;max-width:none!important;height:auto!important;min-height:0!important;padding:0!important;border:0!important;margin:%spx %dpx %dpx %spx!important}", bodyDisplay, num(snapPad-dy), snapPad, snapPad, num(snapPad-dx))
	fmt.Fprintf(&c, "[data-agnt-shell]{display:contents!important}")
	fmt.Fprintf(&c, "[data-agnt-snap]{%s%sbox-sizing:border-box!important;flex:none!important;min-width:0!important;max-width:none!important;float:none!important;position:relative!important;inset:auto!important;transform:none!important;opacity:1!important;margin:%spx %spx %spx %spx!important;%s}",
		height, width, num(margin[0]), num(margin[1]), num(margin[2]), num(margin[3]), apply.String())
	band := func(inset, width [4]float64, colour string) {
		for i := range width {
			width[i] = max(width[i], 0)
		}
		fmt.Fprintf(&c, "body>i[data-agnt-band]{all:initial;position:absolute;pointer-events:none;box-sizing:border-box;border:0 solid %s;inset:%spx %spx %spx %spx;border-width:%spx %spx %spx %spx}",
			colour, num(inset[0]), num(inset[1]), num(inset[2]), num(inset[3]), num(width[0]), num(width[1]), num(width[2]), num(width[3]))
	}
	overlay := `<i data-agnt-band></i>`
	switch prop {
	case "padding":
		var inset [4]float64
		for i := range inset {
			inset[i] = max(margin[i], 0) + sn.Border[i]
		}
		band(inset, pad, "rgba(22,163,74,.38)")
	case "margin":
		band([4]float64{}, margin, "rgba(249,115,22,.5)")
	case "gap":
		overlay = ""
		// The gaps show the container's tint; its children cover it.
		fmt.Fprintf(&c, "[data-agnt-snap]{background:rgba(139,92,246,.45) content-box!important}[data-agnt-snap]>*{outline:1px dashed rgba(109,40,217,.7)!important}")
	}

	var b bytes.Buffer
	css := strings.ReplaceAll(sn.CSS, "</", `<\/`)
	fmt.Fprintf(&b, `<!DOCTYPE html><html%s><head><meta charset="utf-8"><title>Saved copy</title><style>%s</style><style>%s</style></head><body%s>%s%s</body></html>`,
		sn.Root.markup(), css, c.String(), sn.Body.markup(), sn.HTML, overlay)
	return b.Bytes()
}

// DiffLine is one line of a snapshot diff: Op is " ", "-" (only the usual
// element) or "+" (only this one).
type DiffLine struct {
	Op   string `json:"op"`
	Text string `json:"text"`
}

var declRe = regexp.MustCompile(`(?:^|;)\s*([a-z-]+)\s*:\s*([^;]+)`)

// spacingDecls keeps a rule's declarations about prop, or "".
func spacingDecls(r SnapshotRule, prop string) string {
	var out []string
	for _, m := range declRe.FindAllStringSubmatch(r.CSS, -1) {
		name := m[1]
		if name == prop || strings.HasPrefix(name, prop+"-") || prop == "gap" && (name == "row-gap" || name == "column-gap" || strings.HasPrefix(name, "grid-") && strings.HasSuffix(name, "gap")) {
			out = append(out, name+": "+strings.TrimSpace(m[2])+";")
		}
	}
	return strings.Join(out, " ")
}

// diffSnapshots compares what two elements are and which of their rules set
// prop. usual may be nil.
func diffSnapshots(usual, this *snapshotMeta, prop string) (tag, rules []DiffLine) {
	if usual == nil {
		tag = append(tag, DiffLine{" ", this.Tag})
	} else if usual.Tag == this.Tag {
		tag = append(tag, DiffLine{" ", this.Tag})
	} else {
		tag = append(tag, DiffLine{"-", usual.Tag}, DiffLine{"+", this.Tag})
	}
	lines := func(sn *snapshotMeta) (out []string) {
		if sn == nil {
			return nil
		}
		for _, r := range sn.Rules {
			if d := spacingDecls(r, prop); d != "" {
				out = appendOnce(out, r.Sel+" { "+d+" }")
			}
		}
		return out
	}
	u, t := lines(usual), lines(this)
	for _, l := range u {
		if !contains(t, l) {
			rules = append(rules, DiffLine{"-", l})
		}
	}
	for _, l := range t {
		op := "+"
		if usual == nil || contains(u, l) {
			op = " "
		}
		rules = append(rules, DiffLine{op, l})
	}
	return tag, rules
}

// mergeAdvice says what to change, naming the rule when one rule is the cause.
func mergeAdvice(v SpacingVersion, compared bool) string {
	var plus, minus []string
	for _, l := range v.CSS {
		switch l.Op {
		case "+":
			plus = append(plus, l.Text)
		case "-":
			minus = append(minus, l.Text)
		}
	}
	target := v.Instead
	if v.Sides != "" && v.Sides != "all sides" {
		target += " (" + v.Sides + ")"
	}
	if compared && len(plus) == 1 && len(minus) == 0 && !strings.Contains(tagText(v.Tag), "style=") {
		sel, body, _ := strings.Cut(plus[0], " { ")
		return "Remove " + strings.TrimSuffix(strings.TrimSuffix(body, " }"), ";") + " from " + sel
	}
	return "Set it to " + target
}

func tagText(lines []DiffLine) (out string) {
	for _, l := range lines {
		if l.Op != "-" {
			out += l.Text
		}
	}
	return out
}

type liveTarget struct {
	Label  string            `json:"label"`
	Values map[string]string `json:"values"`
}

type liveData struct {
	Selector string            `json:"selector"`
	Example  string            `json:"example"`
	Got      map[string]string `json:"got"`
	Value    string            `json:"value"`
	Usual    string            `json:"usual"` // "" when split
	Targets  []liveTarget      `json:"targets"`
}

// LiveCSP is the live page's policy: agnt's one script, the app in a frame.
func LiveCSP(nonce string) string {
	return "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
}

// RenderLive renders the page that shows a difference on the running app.
// frameURL answers the app's page as a content frame.
func RenderLive(s *Summary, fp, name, nonce string, frameURL func(path string) string) ([]byte, error) {
	g, v, usual := s.FindDifference(fp)
	if g == nil || usual {
		return nil, ErrNoSnapshot
	}
	d := liveData{Selector: g.Selector, Example: v.Examples[0].Sel, Got: map[string]string{}, Value: v.Value, Usual: v.Instead}
	want := map[string]string{}
	for _, c := range v.Changes {
		d.Got[c.Prop] = c.Got
		want[c.Prop] = c.Want
	}
	if !g.Split {
		d.Targets = append(d.Targets, liveTarget{v.Instead, want})
	}
	for _, o := range g.Versions {
		if o.FP == v.FP || !g.Split {
			continue
		}
		t := liveTarget{o.Value, map[string]string{}}
		for _, c := range o.Changes {
			t.Values[c.Prop] = c.Got
		}
		d.Targets = append(d.Targets, t)
	}
	path := v.Examples[0].Path
	var b bytes.Buffer
	err := liveTmpl.Execute(&b, map[string]any{"Name": name, "Nonce": nonce, "Data": d, "G": g, "V": v, "Path": path,
		"Frame": frameURL(path), "Back": ViewPath + "#d-" + fp})
	return b.Bytes(), err
}

var liveTmpl = template.Must(template.New("live").Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.G.Selector}} {{.G.Prop}} on {{.Path}}</title>
<style nonce="{{.Nonce}}">
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111827;background:#fff}
header{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;padding:10px 18px;border-bottom:1px solid #e5e7eb}
a{color:#4f46e5}h1{font-size:15px;margin:0}code{font:13px ui-monospace,Menlo,monospace}
.pick{display:flex;flex-wrap:wrap;gap:6px}
button{font:inherit;font-weight:600;padding:6px 14px;border:1px solid #c7cad1;border-radius:7px;background:#fff;color:#111827;cursor:pointer}
button[aria-pressed=true]{background:#4f46e5;border-color:#4f46e5;color:#fff}
button:focus-visible{outline:3px solid #a5b4fc;outline-offset:1px}
#said{flex:1 1 320px;margin:0}#said.done{color:#166534;font-weight:600}#said.lost{color:#b91c1c}
iframe{flex:1;width:100%;border:0}
</style></head><body>
<header><a href="{{.Back}}">All differences</a><h1><code>{{.G.Selector}}</code> {{.G.Prop}} on <code>{{.Path}}</code></h1>
<div class="pick" id="pick"><button type="button" aria-pressed="true">Now: {{.V.Value}}</button></div>
<p id="said" role="status">Loading the page…</p></header>
<iframe id="app" src="{{.Frame}}" title="{{.Path}}, running"></iframe>
<script nonce="{{.Nonce}}">
(function(){
  var d={{.Data}},frame=document.getElementById('app'),said=document.getElementById('said'),pick=document.getElementById('pick');
  var props=Object.keys(d.got),target=null,held=[],shown=null,ready=false;
  function say(text,cls){if(said.textContent!==text)said.textContent=text;said.className=cls||'';}
  function release(){held.forEach(function(h){h.set.forEach(function(s){if(s[1])h.el.style.setProperty(s[0],s[1],s[2]);else h.el.style.removeProperty(s[0]);});if(h.bare&&!h.el.getAttribute('style'))h.el.removeAttribute('style');});held=[];}
  function hold(el,values){
    var h={el:el,bare:!el.hasAttribute('style'),set:[]};
    Object.keys(values).forEach(function(p){h.set.push([p,el.style.getPropertyValue(p),el.style.getPropertyPriority(p)]);el.style.setProperty(p,values[p],'important');});
    held.push(h);
  }
  function near(a,b){return a===b||Math.abs(parseFloat(a)-parseFloat(b))<0.02;}
  function has(cs,values){return props.every(function(p){var v=cs.getPropertyValue(p);return near(v==='normal'?'0px':v,values[p]);});}
  // Each look lets go of the preview first, so what it reads is always the
  // app's own CSS: once the code is merged, the page says so.
  function look(){
    var doc,win;
    try{doc=frame.contentDocument;win=frame.contentWindow;}catch(e){say('This page left the app, so agnt cannot read it.','lost');return;}
    if(!ready||!doc||!doc.body)return;
    release();
    var all;
    try{all=Array.prototype.slice.call(doc.querySelectorAll(d.selector));}catch(e){say('agnt could not look for '+d.selector+' here.','lost');return;}
    var off=all.filter(function(el){return has(win.getComputedStyle(el),d.got);});
    if(!off.length){
      if(!all.length)say('There is no '+d.selector+' on this page now.','lost');
      else if(d.usual&&all.some(function(el){return has(win.getComputedStyle(el),d.targets[0].values);}))say('Merged in your code. No '+d.selector+' here has '+d.value+' any more.','done');
      else say('No '+d.selector+' here has '+d.value+' any more.','done');
      return;
    }
    off.forEach(function(el){
      var v={outline:'2px solid #f59e0b','outline-offset':'2px'};
      if(target)Object.keys(target.values).forEach(function(p){v[p]=target.values[p];});
      hold(el,v);
    });
    if(shown!==doc){shown=doc;var first=null;try{first=doc.querySelector(d.example);}catch(e){}
      (off.indexOf(first)>=0?first:off[0]).scrollIntoView({block:'center'});}
    var n=off.length+' of '+all.length+' here';
    say(target?'Preview: '+n+' changed from '+d.value+' to '+target.label+'. Your code is not changed.':
      n+(off.length===1?' has ':' have ')+d.value+(d.usual?'. The usual is '+d.usual+'.':'.'));
  }
  function choose(button,t){target=t;Array.prototype.forEach.call(pick.children,function(b){b.setAttribute('aria-pressed',b===button?'true':'false');});look();}
  pick.children[0].addEventListener('click',function(){choose(this,null);});
  d.targets.forEach(function(t,i){
    var b=document.createElement('button');b.type='button';b.setAttribute('aria-pressed','false');
    b.textContent=(d.usual&&i===0?'Merged: ':'Try ')+t.label;
    b.addEventListener('click',function(){choose(b,t);});pick.appendChild(b);
  });
  frame.addEventListener('load',function(){ready=true;held=[];look();});
  setInterval(look,500);
})();
</script></body></html>`))
