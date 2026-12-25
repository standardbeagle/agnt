package daemon

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"maps"
	"math"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

func cssNumber(raw string) float64 {
	v, _ := strconv.ParseFloat(strings.TrimSuffix(raw, "px"), 64)
	return v
}

var shadowLength = regexp.MustCompile(`-?(?:[0-9]+\.)?[0-9]+px`)

type renderBox struct {
	X, Y, Width, Height                                float64
	Left, Top, Right, Bottom                           float64
	FrameUnavailable, Invisible, Transformed, HasFrame bool
	WrapperScrolled, Masked                            bool
	Inside, Connected, Intersects, Clipped             bool
	DocLeft, DocTop, DocWidth, DocHeight               float64
	Viewport                                           int
	SubjectTransform                                   bool
	HitX, HitY                                         float64
}

func shotPadding(props map[string]string) float64 {
	pad := 16.0
	// Only commas at depth zero separate shadows. Computed lengths are px,
	// including zero, and colours can contain commas.
	raw := props["box-shadow"] + ","
	start, depth := 0, 0
	for i, ch := range raw {
		switch ch {
		case '(':
			depth++
		case ')':
			depth--
		case ',':
			if depth != 0 {
				continue
			}
			shadow := raw[start:i]
			start = i + 1
			if strings.Contains(shadow, "inset") {
				continue
			}
			lengths := shadowLength.FindAllString(shadow, 4)
			if len(lengths) < 2 {
				continue
			}
			extent := max(math.Abs(cssNumber(lengths[0])), math.Abs(cssNumber(lengths[1])))
			for _, n := range lengths[2:] {
				extent += cssNumber(n)
			}
			pad = max(pad, extent)
		}
	}
	if width := cssNumber(props["outline-width"]); width > 0 && props["outline-style"] != "none" {
		pad += max(0, width+cssNumber(props["outline-offset"]))
	}
	return pad
}

func paddedRect(box renderBox, props map[string]string) designlib.Rect {
	pad := shotPadding(props)
	x, y := max(math.Floor(box.DocLeft), math.Floor(box.X-pad)), max(math.Floor(box.DocTop), math.Floor(box.Y-pad))
	right, bottom := math.Ceil(box.X+box.Width+pad), math.Ceil(box.Y+box.Height+pad)
	if box.DocWidth > 0 {
		right = min(right, math.Ceil(box.DocLeft+box.DocWidth))
	}
	if box.DocHeight > 0 {
		bottom = min(bottom, math.Ceil(box.DocTop+box.DocHeight))
	}
	return designlib.Rect{X: int(x), Y: int(y), W: int(right - x), H: int(bottom - y)}
}

// scrollWidth/Height are rounded CSS pixels. Keep only subject pixels
// present in the document-clamped capture, rounding each edge separately.
func subjectRect(box renderBox, rect designlib.Rect) designlib.Rect {
	x, y := max(rect.X, int(math.Floor(box.X))), max(rect.Y, int(math.Floor(box.Y)))
	right, bottom := min(rect.X+rect.W, int(math.Ceil(box.X+box.Width))), min(rect.Y+rect.H, int(math.Ceil(box.Y+box.Height)))
	return designlib.Rect{X: x - rect.X, Y: y - rect.Y, W: right - x, H: bottom - y}
}

// A response without these cannot serve as either side of the fidelity gate.
// The list is only what the findings read, all of it long stable in Chrome:
// the digest covers every tracked name that came back, so a property that one
// side lost still differs, while a name Chrome renames must not refuse every
// state of every app.
var requiredLonghands = strings.Fields(`
background-color background-image box-shadow color cursor filter height opacity
outline-color outline-offset outline-style outline-width pointer-events transform visibility width
border-top-width border-right-width border-bottom-width border-left-width
padding-top padding-right padding-bottom padding-left
font-size font-weight line-height text-decoration-line`)

// Both sides of the fidelity check use Chrome's same computed-style API.
// Retain only a digest on each crawl observation, never a partial map.
func trackedStyles(ctx context.Context, id cdp.NodeID) (map[string]string, error) {
	props, err := css.GetComputedStyleForNode(id).Do(ctx)
	if err != nil {
		return nil, errors.New("computed style unavailable")
	}
	out := map[string]string{}
	for _, prop := range props {
		if !designlib.TrackedLonghand(prop.Name) {
			continue
		}
		if len(prop.Value) > 1024 || len(out) >= 200 {
			return nil, errors.New("longhand budget")
		}
		value := designlib.StateText(prop.Value, 1024)
		if value != strings.TrimSpace(prop.Value) {
			return nil, errors.New("computed style unavailable")
		}
		out[prop.Name] = value
	}
	if slices.ContainsFunc(requiredLonghands, func(name string) bool { return out[name] == "" }) {
		return nil, errors.New("computed style unavailable")
	}
	return out, nil
}

var baselineAttribute = regexp.MustCompile(designlib.StateAttributePattern)

// A class or state attribute can affect only a later forced state. Keep
// exact values (including presence vs empty) private and order-independent.
func baselineDigest(props map[string]string, attrs []string) string {
	if len(attrs)%2 != 0 || len(attrs) > 2048 {
		return ""
	}
	state := map[string]string{}
	left := 64 << 10
	for i := 0; i < len(attrs); i += 2 {
		name, value := attrs[i], attrs[i+1]
		if name != "class" && name != "id" && !baselineAttribute.MatchString(name) {
			continue
		}
		left -= len(name) + len(value)
		if left < 0 {
			return ""
		}
		state[name] = value
	}
	data, _ := json.Marshal([2]map[string]string{props, state})
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

// CDP returns a separate innermost-first list per grouping type, and
// ruleTypes gives the interleaving. Older Chrome can omit ruleTypes.
func ruleContext(r *css.Rule) ([]string, bool) {
	byType := map[css.RuleType][]string{}
	add := func(kind css.RuleType, s string) {
		if len(byType[kind]) <= 64 {
			byType[kind] = append(byType[kind], s)
		}
	}
	outerMedia := 0
	for _, q := range r.Media {
		switch q.Source {
		case css.MediaSourceMediaRule:
			add(css.RuleTypeMediaRule, "@media "+q.Text)
		case css.MediaSourceLinkedSheet, css.MediaSourceInlineSheet, css.MediaSourceImportRule:
			outerMedia++
		}
	}
	for _, q := range r.ContainerQueries {
		add(css.RuleTypeContainerRule, "@container "+strings.TrimSpace(q.Name+" "+strings.TrimPrefix(cssWhitespace(q.Text), q.Name+" ")))
	}
	for _, q := range r.Supports {
		add(css.RuleTypeSupportsRule, "@supports "+q.Text)
	}
	for _, q := range r.Layers {
		add(css.RuleTypeLayerRule, "@layer "+q.Text)
	}
	for _, q := range r.Scopes {
		add(css.RuleTypeScopeRule, "@scope "+q.Text)
	}
	for range r.StartingStyles {
		add(css.RuleTypeStartingStyleRule, "@starting-style")
	}
	for _, q := range r.NestingSelectors {
		add(css.RuleTypeStyleRule, q)
	}
	var result []string
	if len(r.RuleTypes) == 0 && len(byType) <= 1 {
		for _, items := range byType {
			result = items
		}
	} else {
		for i, kind := range r.RuleTypes {
			items := byType[kind]
			// Blink versions that include sheet media in ruleTypes put
			// those entries outside the actual grouping rules. Account
			// for just that trailing suffix, never a missing inner rule.
			if kind == css.RuleTypeMediaRule && len(items) == 0 && len(r.RuleTypes)-i <= outerMedia {
				if slices.ContainsFunc(r.RuleTypes[i:], func(k css.RuleType) bool { return k != css.RuleTypeMediaRule }) {
					return nil, false
				}
				break
			}
			if len(items) == 0 {
				return nil, false
			}
			result = append(result, items[0])
			byType[kind] = items[1:]
		}
		for _, items := range byType {
			if len(items) != 0 {
				return nil, false
			}
		}
	}
	slices.Reverse(result)
	return result, true
}

// Fold CSS whitespace outside literals only. Spaces inside attribute
// values and escaped spaces are significant to selector identity.
func cssWhitespace(text string) string {
	var out strings.Builder
	var quote byte
	space := false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if quote == 0 && strings.IndexByte(" \n\r\t\f", ch) >= 0 {
			space = true
			continue
		}
		if space && out.Len() > 0 {
			out.WriteByte(' ')
		}
		space = false
		out.WriteByte(ch)
		if ch == '\\' && i+1 < len(text) {
			start := i + 1
			for i+1 < len(text) && i+1-start < 6 && strings.IndexByte("0123456789abcdefABCDEF", text[i+1]) >= 0 {
				i++
			}
			if i < start || i+1 < len(text) && strings.IndexByte(" \n\r\t\f", text[i+1]) >= 0 {
				i++
				if text[i] == '\r' && i+1 < len(text) && text[i+1] == '\n' {
					i++
				}
			}
			out.WriteString(text[start : i+1])
		} else if ch == quote {
			quote = 0
		} else if quote == 0 && (ch == '"' || ch == '\'') {
			quote = ch
		}
	}
	return out.String()
}

func canonicalValid(rules []designlib.MatchedRule, n int) bool {
	return len(rules) == n+1 && n <= designlib.MaxMatchedRules && !slices.ContainsFunc(rules, func(r designlib.MatchedRule) bool { return !r.Valid() })
}

type sheetOwner struct {
	node        cdp.BackendNodeID
	url         string
	mapURL      string
	startLine   int64
	constructed bool
	// A <style> element, even one a script added, reports the page URL.
	inline bool
	// Its content when that names a source map, read once it matches.
	read         bool
	text, unread string
}

type matchedSource struct {
	At       []string         `json:"at"`
	Sheet    css.StyleSheetID `json:"sheet"`
	URL      string           `json:"url"`
	Selector string           `json:"selector"`
	Line     int64            `json:"line"`
	Column   int64            `json:"column"`
}

// Resolve each owner in the isolated world once. An imported sheet
// without an owner can only be used if its URL identifies a unique sheet.
func (p *renderPage) sourceFor(r *css.Rule) (matchedSource, sheetOwner) {
	id := r.StyleSheetID
	src := matchedSource{Sheet: id, Selector: r.SelectorList.Text, Line: -1}
	if list := r.SelectorList.Selectors; len(list) > 0 && list[0].Range != nil {
		src.Line, src.Column = list[0].Range.StartLine, list[0].Range.StartColumn
	}
	raw, _ := p.sheetOwners.Load(id)
	owner, _ := raw.(sheetOwner)
	src.URL = owner.url
	// Constructed sheets have no owner node or unique URL. Bind once
	// by full CSSOM content, refusing duplicate or unreadable sheets.
	if owner.constructed && id != p.freezeSheet && !p.boundSheets[id] {
		text, err := css.GetStyleSheetText(id).Do(p.ctx)
		if err == nil && len(text) <= maxSheetText {
			args, _ := json.Marshal([]string{string(id), text})
			var bound string
			if p.evaluate("renderState.bindAdopted(..."+string(args)+")", &bound) == nil && bound != "" {
				if bound == "freeze" {
					p.freezeSheet = id
					return src, owner
				}
				if p.boundSheets == nil {
					p.boundSheets = map[css.StyleSheetID]bool{}
				}
				p.boundSheets[id] = true
			}
		}
		if !p.boundSheets[id] {
			src.Sheet = ""
		}
	}
	if owner.node != 0 && !p.boundSheets[id] {
		node, err := dom.ResolveNode().WithBackendNodeID(owner.node).WithExecutionContextID(p.world.id).Do(p.ctx)
		if err == nil && node != nil && node.ObjectID != "" {
			defer runtime.ReleaseObject(node.ObjectID).Do(p.ctx)
			key, _ := json.Marshal(id)
			res, exception, err := runtime.CallFunctionOn("function(){renderState.bindSheet(" + string(key) + ",this);return this.localName}").WithObjectID(node.ObjectID).WithReturnByValue(true).Do(p.ctx)
			if err == nil && exception == nil {
				if p.boundSheets == nil {
					p.boundSheets = map[css.StyleSheetID]bool{}
				}
				p.boundSheets[id] = true
				if res != nil && string(res.Value) == `"style"` && !owner.inline {
					owner.inline = true
					p.sheetOwners.Store(id, owner)
				}
			}
		}
	}
	if owner.inline && !owner.read {
		// No URL serves this text, so source lookup needs it from here.
		owner.read = true
		text, err := css.GetStyleSheetText(id).Do(p.ctx)
		switch {
		case err != nil:
			owner.unread = "the <style> block could not be read"
		case strings.Contains(text, "sourceMappingURL="):
			var kept bool
			if owner.text, kept = p.keepStyle(text); !kept {
				owner.unread = styleBudgetUnread
			}
		}
		p.sheetOwners.Store(id, owner)
	}
	return src, owner
}

// Ranges are zero based and relative to the stylesheet (including
// inline style blocks). Never persist a URL's query string or credentials.
func sourceFile(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	u.User = nil
	u.RawQuery = ""
	u.Fragment = ""
	u.ForceQuery = false
	return designlib.StateText(u.String(), 512)
}

func addDeclarations(r *css.Rule, m *designlib.MatchedRule, owner sheetOwner, left *int) {
	if r.Style == nil || *left <= 0 {
		return
	}
	offset := owner.startLine
	m.SourceFile = sourceFile(owner.url)
	*left -= len(m.SourceFile)
	selector := r.SelectorList.Selectors[m.Index]
	if pos := selector.Range; pos != nil {
		m.Line = offset + pos.StartLine + 1
		// Source lookup needs the exact generated position, kept in
		// memory with the full URL until sources are resolved.
		if m.SourceFile != "" {
			m.Served = &designlib.ServedRule{URL: owner.url, MapURL: owner.mapURL, Selector: selector.Text, Line: pos.StartLine, Column: pos.StartColumn, Inline: owner.inline, Text: owner.text, Unread: owner.unread}
		}
	}
	for _, prop := range r.Style.CSSProperties {
		if *left <= 0 || len(m.Declarations) >= 32 {
			break
		}
		if prop.Range == nil || prop.Disabled || prop.Implicit || len(prop.Value) > 512 || len(prop.Name) > 100 {
			continue
		}
		d := designlib.Declaration{Property: designlib.StateText(prop.Name, 100), Value: designlib.StateText(prop.Value, 512), Line: offset + prop.Range.StartLine + 1}
		*left -= len(d.Value) + len(d.Property) + 48
		m.Declarations = append(m.Declarations, d)
		if m.Served != nil {
			m.Served.Declarations = append(m.Served.Declarations, [2]int64{prop.Range.StartLine, prop.Range.StartColumn})
		}
	}
}

// CSSOM canonicalisation round-trips rules through JSON, which drops the
// in-memory served positions. The order is unchanged.
func keepServed(to, from []designlib.MatchedRule) {
	for i := range min(len(to), len(from)) {
		to[i].Served = from[i].Served
	}
}

func (p *renderPage) matched(s renderState, e *designlib.Evidence) string {
	_, _, rules, pseudos, _, _, _, _, _, _, _, _, _, _, err := css.GetMatchedStylesForNode(p.node).Do(p.ctx)
	if err != nil {
		return "matched styles unavailable"
	}
	failure := "matched rules budget"
	var sources []matchedSource
	var sourceIndex []int
	type position struct {
		sheet        css.StyleSheetID
		line, column int64
		unlocated    string
	}
	positions := map[position]int{}
	left := 4096
	collect := func(matches []*css.RuleMatch, pseudo string) bool {
		for _, match := range matches {
			r := match.Rule
			if r == nil || r.SelectorList == nil || r.Origin == css.StyleSheetOriginInspector || r.Origin == css.StyleSheetOriginUserAgent {
				continue
			}
			at, ok := ruleContext(r)
			if !ok {
				failure = "ambiguous rule context"
				return false
			}
			local := len(at)
			// Sheet/import media enclose the
			// grouping path in S1 and must still be proved.
			for _, q := range r.Media {
				if (q.Source == css.MediaSourceLinkedSheet || q.Source == css.MediaSourceInlineSheet || q.Source == css.MediaSourceImportRule) && q.Text != "" {
					at = append([]string{"@media " + q.Text}, at...)
				}
			}
			for i, text := range at {
				text = cssWhitespace(text)
				if len(text) > 200 || text != designlib.StateText(text, 200) {
					return false
				}
				at[i] = text
			}
			if len(r.SelectorList.Text) > designlib.MaxEvidenceBytes {
				failure = "selector budget"
				return false
			}
			src, owner := p.sourceFor(r)
			if r.StyleSheetID != "" && r.StyleSheetID == p.freezeSheet {
				continue
			}
			src.At = at[len(at)-local:]
			if src.Sheet == "" {
				failure = "ambiguous rule source"
				return false
			}
			pos := position{sheet: src.Sheet, line: src.Line, column: src.Column}
			if src.Line < 0 {
				// A rule may appear in both the element and pseudo lists.
				// Without ranges only an unambiguous CSSOM path can
				// identify it. ruleSources rejects multiple candidates.
				key, _ := json.Marshal(src)
				pos.unlocated = string(key)
			}
			index, seen := positions[pos]
			if !seen {
				if len(sources) >= designlib.MaxMatchedRules {
					return false
				}
				index = len(sources)
				positions[pos] = index
				sources = append(sources, src)
			} else if prev := sources[index]; prev.Selector != src.Selector || !slices.Equal(prev.At, src.At) {
				failure = "ambiguous rule source"
				return false
			}
			for _, idx := range match.MatchingSelectors {
				if idx < 0 || idx >= int64(len(r.SelectorList.Selectors)) {
					return false
				}
				sel := cssWhitespace(r.SelectorList.Selectors[idx].Text)
				if len(sel) > designlib.MaxSelectorLen {
					failure = "selector budget"
					return false
				}
				if len(e.MatchedRules) >= designlib.MaxMatchedRules || len(at) > 64 || sel == "" || sel != designlib.StateText(sel, designlib.MaxSelectorLen) || len(pseudo) > 200 {
					return false
				}
				sourceIndex = append(sourceIndex, index)
				mr := designlib.MatchedRule{Selector: sel, Index: idx, At: at, PseudoElement: designlib.StateText(pseudo, 200)}
				addDeclarations(r, &mr, owner, &left)
				e.MatchedRules = append(e.MatchedRules, mr)
			}
		}
		return true
	}
	if !collect(rules, "") {
		return failure
	}
	for _, pseudo := range pseudos {
		if !collect(pseudo.Matches, string(pseudo.PseudoType)) {
			return failure
		}
	}
	if len(sources) > 0 {
		data, _ := json.Marshal(sources)
		var resolved []designlib.MatchedRule
		expr := "renderState.ruleSources(" + string(data) + ")"
		if p.evaluate(expr, &resolved) != nil || len(resolved) != len(sources) {
			return "ambiguous rule source"
		}
		for i, index := range sourceIndex {
			src := resolved[index]
			if src.RuleKey == "" || src.Source == "" {
				return "ambiguous rule source"
			}
			e.MatchedRules[i].RuleKey, e.MatchedRules[i].Source = src.RuleKey, src.Source
		}
	}
	if len(s.prerequisites) > 0 && confirmWitness(s, e.MatchedRules) != "" {
		for _, pr := range s.prerequisites {
			raw, _ := json.Marshal(pr.Candidate)
			var matches bool
			if p.evaluate("renderState.element.matches("+string(raw)+")", &matches) == nil && !matches {
				return strings.TrimPrefix(pr.Reason, "not_rendered: ")
			}
		}
	}
	if s.witness.Selector == "" && len(e.MatchedRules) > 0 {
		// Partners and bases need the same CSSOM spelling as their witness.
		raw, _ := json.Marshal(e.MatchedRules)
		var canonical []designlib.MatchedRule
		if p.evaluate("renderState.canonicalRules("+string(raw)+")", &canonical) != nil || len(canonical) != len(e.MatchedRules) || slices.ContainsFunc(canonical, func(r designlib.MatchedRule) bool { return !r.Valid() }) {
			return "matched styles unavailable"
		}
		keepServed(canonical, e.MatchedRules)
		e.MatchedRules = canonical
	}
	if s.witness.Selector != "" {
		// Inspector can retain authored quotes, while S1's parser removes
		// spaces around combinators. Compare both sides through CSSOM.
		raw, _ := json.Marshal(append(e.MatchedRules, s.witness))
		var canonical []designlib.MatchedRule
		if p.evaluate("renderState.canonicalRules("+string(raw)+")", &canonical) != nil || len(canonical) != len(e.MatchedRules)+1 {
			return "matched styles unavailable"
		}
		if !canonicalValid(canonical, len(e.MatchedRules)) {
			return "matched rules budget"
		}
		s.witness = canonical[len(e.MatchedRules)]
		e.CanonicalWitness = &s.witness
		keepServed(canonical, e.MatchedRules)
		e.MatchedRules = canonical[:len(e.MatchedRules)]
	}
	if why := confirmWitness(s, e.MatchedRules); why != "" {
		return why
	}
	// Check Chrome's own query-container selection against the exact
	// element whose size we changed, including after style recalculation.
	i := 0
	for _, c := range s.changes {
		if c.Kind != "container" {
			continue
		}
		q := dom.GetContainerForNode(p.node)
		if c.Anchor != "*" {
			q = q.WithContainerName(c.Anchor)
		}
		if strings.Contains(strings.ToLower(c.Name), "inline-size") {
			q = q.WithLogicalAxes(dom.LogicalAxesInline)
		} else {
			q = q.WithPhysicalAxes(dom.PhysicalAxesHorizontal)
		}
		actual, err := q.Do(p.ctx)
		if err != nil || actual == 0 {
			return "container query unmatched"
		}
		expected, err := p.nodeID(fmt.Sprintf("renderState.containers[%d]", i))
		if err != nil || actual != expected {
			return "container query unmatched"
		}
		i++
	}
	return ""
}

// Selector indices are local to a selector list. Require the same text,
// subject (including pseudo-element) and complete ordered at-rule path.
func confirmWitness(s renderState, rules []designlib.MatchedRule) string {
	w := s.witness
	container := slices.ContainsFunc(s.changes, func(c renderChange) bool { return c.Kind == "container" })
	if w.Selector == "" && !container {
		return ""
	}
	for _, r := range rules {
		if !w.SameSelector(r) || w.Source != r.Source {
			continue
		}
		if !container || slices.ContainsFunc(r.At, func(a string) bool { return strings.HasPrefix(a, "@container ") }) {
			return ""
		}
	}
	if container {
		return "container query unmatched"
	}
	return "rule not matched"
}

// Hit-test in viewport coordinates through the proxy frame. Chrome's
// inspector includes pointer-events:none overlays that elementFromPoint
// would skip. Resolve each distinct hit in the isolated world.
func hitCoordinate(start, size, fraction float64) (int64, bool) {
	lo, hi := math.Ceil(start), math.Ceil(start+size)-1
	return int64(max(lo, min(hi, math.Floor(start+size*fraction)))), lo <= hi
}

func (p *renderPage) coverage(box renderBox) string {
	const group = "agnt-state-hits"
	defer runtime.ReleaseObjectGroup(group).Do(p.ctx)
	seen := map[cdp.BackendNodeID]bool{}
	for _, point := range [][2]float64{{.5, .5}, {.25, .25}, {.75, .25}, {.25, .75}, {.75, .75}} {
		x, xok := hitCoordinate(box.HitX, box.Width, point[0])
		y, yok := hitCoordinate(box.HitY, box.Height, point[1])
		if !xok || !yok {
			return "hit test unavailable"
		}
		id, frame, node, err := dom.GetNodeForLocation(x, y).WithIgnorePointerEventsNone(true).Do(p.ctx)
		if err != nil || id == 0 {
			return "hit test unavailable"
		}
		if frame != p.world.frame {
			return "unidentified frame or overlay"
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		resolve := dom.ResolveNode().WithExecutionContextID(p.world.id).WithObjectGroup(group)
		if owner, ok := p.pseudoOwners.Load(node); ok && node != 0 {
			resolve = resolve.WithNodeID(owner.(cdp.NodeID))
		} else {
			resolve = resolve.WithBackendNodeID(id)
		}
		hit, err := resolve.Do(p.ctx)
		if err != nil || hit == nil || hit.ObjectID == "" {
			return "hit test unavailable"
		}
		result, exception, err := runtime.CallFunctionOn("function(){return renderState.coveringSelector(this)}").WithObjectID(hit.ObjectID).WithReturnByValue(true).Do(p.ctx)
		var cover struct {
			Reason, Label, Identity string
			Ancestor                bool
		}
		if err != nil || exception != nil || result == nil || result.Type != runtime.TypeObject || json.Unmarshal(result.Value, &cover) != nil {
			return "hit test unavailable"
		}
		if cover.Reason != "" {
			return cover.Reason
		}
		if box.Masked && cover.Ancestor {
			continue
		} // An empty clip exposes the backdrop.
		if cover.Label != "" {
			if cover.Identity == "" {
				return "hit test unavailable"
			}
			p.baseDigest = fmt.Sprintf("%x", sha256.Sum256([]byte(p.baseDigest+cover.Identity)))
			return "covered by " + designlib.StateText(cover.Label, 189)
		}
	}
	return ""
}

func (p *renderPage) measure(s renderState, e *designlib.Evidence) (renderBox, string) {
	var box renderBox
	if !p.sameRoute() {
		return box, "not_rendered: route changed"
	}
	if len(s.media) > 0 {
		data, _ := json.Marshal(s.media)
		var ok bool
		if p.evaluate(string(data)+".every(m=>matchMedia(m.query).matches)", &ok) != nil || !ok {
			return box, "not_rendered: media not realised"
		}
	}
	var why string
	if p.evaluate("renderState.verify()", &why) != nil {
		return box, "not_rendered: not realised state"
	}
	if why != "" && why != "not realised container size" {
		return box, "not_rendered: " + designlib.StateText(why, 200)
	}
	if len(s.assignment) == 0 && !p.checkBaseStyle() {
		return box, "not_rendered: example unavailable"
	}
	// Prove the rule and read styles even if geometry later fails.
	// A post-shot resize cannot hide lost witness proof.
	if why := p.matched(s, e); why != "" {
		return box, "not_rendered: " + designlib.StateText(why, 200)
	}
	if why != "" {
		return box, "not_rendered: " + why
	}
	props, err := trackedStyles(p.ctx, p.node)
	if len(s.assignment) == 0 {
		if err != nil || len(props) == 0 {
			return box, "not_rendered: base unreadable"
		}
		e.Longhands = props
		attrs, err := dom.GetAttributes(p.node).Do(p.ctx)
		p.baseDigest = baselineDigest(props, attrs)
		if err != nil || p.baseDigest == "" {
			return box, "not_rendered: base unreadable"
		}
		if p.baseDigest != p.baseline {
			p.badBase = true
		}
		var state struct{ Value, Reason string }
		if err := p.evaluate("renderState.startingState()", &state); err != nil || state.Value == "" {
			if state.Reason == "starting state budget" {
				return box, "not_rendered: starting state budget"
			}
			return box, "not_rendered: starting state unreadable"
		}
		// The crawl digest above is subject-only. This second, private
		// digest compares disposable contexts, including inactive anchors.
		p.baseDigest = fmt.Sprintf("%x", sha256.Sum256([]byte(p.baseDigest+state.Value)))
	} else if err != nil {
		return box, "not_rendered: " + err.Error()
	}
	if err := p.evaluate(fmt.Sprintf("renderState.geometry(%g)", shotPadding(props)), &box); err != nil || box.FrameUnavailable {
		return box, "not_rendered: frame unavailable"
	}
	if box.WrapperScrolled {
		return box, "not_rendered: wrapper scrolled"
	}
	if !box.Connected {
		return box, "not_rendered: example unavailable"
	}
	e.Env.ViewportW = box.Viewport
	if box.Invisible || box.Width <= 0 || box.Height <= 0 || props["visibility"] == "hidden" || props["visibility"] == "collapse" {
		return box, "not_rendered: not visible"
	}
	if !box.Inside {
		return box, "impure: container resize"
	}
	if !box.Intersects {
		return box, "not_rendered: not visible"
	}
	if box.HasFrame {
		return box, "not_rendered: unobserved frame"
	}
	if box.SubjectTransform {
		return box, "not_rendered: transformed subject"
	}
	if box.Transformed {
		return box, "not_rendered: transformed ancestor"
	}
	if box.Masked {
		if why := p.coverage(box); strings.HasPrefix(why, "covered by ") {
			return box, "not_rendered: " + why
		}
		// A hit test cannot distinguish an empty mask from a partial
		// clip. Compare paint inside the visible border box first.
		rect := paddedRect(box, nil)
		sub := subjectRect(box, rect)
		sub.X += rect.X
		sub.Y += rect.Y
		if sub.W > 0 && sub.H > 0 && sub.W <= 10000 && sub.H <= 10000 && sub.W*sub.H <= designlib.MaxStatePixels &&
			float64(sub.X) >= box.Left && float64(sub.Y) >= box.Top && float64(sub.X+sub.W) <= box.Right && float64(sub.Y+sub.H) <= box.Bottom {
			visible, err := screenshot(sub).Do(p.ctx)
			if err != nil {
				return box, "not_rendered: screenshot failed"
			}
			if _, reason := p.paintProof(sub, designlib.Rect{W: sub.W, H: sub.H}, visible); reason != "" {
				return box, "not_rendered: " + reason
			}
		}
	}
	if box.Clipped {
		return box, "not_rendered: clipped by frame or ancestor"
	}
	if why := p.coverage(box); why != "" {
		return box, "not_rendered: " + why
	}
	e.Longhands = props
	var motion bool
	if p.evaluate("renderState.motion()", &motion) != nil || motion {
		return box, "not_rendered: motion not suppressed"
	}
	rect := paddedRect(box, props)
	if rect.W <= 0 || rect.H <= 0 || rect.W > 10000 || rect.H > 10000 || rect.W*rect.H > designlib.MaxStatePixels || rect.X > 1000000 || rect.Y > 1000000 {
		return box, "not_rendered: shot budget"
	}
	// Outside the document nothing can paint. The remaining extent
	// must still fit the visible frame and every ancestor clip.
	// Check CSS edges before rounding the screenshot out to device pixels.
	pad := shotPadding(props)
	if max(box.DocLeft, box.X-pad) < box.Left || max(box.DocTop, box.Y-pad) < box.Top ||
		min(box.DocLeft+box.DocWidth, box.X+box.Width+pad) > box.Right ||
		min(box.DocTop+box.DocHeight, box.Y+box.Height+pad) > box.Bottom {
		return box, "not_rendered: incomplete padding"
	}
	var foreign bool
	if err := p.evaluate(fmt.Sprintf("renderState.foreignFrame(%d,%d,%d,%d)", rect.X, rect.Y, rect.W, rect.H), &foreign); err != nil || foreign {
		return box, "not_rendered: unobserved frame"
	}
	e.Measurement = p.stateMeasurement(s, box, props)
	e.Clamped = nil
	if box.X-pad < box.DocLeft {
		e.Clamped = append(e.Clamped, "left")
	}
	if box.Y-pad < box.DocTop {
		e.Clamped = append(e.Clamped, "top")
	}
	if box.X+box.Width+pad > box.DocLeft+box.DocWidth {
		e.Clamped = append(e.Clamped, "right")
	}
	if box.Y+box.Height+pad > box.DocTop+box.DocHeight {
		e.Clamped = append(e.Clamped, "bottom")
	}
	e.Subject = subjectRect(box, rect)
	if e.Subject.W <= 0 || e.Subject.H <= 0 {
		return box, "not_rendered: not visible"
	}
	e.PadRect = rect
	return box, ""
}

func screenshot(rect designlib.Rect) *page.CaptureScreenshotParams {
	// baseMetrics sets deviceScaleFactor = designlib.PreviewScale; clip.Scale
	// multiplies on top of it, so keep Scale: 1 for PreviewScale-x PNGs.
	clip := &page.Viewport{X: float64(rect.X), Y: float64(rect.Y), Width: float64(rect.W), Height: float64(rect.H), Scale: 1}
	// The full clip has already been verified visible. Capturing beyond
	// the viewport can temporarily override the emulated device metrics.
	return page.CaptureScreenshot().WithFormat(page.CaptureScreenshotFormatPng).WithCaptureBeyondViewport(false).WithClip(clip)
}

func (p *renderPage) paintProbe(rect designlib.Rect, invert bool) []byte {
	var applied bool
	err := p.evaluate(fmt.Sprintf("renderState.suppress(true,%t)", invert), &applied)
	var shot []byte
	if err == nil && applied {
		shot, err = screenshot(rect).Do(p.ctx)
	}
	if p.evaluate("renderState.suppress(false)", nil) != nil || err != nil {
		return nil
	}
	return shot
}

func (p *renderPage) paintProof(rect, subject designlib.Rect, visible []byte) ([]byte, string) {
	background := p.paintProbe(rect, false)
	changed, err := designlib.SubjectPaintChanged(visible, background, rect, subject)
	if err == nil && !changed {
		// A colour identical to the backdrop can still be opaque paint.
		// Only a successful change inside the box can prove that case.
		if inverted := p.paintProbe(rect, true); len(inverted) > 0 {
			changed, err = designlib.SubjectPaintChanged(inverted, background, rect, subject)
		}
	}
	if err != nil {
		return nil, "paint proof unavailable"
	}
	if !changed {
		return nil, "not visible"
	}
	return background, ""
}

func (p *renderPage) checkBaseStyle() bool {
	var style *designlib.Style
	if p.evaluate("renderState.baseStyle()", &style) != nil || style == nil {
		return false
	}
	if !p.style.Matches(*style) {
		p.badBase = true
	}
	return true
}

// Source and selector identity are stable across contexts. Declaration
// attribution (file, line and properties) is optional on the wire.
func sameRuleIdentity(a, b []designlib.MatchedRule) bool {
	return slices.EqualFunc(a, b, func(x, y designlib.MatchedRule) bool { return x.Source == y.Source && x.SameSelector(y) })
}

// Compare the settled, unchanged example to the original capture. A
// refused base (e.g. hidden until activated) has no pixels to reproduce.
func (p *renderPage) checkBaseline(base renderSample, e *designlib.Evidence) {
	if !base.usable() {
		e.Render = "not_rendered: baseline unavailable"
		return
	}
	// A hidden example must reproduce the original refusal, including
	// cases where only the paint comparison proves invisibility.
	shot := p.read(renderState{}, e)
	// A failed observation cannot establish a difference. Compare only
	// completed captures and affirmative changes in eligibility.
	if e.Render != "" && e.Render != "pure" && !baselineGeometry(e.Render) {
		// Unstable screenshots alone prove no difference from the
		// reference. A completed second style read can prove one.
		if e.Render == "impure: unstable pixels" && p.baseDigest != base.baseDigest {
			e.Diagnostics = append(e.Diagnostics, e.Render, "not_rendered: baseline differs: page styles")
			e.Render = "not_rendered: baseline mismatch"
		}
		return
	}
	expected := base.evidence.Render
	if len(base.png) > 0 {
		expected = "pure"
	}
	if e.Render != expected {
		if e.Render != "" && e.Render != "pure" {
			e.Diagnostics = append(e.Diagnostics, e.Render)
		}
		e.Diagnostics = append(e.Diagnostics, designlib.StateText("not_rendered: baseline differs: first capture was "+expected, 200))
		e.Render = "not_rendered: baseline mismatch"
		return
	}
	e.Render = "pure"
	if diffs := base.differences(renderSample{evidence: *e, sheetDigest: p.sheetDigest, baseDigest: p.baseDigest}); len(diffs) > 0 {
		e.Diagnostics = append(e.Diagnostics, diffs...)
		e.Render = "not_rendered: baseline mismatch"
		return
	}
	if len(base.png) > 0 {
		what := "pixels"
		diff, err := designlib.PixelsDiffer(base.png, shot, 8)
		if err == nil && !diff && len(base.background) > 0 {
			what = "background pixels"
			diff, err = designlib.PixelsDiffer(base.background, p.background, 8)
		}
		if err != nil {
			e.Render = "not_rendered: pixel comparison failed"
		} else if diff {
			e.Diagnostics = append(e.Diagnostics, "not_rendered: baseline differs: "+what)
			e.Render = "not_rendered: baseline mismatch"
		}
	}
}

// differences names each part of a second capture that is not as in the first,
// one line per part, for the evidence of a baseline mismatch. The pixels are
// compared separately.
func (base renderSample) differences(now renderSample) []string {
	var out []string
	add := func(format string, args ...any) {
		out = append(out, designlib.StateText("not_rendered: baseline differs: "+fmt.Sprintf(format, args...), 200))
	}
	was, is := base.evidence, now.evidence
	if base.baseDigest != now.baseDigest {
		add("page styles")
	}
	if base.sheetDigest != now.sheetDigest {
		add("style sheets")
	}
	if !sameRuleIdentity(was.MatchedRules, is.MatchedRules) {
		add("matched rules (%d, now %d)", len(was.MatchedRules), len(is.MatchedRules))
	}
	if !reflect.DeepEqual(was.Longhands, is.Longhands) {
		names := map[string]string{}
		maps.Copy(names, was.Longhands)
		maps.Copy(names, is.Longhands)
		var changed []string
		for _, name := range slices.Sorted(maps.Keys(names)) {
			before, had := was.Longhands[name]
			after, has := is.Longhands[name]
			if before != after || had != has {
				changed = append(changed, fmt.Sprintf("%s %q, now %q", name, before, after))
			}
		}
		add("%d properties: %s", len(changed), strings.Join(changed, "; "))
	}
	if was.PadRect != is.PadRect {
		add("captured area %+v, now %+v", was.PadRect, is.PadRect)
	}
	if was.Subject != is.Subject {
		add("element box %+v, now %+v", was.Subject, is.Subject)
	}
	return out
}

func (p *renderPage) read(s renderState, e *designlib.Evidence) []byte {
	return p.readPaint(s, e, len(s.assignment) == 0)
}

// maxPaints bounds the screenshots taken for two equal ones in a row.
const maxPaints = 4

// stablePaint shoots until two shots in a row are identical. Chrome can
// raster an antialiased edge again between two shots, more so on a busy
// machine, so only that much difference earns another shot. Any other
// change between two shots means the page is not stable.
func stablePaint(rect designlib.Rect, shoot func() ([]byte, error)) (shot []byte, stable bool, err error) {
	if shot, err = shoot(); err != nil {
		return nil, false, err
	}
	for range maxPaints - 1 {
		next, err := shoot()
		if err != nil {
			return nil, false, err
		}
		diff, err := designlib.PixelsDiffer(shot, next, 0)
		if err != nil {
			return nil, false, err
		}
		if !diff {
			return shot, true, nil
		}
		if diff, err = designlib.SurroundingsChanged(shot, next, rect, rect); err != nil || diff {
			return shot, false, err
		}
		shot = next
	}
	return shot, false, nil
}

func (p *renderPage) readPaint(s renderState, e *designlib.Evidence, recordBackground bool) []byte {
	before, why := p.measure(s, e)
	if why != "" {
		e.Render = why
		return nil
	}
	rect := e.PadRect
	first, stable, err := stablePaint(rect, func() ([]byte, error) { return screenshot(rect).Do(p.ctx) })
	if err != nil {
		e.Render = "not_rendered: screenshot failed"
		return nil
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(first))
	if err != nil || cfg.Width != rect.W*designlib.PreviewScale || cfg.Height != rect.H*designlib.PreviewScale {
		e.Render = "not_rendered: screenshot dimensions"
		return nil
	}
	background, paintReason := p.paintProof(rect, e.Subject, first)
	if paintReason != "" {
		e.Diagnostics = append(e.Diagnostics, "not_rendered: "+paintReason)
	}
	if !stable {
		e.Diagnostics = append(e.Diagnostics, "impure: unstable pixels")
	}
	var post designlib.Evidence
	start := p.baseDigest
	after, why := p.measure(s, &post)
	measurementChanged := !reflect.DeepEqual(e.Measurement, post.Measurement)
	if measurementChanged {
		e.Measurement = nil
	}
	if start != p.baseDigest || measurementChanged || why != "" || after != before || e.PadRect != post.PadRect || !sameRuleIdentity(e.MatchedRules, post.MatchedRules) || !reflect.DeepEqual(e.Longhands, post.Longhands) {
		e.Diagnostics = append(e.Diagnostics, "impure: observation changed")
		if why != "" {
			if strings.HasPrefix(why, "not_rendered: ") {
				e.Render = why
				return nil
			}
			e.Diagnostics = append(e.Diagnostics, why)
		}
	}
	e.Render = "pure"
	resolveVerdict(e)
	if err != nil || paintReason != "" {
		return nil
	}
	// The padding is a comparison area, not a subject segmentation.
	// For registered comparisons, including a focus ring that expands
	// the clip, reject independent paint changes in the shared area.
	subject := e.Subject
	subject.X += rect.X
	subject.Y += rect.Y
	if recordBackground {
		p.background, p.backgroundRect, p.baseSubject = background, rect, subject
	} else if len(p.background) > 0 && (subject == p.baseSubject || s.intent == "probe" && s.assignment.Value(keyboardID) == "on") {
		changed, err := designlib.SurroundingsChanged(p.background, background, p.backgroundRect, rect, p.baseSubject, subject)
		if err != nil {
			resolveVerdict(e, "not_rendered: background comparison failed")
			return nil
		}
		if changed {
			resolveVerdict(e, "not_rendered: surroundings changed")
			return nil
		}
	}
	return first
}
