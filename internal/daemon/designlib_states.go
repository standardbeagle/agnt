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
	"strconv"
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

const (
	maxHeadersPerFrame = 500
	maxStateHeaders    = 2000
	maxStateOptions    = 8 << 20
	maxSheetText       = 4 << 20
)

// A visitor owns a single serial crawl. Keep its rule index separate from
// the project store, which can include observations from earlier crawls.
type stateCrawl struct {
	rules                 designlib.StateRuleIndex
	headerDiscoveryFailed bool
	notesCut              int
	refs                  int
	refBytes              int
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
	v.applyStateConfig(ctx, cfg, err)
	return cfg
}
func (v *designVisitor) applyStateConfig(ctx context.Context, cfg *config.AgntConfig, err error) {
	v.stateNote("config", err)
	var groups [][]string
	if err == nil && cfg != nil && cfg.DesignLibrary != nil {
		groups = cfg.DesignLibrary.Exclusive
	}
	v.store.SetExclusive(groups)
	if target := v.sess.Context(); target != nil && !v.cssEnabled {
		enableCtx, cancel := context.WithTimeout(target, designNavTimeout)
		defer cancel()
		err := cdp.Run(enableCtx, css.Enable())
		v.cssEnabled = err == nil
		v.stateNote("enable CSS", err)
	}
	// readStates may enable CSS later, after navigation. That cannot
	// establish whether earlier stylesheet events were missed.
	stateCrawls.Store(v, &stateCrawl{rules: designlib.StateRuleIndex{}, headerDiscoveryFailed: !v.cssEnabled})
	context.AfterFunc(ctx, func() { stateCrawls.Delete(v) })
}

// Start listening before each navigation, with CSS enabled for the session.
type stateSheets struct {
	mu             sync.Mutex
	cut            map[protocol.FrameID]int
	size           map[protocol.FrameID]int
	headers        map[css.StyleSheetID]*css.StyleSheetHeader
	uncertain      map[protocol.FrameID]map[string]bool
	untracked      int
	uncertainBytes map[protocol.FrameID]int
	overflow       map[protocol.FrameID]bool
}

func newStateSheets() *stateSheets {
	return &stateSheets{
		uncertainBytes: make(map[protocol.FrameID]int),
		overflow:       make(map[protocol.FrameID]bool),
		headers:        make(map[css.StyleSheetID]*css.StyleSheetHeader),
		cut:            make(map[protocol.FrameID]int),
		size:           make(map[protocol.FrameID]int),
		uncertain:      make(map[protocol.FrameID]map[string]bool),
	}
}

func (h *stateSheets) remove(id css.StyleSheetID) {
	if old := h.headers[id]; old != nil {
		h.size[old.FrameID]--
		if h.size[old.FrameID] == 0 {
			delete(h.size, old.FrameID)
		}
		delete(h.headers, id)
	}
}

func (h *stateSheets) add(header *css.StyleSheetHeader) {
	h.remove(header.StyleSheetID)
	frame := header.FrameID
	// IDs come from CDP. Do not let malformed identifiers defeat the
	// bounds on frame keys or retained header strings.
	if len(frame) > 256 {
		h.untracked++
		return
	}
	// Reserve a counter for every admitted frame, even before any loss.
	// Never start trusting a frame after losing its earlier occurrences.
	if _, tracked := h.cut[frame]; !tracked {
		if len(h.cut) >= 2*maxStateHeaders {
			h.untracked++
			return
		}
		h.cut[frame] = 0
	}
	if len(header.StyleSheetID) > 256 || h.size[frame] >= maxHeadersPerFrame || len(h.headers) >= maxStateHeaders || len(header.SourceURL) > designlib.MaxSheetFieldBytes {
		h.cut[frame]++
		// Bound both the count and retained URL bytes independently per
		// frame. An overlong URL can never equal a retained header.
		url := header.SourceURL
		if h.overflow[frame] || len(url) > designlib.MaxSheetFieldBytes || h.uncertain[frame][url] {
			return
		}
		if len(h.uncertain[frame]) >= maxStateHeaders || h.uncertainBytes[frame]+len(url) > 16<<10 {
			h.overflow[frame] = true
			delete(h.uncertain, frame)
			return
		}
		if h.uncertain[frame] == nil {
			h.uncertain[frame] = map[string]bool{}
		}
		h.uncertain[frame][url] = true
		h.uncertainBytes[frame] += len(url)
		return
	}
	// Source maps and titles may contain arbitrarily large page strings.
	h.headers[header.StyleSheetID] = &css.StyleSheetHeader{
		StyleSheetID: header.StyleSheetID, FrameID: frame, SourceURL: header.SourceURL,
		OwnerNode: header.OwnerNode, IsInline: header.IsInline, IsConstructed: header.IsConstructed,
		Length: header.Length, LoadingFailed: header.LoadingFailed,
	}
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
		if header.FrameID == frame && !header.LoadingFailed && !header.IsInline && !header.IsConstructed && header.SourceURL != "" {
			byURL[header.SourceURL] = append(byURL[header.SourceURL], header)
		}
	}
	// A present nil entry is ambiguous, including after a retained header
	// is removed and another header for the same URL arrives.
	for href := range h.uncertain[frame] {
		byURL[href] = nil
	}
	if h.overflow[frame] {
		for href := range byURL {
			byURL[href] = nil
		}
	}
	if _, tracked := h.cut[frame]; !tracked {
		return byURL, h.untracked
	}
	return byURL, h.cut[frame]
}

// Chrome reports the built-in <details> disclosure styles as regular
// sheets. Exclude only owners whose root CDP positively identifies as UA.
// An inaccessible or closed author root still needs reconciliation.
func (w stateWorld) excludeBrowserSheets(ctx context.Context, h *stateSheets) {
	h.mu.Lock()
	var candidates []*css.StyleSheetHeader
	for _, header := range h.headers {
		if header.FrameID == w.frame && header.OwnerNode != 0 && header.SourceURL == "" && !header.IsConstructed {
			candidates = append(candidates, header)
		}
	}
	h.mu.Unlock()
	if len(candidates) == 0 {
		return
	}
	const group = "agnt-css-owners"
	defer runtime.ReleaseObjectGroup(group).Do(ctx)
	for _, header := range candidates {
		owner, err := dom.ResolveNode().WithBackendNodeID(header.OwnerNode).WithExecutionContextID(w.id).WithObjectGroup(group).Do(ctx)
		if err != nil || owner == nil || owner.ObjectID == "" {
			continue
		}
		root, exception, err := runtime.CallFunctionOn("function(){return this.getRootNode()}").WithObjectID(owner.ObjectID).WithObjectGroup(group).Do(ctx)
		if err != nil || exception != nil || root == nil || root.ObjectID == "" || root.ClassName != "ShadowRoot" {
			continue
		}
		node, err := dom.DescribeNode().WithObjectID(root.ObjectID).WithDepth(0).Do(ctx)
		if err == nil && node != nil && node.ShadowRootType == protocol.ShadowRootTypeUserAgent {
			h.mu.Lock()
			if h.headers[header.StyleSheetID] == header {
				h.remove(header.StyleSheetID)
			}
			h.mu.Unlock()
		}
	}
}

// Include every live author header, even when CSSOM never exposed its
// owner. Keep multiplicity: a visible and a closed root may use the same URL.
func (h *stateSheets) headerKeys(frame protocol.FrameID) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var keys []string
	for _, id := range slices.Sorted(maps.Keys(h.headers)) {
		header := h.headers[id]
		if header.FrameID != frame {
			continue
		}
		key := header.SourceURL
		switch {
		case header.IsConstructed:
			key = "inline:constructed"
		case header.IsInline || key == "":
			key = "inline:style"
		}
		keys = append(keys, key)
	}
	return keys
}

func listenStateSheets(ctx context.Context) *stateSheets {
	h := newStateSheets()
	cdp.ListenTarget(ctx, func(event any) {
		switch e := event.(type) {
		case *css.EventStyleSheetAdded:
			if e.Header != nil && e.Header.Origin == css.StyleSheetOriginRegular {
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
 const urls = new Set(), seen = new Set(), encoder = new TextEncoder();
 let cut=0, bytes=64;
 function sheet(s, depth=0) {
   if (s.disabled || seen.has(s)) return;
   if (depth>64) {cut++;return;}
   seen.add(s);
   let rules;
   try {rules = s.cssRules;} catch(e) {
     if (e.name === 'SecurityError' && s.href && !urls.has(s.href)) {
       if (urls.size >= 200 || s.href.length > 2048 || encoder.encode(s.href).length > 2048) {cut++;return;}
       const n=encoder.encode(JSON.stringify(s.href)).length+1;
       if (bytes+n > 262144) {cut++;return;}
       bytes+=n;
       urls.add(s.href);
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

var sheetReference = regexp.MustCompile(`(?is)/\*.*?\*/|\{|` + cssQuotedRef +
	`|(@import\b` + cssSpace + `)?(?:\burl\(` + cssSpace + `(` + cssQuotedRef + `|(?:\\[0-9a-f]{1,6}(?:\r\n|\s)?|\\.|[^\s()"'\\])+)` + cssSpace + `\))` +
	`|@import\b` + cssSpace + `(` + cssQuotedRef + `)`)

var cssEscape = regexp.MustCompile(`(?i)\\(?:[0-9a-f]{1,6}(?:\r\n|\s)?|\r\n|[\r\n\f]|.)`)

func decodeCSSURL(authored string) string {
	return cssEscape.ReplaceAllStringFunc(authored, func(s string) string {
		if strings.ContainsAny(s[1:2], "\r\n\f") {
			return "" // escaped newline in a quoted URL
		}
		if n, err := strconv.ParseUint(strings.TrimSpace(s[1:]), 16, 32); err == nil {
			if n == 0 || n > 0x10ffff || n >= 0xd800 && n <= 0xdfff {
				return "\uFFFD"
			}
			return string(rune(n))
		}
		return s[1:]
	})
}

func resolveSheetRefs(sheetURL, pageOrigin, text string) []designlib.SheetRef {
	var refs []designlib.SheetRef
	walkSheetRefs(sheetURL, pageOrigin, text, func(ref designlib.SheetRef, _ bool) {
		refs = append(refs, ref)
	})
	return refs
}

// Stream references so a large sheet cannot fill the crawl's memory after
// the reporting cap. Imports still need to be followed beyond that cap.
func walkSheetRefs(sheetURL, pageOrigin, text string, visit func(designlib.SheetRef, bool)) (cut int) {
	base, err := url.Parse(sheetURL)
	if err != nil || !base.IsAbs() {
		return 1
	}
	origin := crawlOrigin(pageOrigin)
	prelude := true
	for {
		m := sheetReference.FindStringSubmatchIndex(text)
		if m == nil {
			return
		}
		match := text
		text = text[m[1]:]
		if match[m[0]] == '{' {
			prelude = false
			continue
		}
		imported := m[2] >= 0 || m[6] >= 0
		if imported && !prelude {
			continue
		}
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
		if len(authored) > designlib.MaxSheetFieldBytes {
			cut++
			continue
		}
		raw := strings.TrimSpace(decodeCSSURL(authored))
		if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		child, err := base.Parse(raw)
		if err != nil {
			cut++
			continue
		}
		if child.Scheme == "data" {
			continue
		}
		resolved := child.String()
		visit(designlib.SheetRef{Sheet: sheetURL, Authored: strings.Clone(authored), Resolved: resolved, SameOrigin: origin != "" && crawlOrigin(resolved) == origin}, imported)
	}
}

var errAmbiguousSheet = errors.New("ambiguous")

// Retained bytes are charged once per agreed URL. CDP work includes
// duplicates, conflicting responses and failed requests.
type stateReadBudget struct {
	retain, work int
}

// Read the lowest currently eligible header ID, including imports as
// soon as their parent is known. Duplicates may interleave with other
// URLs. Only commit retained bytes and discover imports after agreement.
func readStateSheets(urls []string, byURL map[string][]*css.StyleSheetHeader, budget *stateReadBudget, read func(css.StyleSheetID) (string, error), finish func(string, string, error, func(string))) {
	type pending struct {
		href, first string
		headers     []*css.StyleSheetHeader
		index       int
	}
	seen := map[string]bool{}
	var queue []*pending
	var add func(string)
	add = func(href string) {
		if seen[href] {
			return
		}
		seen[href] = true
		headers, exists := byURL[href]
		if !exists {
			finish(href, "", errors.New("no live header"), add)
			return
		}
		if len(headers) == 0 {
			finish(href, "", errAmbiguousSheet, add)
			return
		}
		queue = append(queue, &pending{href: href, headers: headers})
	}
	for _, href := range urls {
		add(href)
	}
	for len(queue) > 0 {
		i := 0
		for j, item := range queue {
			if item.headers[item.index].StyleSheetID < queue[i].headers[queue[i].index].StyleSheetID {
				i = j
			}
		}
		item := queue[i]
		header := item.headers[item.index]
		var text string
		var err error
		if budget.work <= 0 || header.Length > float64(min(budget.retain, budget.work)) {
			err = errors.New("stylesheet text budget")
		} else {
			text, err = read(header.StyleSheetID)
			budget.work -= max(1, len(text), int(header.Length))
			if err == nil && (len(text) > budget.retain || budget.work < 0) {
				err = errors.New("stylesheet text budget")
			}
			if err == nil && item.index > 0 && text != item.first {
				err = errAmbiguousSheet
			}
		}
		item.index++
		if err == nil && item.index < len(item.headers) {
			item.first = text
			continue
		}
		queue = slices.Delete(queue, i, i+1)
		if err == nil {
			budget.retain -= len(text)
		} else {
			text = ""
		}
		finish(item.href, text, err, add)
	}
}

type stateFallback struct {
	designlib.StateSheets
	omitted  int
	reasons  map[string]string
	refBytes int
}

type stateLookup struct {
	URLs []string
	Cut  int
}

func parseStateLookup(raw []byte) (stateLookup, error) {
	var lookup stateLookup
	if len(raw) > designlib.MaxSheetRefBytes || json.Unmarshal(raw, &lookup) != nil || lookup.URLs == nil {
		return stateLookup{}, fmt.Errorf("invalid stylesheet lookup (%d bytes)", len(raw))
	}
	urls := lookup.URLs
	lookup.URLs = nil
	lookup.Cut = max(0, min(lookup.Cut, 1<<30))
	for _, href := range urls {
		if href == "" || len(href) > designlib.MaxSheetFieldBytes || len(lookup.URLs) >= designlib.MaxSheetRefs {
			lookup.Cut++
			continue
		}
		lookup.URLs = append(lookup.URLs, href)
	}
	return lookup, nil
}

func (v *designVisitor) sheetTexts(ctx context.Context, h *stateSheets, world stateWorld, path string, sheets *stateFallback, limit int) map[string]string {
	var raw []byte
	texts := map[string]string{}
	if err := cdp.Run(ctx, world.evaluate(unreadStateSheets, &raw)); err != nil {
		sheets.omitted++
		v.stateNote(path, err)
		return texts
	}
	lookup, err := parseStateLookup(raw)
	if err != nil {
		sheets.omitted++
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
	err = cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		budget := stateReadBudget{retain: maxSheetText, work: 2 * maxSheetText}
		readStateSheets(lookup.URLs, byURL, &budget, func(id css.StyleSheetID) (string, error) {
			return css.GetStyleSheetText(id).Do(ctx)
		}, func(href, text string, err error, enqueue func(string)) {
			if err != nil {
				v.stateNote(path, err)
				sheets.reasons[href] = fmt.Sprintf("%.160s", err)
				return
			}
			texts[href] = text
			sheets.RefsCut += walkSheetRefs(href, v.base, text, func(ref designlib.SheetRef, imported bool) {
				sheets.AppendRef(ref, &sheets.refBytes, limit)
				if _, exists := byURL[ref.Resolved]; imported && exists {
					enqueue(ref.Resolved)
				}
			})
		})
		return nil
	}))
	if err != nil {
		sheets.omitted++
	}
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
		if !designlib.ValidStateRuleKey(key) {
			return fmt.Errorf("invalid CSS rule key")
		}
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

type stateVariant struct {
	Family   string   `json:"family"`
	FP       string   `json:"fp"`
	Examples []string `json:"examples"`
}

// Count escaped sheet text before JSON encoding. The text and URL maps
// dominate options and encoding/json can expand one byte to six. The
// remaining fields have independent count and input-length limits.
func marshalStateOptions(options map[string]any) ([]byte, error) {
	remaining := maxStateOptions
	charge := func(s string) {
		remaining -= len(s)
		for i := 0; remaining >= 0 && i < len(s); i++ {
			switch s[i] {
			case '<', '>', '&':
				remaining -= 5
			case '"', '\\', '\n', '\r', '\t', '\b', '\f':
				remaining--
			default:
				if s[i] < 0x20 {
					remaining -= 5
				}
				if s[i] == 0xe2 && i+2 < len(s) && s[i+1] == 0x80 && (s[i+2] == 0xa8 || s[i+2] == 0xa9) {
					remaining -= 3
				}
			}
		}
	}
	for _, value := range options {
		switch v := value.(type) {
		case string:
			charge(v)
		case map[string]string:
			for k, s := range v {
				charge(k)
				charge(s)
			}
		case []*stateVariant:
			for _, item := range v {
				if item == nil {
					continue
				}
				remaining -= len(`{"family":"","fp":"","examples":[]}`)
				charge(item.Family)
				charge(item.FP)
				for _, sel := range item.Examples {
					remaining -= 2
					charge(sel)
				}
			}
		case []string:
			for _, s := range v {
				charge(s)
			}
		}
	}
	if remaining < 0 {
		return nil, fmt.Errorf("CSS state options exceed %d bytes", maxStateOptions)
	}
	raw, err := json.Marshal(options)
	if len(raw) > maxStateOptions {
		return nil, fmt.Errorf("CSS state options exceed %d bytes (%d)", maxStateOptions, len(raw))
	}
	return raw, err
}

func (v *designVisitor) extractStates(ctx context.Context, obs designlib.PageObs, headers *stateSheets) *designlib.StatesPage {
	var variants []*stateVariant
	seen := map[[2]string]*stateVariant{}
	for _, c := range obs.Components {
		key := [2]string{c.Family, c.FP}
		item := seen[key]
		if item == nil {
			item = &stateVariant{Family: c.Family, FP: c.FP}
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
	if len(rules) > designlib.MaxStateRules {
		return fail("options failed", fmt.Errorf("too many known CSS rules (%d)", len(rules)))
	}
	var world stateWorld
	if err := cdp.Run(ctx, cdp.ActionFunc(world.create)); err != nil {
		return fail("world creation failed", err)
	}
	if v.measureBaselines {
		var route string
		if err := cdp.Run(ctx, world.evaluate(settledRouteJS, &route)); err != nil || route == "" {
			return fail("route unavailable", errors.New("cannot read settled location"))
		}
		if v.settledRoutes == nil {
			v.settledRoutes = map[string]string{}
		}
		v.settledRoutes[obs.URL] = route
	}
	if err := cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		world.excludeBrowserSheets(ctx, headers)
		return ctx.Err()
	})); err != nil {
		return fail("stylesheet owner check failed", err)
	}
	sheets := stateFallback{refBytes: crawlState.refBytes}
	texts := v.sheetTexts(ctx, headers, world, obs.URL, &sheets, designlib.MaxSheetRefs-crawlState.refs)
	opts, err := marshalStateOptions(map[string]any{
		"probePrerequisites": v.measureBaselines,
		"variants":           variants, "maxRules": max(0, designlib.MaxStateRules-v.indexedRules),
		"knownRules": slices.Sorted(maps.Keys(rules)),
		"headerKeys": headers.headerKeys(world.frame),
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
	if crawlState.headerDiscoveryFailed || !v.cssEnabled {
		p.Counts["headerDiscoveryCut"]++
	}
	p.Sheets.Refs, p.Sheets.RefsCut = sheets.Refs, sheets.RefsCut
	if v.measureBaselines {
		if v.contexts != nil {
			v.countContexts(ctx, world, obs.URL, p)
		}
		v.locatePrerequisites(ctx, p, headers, world, obs.URL)
	}
	if n := boundStoredStates(p); n > 0 {
		v.stateNote(obs.URL, fmt.Errorf("enriched CSS state reading exceeds budget (%d bytes)", n))
	}
	if len(p.Sheets.Refs) > 0 {
		crawlState.refs += len(p.Sheets.Refs)
		crawlState.refBytes = sheets.refBytes
	}
	return p
}

// Go's JSON escaping, validation counters and references can grow a page
// beyond its browser size. Drop references first, then preserve accounting
// alone if the page itself cannot fit.
func boundStoredStates(p *designlib.StatesPage) int {
	raw, err := json.Marshal(p)
	if err == nil && len(raw) <= designlib.MaxStatesBytes {
		return 0
	}
	size := len(raw)
	p.Sheets.RefsCut += len(p.Sheets.Refs)
	p.Sheets.Refs = nil
	if raw, err = json.Marshal(p); err == nil && len(raw) <= designlib.MaxStatesBytes {
		return size
	}
	*p = designlib.StatesPage{Version: designlib.StatesVersion, Failure: "oversize stored page", Oversize: size,
		RuleKeys: p.RuleKeys, Counts: p.Counts, Sheets: designlib.StateSheets{RefsCut: p.Sheets.RefsCut}}
	if raw, err = json.Marshal(p); err != nil || len(raw) > designlib.MaxStatesBytes {
		if p.Counts == nil {
			p.Counts = map[string]int{}
		}
		p.Counts["ruleKeysCut"] += len(p.RuleKeys)
		p.RuleKeys = nil
	}
	return size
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
	p, err := designlib.ParseBrowserStatesPage(raw)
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

// Unmatched selectors never appear in getMatchedStylesForNode. Use the
// live CSSOM declaration and only report a line for a unique authored
// selector in an unambiguous sheet, within the same bounded read budget.
func (v *designVisitor) locatePrerequisites(ctx context.Context, p *designlib.StatesPage, h *stateSheets, world stateWorld, path string) {
	byURL, _ := h.snapshot(world.frame)
	pending := map[string][]*designlib.StateWitness{}
	var urls []string
	for _, variant := range p.Variants {
		for i := range variant.Records {
			w := &variant.Records[i].StateWitness
			if w.Requires == "" || w.Source == "" {
				continue
			}
			raw := w.Source
			w.Source = sourceFile(raw)
			if len(urls) >= 64 || w.Selector == "" || len(byURL[raw]) != 1 {
				continue
			}
			urls = append(urls, raw)
			pending[raw] = append(pending[raw], w)
		}
	}
	if len(urls) == 0 {
		return
	}
	// readStateSheets deduplicates URLs and charges the shared budget in
	// header order. Missing source text leaves the optional line unset.
	err := cdp.Run(ctx, cdp.ActionFunc(func(c context.Context) error {
		budget := stateReadBudget{retain: maxSheetText, work: maxSheetText}
		readStateSheets(urls, byURL, &budget, func(id css.StyleSheetID) (string, error) {
			return css.GetStyleSheetText(id).Do(c)
		}, func(href, text string, err error, _ func(string)) {
			if err != nil {
				v.stateNote(path, err)
				return
			}
			for _, w := range pending[href] {
				before, after, ok := strings.Cut(text, w.Selector)
				if ok && !strings.Contains(after, w.Selector) && strings.HasPrefix(strings.TrimSpace(after), "{") {
					w.Line = int64(strings.Count(before, "\n") + 1)
				}
			}
		})
		return nil
	}))
	v.stateNote(path, err)
}
