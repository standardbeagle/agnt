package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"

	protocol "github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

const maxHeadersPerFrame = 500

// A visitor owns a single serial crawl. Keep its rule index separate from
// the project store, which can include observations from earlier crawls.
type stateCrawl struct {
	rules    designlib.StateRuleIndex
	notesCut int
	refs     int
}

var stateCrawls sync.Map // *designVisitor -> *stateCrawl

func (v *designVisitor) stateNote(path string, err error) {
	if err == nil {
		return
	}
	if len(v.stateNotes) < 20 {
		v.stateNotes = append(v.stateNotes, fmt.Sprintf("%.200s CSS states: %.300s", path, err))
		return
	}
	if state, ok := stateCrawls.Load(v); ok {
		c := state.(*stateCrawl)
		// The counter replaces the last note.
		if c.notesCut == 0 {
			c.notesCut++
		}
		c.notesCut++
		v.stateNotes[19] = fmt.Sprintf("%d additional CSS state notes omitted", c.notesCut)
	}
}

func (v *designVisitor) configureStates(ctx context.Context, d *Daemon, project string) *config.AgntConfig {
	cfg, err := d.loadExecutionConfig(ctx, project)
	v.stateNote("config", err)
	var groups [][]string
	if err == nil && cfg != nil && cfg.DesignLibrary != nil {
		groups = cfg.DesignLibrary.Exclusive
	}
	v.store.SetExclusive(groups)
	stateCrawls.Store(v, &stateCrawl{rules: designlib.StateRuleIndex{}})
	context.AfterFunc(ctx, func() { stateCrawls.Delete(v) })
	if target := v.sess.Context(); target != nil && !v.cssEnabled {
		enableCtx, cancel := context.WithTimeout(target, designNavTimeout)
		defer cancel()
		err := cdp.Run(enableCtx, css.Enable())
		v.cssEnabled = err == nil
		v.stateNote("enable CSS", err)
	}
	return cfg
}

// Start listening before each navigation, with CSS enabled for the session.
type stateSheets struct {
	mu      sync.Mutex
	cut     map[protocol.FrameID]int
	size    map[protocol.FrameID]int
	headers map[css.StyleSheetID]*css.StyleSheetHeader
}

func newStateSheets() *stateSheets {
	return &stateSheets{headers: make(map[css.StyleSheetID]*css.StyleSheetHeader), cut: map[protocol.FrameID]int{}, size: map[protocol.FrameID]int{}}
}

func (h *stateSheets) remove(id css.StyleSheetID) {
	if old := h.headers[id]; old != nil {
		h.size[old.FrameID]--
		delete(h.headers, id)
	}
}

func (h *stateSheets) add(header *css.StyleSheetHeader) {
	h.remove(header.StyleSheetID)
	if h.size[header.FrameID] >= maxHeadersPerFrame {
		h.cut[header.FrameID]++
		return
	}
	h.headers[header.StyleSheetID] = header
	h.size[header.FrameID]++
}

// Only copy headers belonging to the isolated world's frame. IDs are sorted
// before spending the byte budget so map order cannot affect the result.
func (h *stateSheets) snapshot(frame protocol.FrameID) (map[string][]*css.StyleSheetHeader, int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	byURL := map[string][]*css.StyleSheetHeader{}
	for _, id := range slices.Sorted(maps.Keys(h.headers)) {
		header := h.headers[id]
		if header.FrameID == frame && !header.LoadingFailed {
			byURL[header.SourceURL] = append(byURL[header.SourceURL], header)
		}
	}
	return byURL, h.cut[frame]
}

func listenStateSheets(ctx context.Context) *stateSheets {
	h := newStateSheets()
	cdp.ListenTarget(ctx, func(event any) {
		switch e := event.(type) {
		case *css.EventStyleSheetAdded:
			if e.Header != nil && !e.Header.IsInline && e.Header.SourceURL != "" {
				h.mu.Lock()
				h.add(e.Header)
				h.mu.Unlock()
			}
		case *css.EventStyleSheetRemoved:
			h.mu.Lock()
			h.remove(e.StyleSheetID)
			h.mu.Unlock()
		}
	})
	return h
}

// Restrict the fallback to sheets CSSOM refused, including imports and
// adopted sheets. Never pass another frame's stylesheet text to the page.
const unreadStateSheets = `(function(){
 const urls = new Set();
 let cut=0;
 function sheet(s, depth=0) {
   if (depth>64) {cut++;return;}
   let rules;
   try {rules = s.cssRules;} catch(e) {
     if (e.name === 'SecurityError' && s.href && !urls.has(s.href)) {
       if (urls.size < 200) urls.add(s.href);
       else cut++;
     }
     return;
   }
   // Imports precede style rules. Avoid a second traversal of the sheet.
   for (const r of rules) {
     if (r.styleSheet) sheet(r.styleSheet,depth+1);
     else if (!['CSSLayerStatementRule','CSSImportRule'].includes(r.constructor.name)) break;
   }
 }
 function visit(root,depth=0) {
   if (depth>64) {cut++;return;}
   for (const s of root.styleSheets) sheet(s);
   for (const s of root.adoptedStyleSheets || []) sheet(s);
   for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot,depth+1);
 }
 visit(document);
 return {urls:Array.from(urls),cut};
})()`

type stateWorld struct {
	frame protocol.FrameID
	id    runtime.ExecutionContextID
}

func (w *stateWorld) create(ctx context.Context) error {
	root, err := dom.GetDocument().Do(ctx)
	if err != nil {
		return err
	}
	id, err := dom.QuerySelector(root.NodeID, "#__devtool_content_frame").Do(ctx)
	if err != nil {
		return err
	}
	if id == 0 {
		return fmt.Errorf("missing content frame for stylesheet lookup")
	}
	frame, err := dom.DescribeNode().WithNodeID(id).Do(ctx)
	if err != nil {
		return err
	}
	if frame.FrameID == "" {
		return fmt.Errorf("content frame has no frame ID")
	}
	w.frame = frame.FrameID
	w.id, err = page.CreateIsolatedWorld(w.frame).WithWorldName("agnt-css-states").Do(ctx)
	return err
}

func (w stateWorld) evaluate(script string, result any) cdp.EvaluateAction {
	return cdp.Evaluate(script, result, func(p *runtime.EvaluateParams) *runtime.EvaluateParams {
		return p.WithContextID(w.id)
	})
}

// Match comments and ordinary strings too, so url(...) in either is ignored.
// Consume @import url(...) as one reference.
const cssQuotedRef = `"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`

const cssSpace = `(?:\s|/\*.*?\*/)*`

var sheetReference = regexp.MustCompile(`(?is)/\*.*?\*/|` + cssQuotedRef +
	`|(@import\b` + cssSpace + `)?(?:\burl\(` + cssSpace + `(` + cssQuotedRef + `|(?:\\.|[^\s()"'\\])+)` + cssSpace + `\))` +
	`|@import\b` + cssSpace + `(` + cssQuotedRef + `)`)

func resolveSheetRefs(sheetURL, pageOrigin, text string) []designlib.SheetRef {
	var refs []designlib.SheetRef
	walkSheetRefs(sheetURL, pageOrigin, text, func(ref designlib.SheetRef, _ bool) {
		refs = append(refs, ref)
	})
	return refs
}

// Stream references so a large sheet cannot fill the crawl's memory after
// the reporting cap. Imports still need to be followed beyond that cap.
func walkSheetRefs(sheetURL, pageOrigin, text string, visit func(designlib.SheetRef, bool)) {
	base, err := url.Parse(sheetURL)
	if err != nil || !base.IsAbs() {
		return
	}
	origin := crawlOrigin(pageOrigin)
	for {
		m := sheetReference.FindStringSubmatchIndex(text)
		if m == nil {
			return
		}
		match := text
		text = text[m[1]:]
		start, end := m[4], m[5]
		if start < 0 {
			start, end = m[6], m[7]
		}
		if start < 0 {
			continue
		}
		authored := match[start:end]
		if len(authored) >= 2 && (authored[0] == '"' || authored[0] == '\'') {
			authored = authored[1 : len(authored)-1]
		}
		raw := strings.TrimSpace(authored)
		if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		child, err := base.Parse(raw)
		if err != nil || child.Scheme == "data" {
			continue
		}
		resolved := child.String()
		visit(designlib.SheetRef{Sheet: sheetURL, Authored: strings.Clone(authored), Resolved: resolved, SameOrigin: origin != "" && crawlOrigin(resolved) == origin}, m[2] >= 0 || m[6] >= 0)
	}
}

var errAmbiguousSheet = errors.New("ambiguous")

// A URL is usable only if every live header agrees. A failed read must
// not turn an ambiguous sheet into a guess.
func readStateSheet(headers []*css.StyleSheetHeader, remaining *int, read func(css.StyleSheetID) (string, error)) (string, error) {
	var first string
	for i, header := range headers {
		if header.Length > float64(*remaining) {
			return "", fmt.Errorf("stylesheet text budget")
		}
		text, err := read(header.StyleSheetID)
		if err != nil {
			return "", err
		}
		if len(text) > *remaining {
			return "", fmt.Errorf("stylesheet text budget")
		}
		*remaining -= len(text)
		if i > 0 && text != first {
			return "", errAmbiguousSheet
		}
		first = text
	}
	return first, nil
}

type stateFallback struct {
	designlib.StateSheets
	omitted int
	reasons map[string]string
}

func (v *designVisitor) sheetTexts(ctx context.Context, h *stateSheets, world stateWorld, path string, sheets *stateFallback, limit int) map[string]string {
	var lookup struct {
		URLs []string
		Cut  int
	}
	texts := map[string]string{}
	if err := cdp.Run(ctx, world.evaluate(unreadStateSheets, &lookup)); err != nil {
		v.stateNote(path, err)
		return texts
	}
	byURL, cut := h.snapshot(world.frame)
	sheets.omitted = cut + lookup.Cut
	sheets.reasons = map[string]string{}
	if cut > 0 || lookup.Cut > 0 {
		v.stateNote(path, fmt.Errorf("omitted %d stylesheet headers and %d URLs", cut, lookup.Cut))
	}
	if len(lookup.URLs) == 0 {
		return texts
	}
	err := cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		remaining := 4 << 20
		queued := map[string]bool{}
		for _, u := range lookup.URLs {
			queued[u] = true
		}
		for len(lookup.URLs) > 0 {
			href := lookup.URLs[0]
			lookup.URLs = lookup.URLs[1:]
			headers := byURL[href]
			if len(headers) == 0 {
				continue
			}
			text, err := readStateSheet(headers, &remaining, func(id css.StyleSheetID) (string, error) {
				return css.GetStyleSheetText(id).Do(ctx)
			})
			if err != nil {
				v.stateNote(path, err)
				if errors.Is(err, errAmbiguousSheet) {
					sheets.reasons[href] = "ambiguous"
				}
				continue
			}
			texts[href] = text
			walkSheetRefs(href, v.base, text, func(ref designlib.SheetRef, imported bool) {
				if len(sheets.Refs) < limit {
					sheets.Refs = append(sheets.Refs, ref)
				} else {
					sheets.RefsCut++
				}
				if imported && !queued[ref.Resolved] && byURL[ref.Resolved] != nil {
					queued[ref.Resolved] = true
					lookup.URLs = append(lookup.URLs, ref.Resolved)
				}
			})
		}
		return nil
	}))
	v.stateNote(path, err)
	return texts
}

type stateReservation struct {
	before, limit int
}

func reserveStateRules(indexed *int) stateReservation {
	r := stateReservation{*indexed, max(0, designlib.MaxStateRules-*indexed)}
	*indexed += r.limit
	return r
}

func (r stateReservation) settle(indexed *int, rules designlib.StateRuleIndex, keys []string, spent int) error {
	*indexed = r.before
	seen := designlib.StateRuleIndex{}
	added := 0
	for _, key := range keys {
		if !rules[key] && !seen[key] {
			added++
		}
		seen[key] = true
	}
	if len(seen) != len(keys) || added != spent || spent > r.limit || len(keys) > designlib.MaxStateRules {
		return fmt.Errorf("inconsistent CSS rule budget (%d new keys, %d charged)", added, spent)
	}
	maps.Copy(rules, seen)
	*indexed += added
	return nil
}

func (v *designVisitor) stateFailure(path string) func(string, error) *designlib.StatesPage {
	return func(reason string, err error) *designlib.StatesPage {
		v.stateNote(path, fmt.Errorf("%s: %w", reason, err))
		return &designlib.StatesPage{Version: designlib.StatesVersion, Failure: reason}
	}
}

func (v *designVisitor) extractStates(ctx context.Context, obs designlib.PageObs, headers *stateSheets) *designlib.StatesPage {
	type variant struct {
		Family   string   `json:"family"`
		FP       string   `json:"fp"`
		Examples []string `json:"examples"`
	}
	var variants []*variant
	seen := map[[2]string]*variant{}
	for _, c := range obs.Components {
		key := [2]string{c.Family, c.FP}
		item := seen[key]
		if item == nil {
			item = &variant{Family: c.Family, FP: c.FP}
			seen[key] = item
			variants = append(variants, item)
		}
		item.Examples = append(item.Examples, c.Sel)
	}
	fail := v.stateFailure(obs.URL)
	state, ok := stateCrawls.Load(v)
	if !ok {
		return fail("crawl cancelled", context.Canceled)
	}
	crawlState := state.(*stateCrawl)
	rules := crawlState.rules
	var world stateWorld
	if err := cdp.Run(ctx, cdp.ActionFunc(world.create)); err != nil {
		return fail("world creation failed", err)
	}
	var sheets stateFallback
	texts := v.sheetTexts(ctx, headers, world, obs.URL, &sheets, designlib.MaxSheetRefs-crawlState.refs)
	opts, err := json.Marshal(map[string]any{
		"variants": variants, "maxRules": max(0, designlib.MaxStateRules-v.indexedRules),
		"knownRules": slices.Sorted(maps.Keys(rules)),
		"texts":      texts, "unreadReasons": sheets.reasons,
	})
	if err != nil {
		return fail("options failed", err)
	}
	script := "(function(){\n" + designlib.StatesJS() + "\nreturn window.__agnt_cssstates.extract(" + string(opts) + ");})()"
	p := v.evaluateStates(ctx, world, script, obs.URL, rules)
	if p.Counts == nil {
		p.Counts = map[string]int{}
	}
	p.Counts["sheetLookupCut"] += sheets.omitted
	p.Sheets.Refs, p.Sheets.RefsCut = sheets.Refs, sheets.RefsCut
	crawlState.refs += len(sheets.Refs)
	return p
}

// Keep the reservation around the actual CDP operation. An exception or an
// inconsistent report must leave the next route's allowance unchanged.
func (v *designVisitor) evaluateStates(ctx context.Context, world stateWorld, script, path string, rules designlib.StateRuleIndex) *designlib.StatesPage {
	fail := v.stateFailure(path)
	reservation := reserveStateRules(&v.indexedRules)
	settled := false
	defer func() {
		if !settled {
			v.indexedRules = reservation.before
		}
	}()
	var raw []byte
	if err := cdp.Run(ctx, world.evaluate(script, &raw)); err != nil {
		return fail("evaluate failed", err)
	}
	if len(raw) > designlib.MaxStatesBytes {
		return fail("oversize", fmt.Errorf("%d bytes", len(raw)))
	}
	var report struct {
		Spent    int
		RuleKeys []string
		Counts   map[string]int
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		return fail("accounting failed", err)
	}
	if len(report.RuleKeys) != report.Counts["rules"] {
		return fail("inconsistent budget", fmt.Errorf("%d rule keys for %d rules", len(report.RuleKeys), report.Counts["rules"]))
	}
	if err := reservation.settle(&v.indexedRules, rules, report.RuleKeys, report.Spent); err != nil {
		return fail("inconsistent budget", err)
	}
	settled = true
	p, err := designlib.ParseStatesPage(raw)
	if err != nil {
		p = fail("invalid state page", err)
		p.RuleKeys = report.RuleKeys
		p.Counts = map[string]int{"rules": len(report.RuleKeys)}
	}
	if p.Oversize > 0 {
		v.stateNote(path, fmt.Errorf("omitted CSS state result (%d bytes)", p.Oversize))
	}
	return p
}
