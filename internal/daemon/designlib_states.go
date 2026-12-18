package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"sync"

	protocol "github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

const maxStatesResultBytes = 2 << 20

// A visitor owns a single serial crawl. Keep its rule index separate from
// the project store, which can include observations from earlier crawls.
type stateCrawl struct {
	rules    designlib.StateRuleIndex
	notesCut int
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

func (v *designVisitor) configureStates(ctx context.Context, d *Daemon, project string) {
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
}

// Start listening before each navigation, with CSS enabled for the session.
type stateSheets struct {
	mu      sync.Mutex
	cut     int
	headers map[css.StyleSheetID]*css.StyleSheetHeader
}

func listenStateSheets(ctx context.Context) *stateSheets {
	h := &stateSheets{headers: make(map[css.StyleSheetID]*css.StyleSheetHeader)}
	cdp.ListenTarget(ctx, func(event any) {
		switch e := event.(type) {
		case *css.EventStyleSheetAdded:
			if e.Header != nil && !e.Header.IsInline && e.Header.SourceURL != "" {
				h.mu.Lock()
				if len(h.headers) < 500 || h.headers[e.Header.StyleSheetID] != nil {
					h.headers[e.Header.StyleSheetID] = e.Header
				} else {
					h.cut++
				}
				h.mu.Unlock()
			}
		case *css.EventStyleSheetRemoved:
			h.mu.Lock()
			delete(h.headers, e.StyleSheetID)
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
 function sheet(s) {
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
     if (r.styleSheet) sheet(r.styleSheet);
     else if (!['CSSLayerStatementRule','CSSImportRule'].includes(r.constructor.name)) break;
   }
 }
 function visit(root) {
   for (const s of root.styleSheets) sheet(s);
   for (const s of root.adoptedStyleSheets || []) sheet(s);
   for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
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

// replaceSync discards imports. Follow only URLs with a header in this frame.
var stateImport = regexp.MustCompile(`(?i)@import\s*(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s);]+))`)

func (v *designVisitor) sheetTexts(ctx context.Context, h *stateSheets, world stateWorld, path string) map[string]string {
	var lookup struct {
		URLs []string
		Cut  int
	}
	texts := map[string]string{}
	if err := cdp.Run(ctx, world.evaluate(unreadStateSheets, &lookup)); err != nil {
		v.stateNote(path, err)
		return texts
	}
	h.mu.Lock()
	cut := h.cut
	h.mu.Unlock()
	if cut > 0 || lookup.Cut > 0 {
		v.stateNote(path, fmt.Errorf("omitted %d stylesheet headers and %d URLs", cut, lookup.Cut))
	}
	if len(lookup.URLs) == 0 {
		return texts
	}
	err := cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		byURL := map[string]*css.StyleSheetHeader{}
		h.mu.Lock()
		for _, header := range h.headers {
			if header.FrameID == world.frame && !header.LoadingFailed {
				byURL[header.SourceURL] = header
			}
		}
		h.mu.Unlock()
		remaining := 4 << 20
		omitted := 0
		for len(lookup.URLs) > 0 {
			href := lookup.URLs[0]
			lookup.URLs = lookup.URLs[1:]
			header := byURL[href]
			delete(byURL, href)
			if header == nil {
				continue
			}
			if header.Length > float64(remaining) {
				omitted++
				continue
			}
			text, err := css.GetStyleSheetText(header.StyleSheetID).Do(ctx)
			if err != nil {
				v.stateNote(path, err)
				continue
			}
			if len(text) <= remaining {
				texts[href] = text
				remaining -= len(text)
				if base, err := url.Parse(href); err == nil {
					for _, m := range stateImport.FindAllStringSubmatch(text, -1) {
						if child, err := base.Parse(m[1] + m[2] + m[3]); err == nil && byURL[child.String()] != nil {
							lookup.URLs = append(lookup.URLs, child.String())
						}
					}
				}
			} else {
				omitted++
			}
		}
		if omitted > 0 {
			v.stateNote(path, fmt.Errorf("stylesheet text budget omitted %d sheets", omitted))
		}
		return nil
	}))
	v.stateNote(path, err)
	return texts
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
		if c.Sel == "" {
			continue
		}
		key := [2]string{c.Family, c.FP}
		item := seen[key]
		if item == nil {
			item = &variant{Family: c.Family, FP: c.FP}
			seen[key] = item
			variants = append(variants, item)
		}
		item.Examples = append(item.Examples, c.Sel)
	}
	state, ok := stateCrawls.Load(v)
	if !ok {
		return nil
	} // The crawl was cancelled.
	rules := state.(*stateCrawl).rules
	remaining := max(0, designlib.MaxStateRules-v.indexedRules)
	var world stateWorld
	if err := cdp.Run(ctx, cdp.ActionFunc(world.create)); err != nil {
		v.stateNote(obs.URL, err)
		return nil
	}
	opts, err := json.Marshal(map[string]any{
		"variants": variants, "maxRules": remaining,
		"knownRules": slices.Collect(maps.Keys(rules)),
		"texts":      v.sheetTexts(ctx, headers, world, obs.URL),
	})
	if err != nil {
		v.stateNote(obs.URL, err)
		return nil
	}
	script := "(function(){\n" + designlib.StatesJS() + "\nreturn window.__agnt_cssstates.extract(" + string(opts) + ");})()"
	// Charge only new rules, even when the returned page cannot be stored.
	charged := 0
	v.indexedRules += remaining
	defer func() { v.indexedRules -= remaining - charged }()
	var raw []byte
	if err := cdp.Run(ctx, world.evaluate(script, &raw)); err != nil {
		v.stateNote(obs.URL, err)
		return nil
	}
	// Account for the walk before applying storage limits. Even an
	// oversized page can identify shared sheets for the next route.
	var report struct {
		Spent    int
		RuleKeys []string
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		v.stateNote(obs.URL, err)
		return nil
	}
	charged = min(remaining, max(0, report.Spent))
	newKeys := designlib.StateRuleIndex{}
	for _, key := range report.RuleKeys {
		if !rules[key] {
			newKeys[key] = true
		}
	}
	if len(report.RuleKeys) > designlib.MaxStateRules || len(newKeys) != charged {
		v.stateNote(obs.URL, fmt.Errorf("inconsistent CSS rule budget (%d new keys, %d charged)", len(newKeys), charged))
		return nil
	}
	maps.Copy(rules, newKeys)
	if len(raw) > maxStatesResultBytes {
		v.stateNote(obs.URL, fmt.Errorf("omitted CSS state result (%d bytes, limit %d)", len(raw), maxStatesResultBytes))
		return nil
	}
	p, err := designlib.ParseStatesPage(raw)
	if err != nil {
		v.stateNote(obs.URL, err)
		return nil
	}
	if len(p.RuleKeys) != p.Counts["rules"] || p.Counts["ruleKeysCut"] > 0 {
		v.stateNote(obs.URL, fmt.Errorf("inconsistent CSS rule index (%d keys, %d rules)", len(p.RuleKeys), p.Counts["rules"]))
		return nil
	}
	return p
}
