package daemon

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"math"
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
	Inside, Connected, Intersects, Clipped             bool
	DocWidth, DocHeight                                float64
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
	x, y := max(0, math.Floor(box.X-pad)), max(0, math.Floor(box.Y-pad))
	right, bottom := math.Ceil(box.X+box.Width+pad), math.Ceil(box.Y+box.Height+pad)
	if box.DocWidth > 0 {
		right = min(right, box.DocWidth)
	}
	if box.DocHeight > 0 {
		bottom = min(bottom, box.DocHeight)
	}
	return designlib.Rect{X: int(x), Y: int(y), W: int(right - x), H: int(bottom - y)}
}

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
	if len(out) == 0 {
		return nil, errors.New("computed style unavailable")
	}
	return out, nil
}

func styleDigest(props map[string]string) string {
	data, _ := json.Marshal(props)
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
	for _, q := range r.Media {
		add(css.RuleTypeMediaRule, "@media "+q.Text)
	}
	for _, q := range r.ContainerQueries {
		add(css.RuleTypeContainerRule, "@container "+strings.TrimSpace(q.Name+" "+strings.TrimPrefix(q.Text, q.Name+" ")))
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
		for _, kind := range r.RuleTypes {
			items := byType[kind]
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
	var quote rune
	space, escape := false, false
	for _, ch := range text {
		if !escape && quote == 0 && strings.ContainsRune(" \n\r\t\f", ch) {
			space = true
			continue
		}
		if space && out.Len() > 0 {
			out.WriteByte(' ')
		}
		space = false
		out.WriteRune(ch)
		switch {
		case escape:
			escape = false
		case ch == '\\':
			escape = true
		case quote != 0 && ch == quote:
			quote = 0
		case quote == 0 && (ch == '"' || ch == '\''):
			quote = ch
		}
	}
	return out.String()
}

func canonicalValid(rules []designlib.MatchedRule, n int) bool {
	return len(rules) == n+1 && n <= designlib.MaxMatchedRules && !slices.ContainsFunc(rules, func(r designlib.MatchedRule) bool { return !r.Valid() })
}

func (p *renderPage) matched(s renderState, e *designlib.Evidence) string {
	_, _, rules, pseudos, _, _, _, _, _, _, _, _, _, _, err := css.GetMatchedStylesForNode(p.node).Do(p.ctx)
	if err != nil {
		return "matched styles unavailable"
	}
	failure := "matched rules budget"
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
			for i, text := range at {
				text = cssWhitespace(text)
				if len(text) > 200 || text != designlib.StateText(text, 200) {
					return false
				}
				at[i] = text
			}
			for _, idx := range match.MatchingSelectors {
				if idx < 0 || idx >= int64(len(r.SelectorList.Selectors)) {
					return false
				}
				sel := cssWhitespace(r.SelectorList.Selectors[idx].Text)
				if len(e.MatchedRules) >= designlib.MaxMatchedRules || len(at) > 64 || len(sel) > designlib.MaxSelectorLen || sel == "" || sel != designlib.StateText(sel, designlib.MaxSelectorLen) || len(pseudo) > 200 {
					return false
				}
				e.MatchedRules = append(e.MatchedRules, designlib.MatchedRule{Selector: designlib.StateText(sel, designlib.MaxSelectorLen), Index: idx, At: at, PseudoElement: designlib.StateText(pseudo, 200)})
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
		if !w.SameSelector(r) {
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
func (p *renderPage) coverage(box renderBox) string {
	const group = "agnt-state-hits"
	defer runtime.ReleaseObjectGroup(group).Do(p.ctx)
	seen := map[cdp.BackendNodeID]bool{}
	for _, point := range [][2]float64{{.5, .5}, {.25, .25}, {.75, .25}, {.25, .75}, {.75, .75}} {
		x, y := box.HitX+point[0]*box.Width, box.HitY+point[1]*box.Height
		id, frame, _, err := dom.GetNodeForLocation(int64(x), int64(y)).WithIgnorePointerEventsNone(true).Do(p.ctx)
		if err != nil || id == 0 {
			return "hit test unavailable"
		}
		if frame != p.world.frame {
			return "covered by frame or overlay"
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		hit, err := dom.ResolveNode().WithBackendNodeID(id).WithExecutionContextID(p.world.id).WithObjectGroup(group).Do(p.ctx)
		if err != nil || hit == nil || hit.ObjectID == "" {
			return "hit test unavailable"
		}
		result, exception, err := runtime.CallFunctionOn("function(){return renderState.coveringSelector(this)}").WithObjectID(hit.ObjectID).WithReturnByValue(true).Do(p.ctx)
		var cover string
		if err != nil || exception != nil || result == nil || result.Type != runtime.TypeString || json.Unmarshal(result.Value, &cover) != nil {
			return "hit test unavailable"
		}
		if cover != "" {
			return "covered by " + designlib.StateText(cover, 189)
		}
	}
	return ""
}

func (p *renderPage) measure(s renderState, e *designlib.Evidence) (renderBox, string) {
	var box renderBox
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
	if why != "" {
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
	props, err := trackedStyles(p.ctx, p.node)
	if err != nil {
		return box, "not_rendered: " + err.Error()
	}
	if err := p.evaluate(fmt.Sprintf("renderState.geometry(%g)", shotPadding(props)), &box); err != nil || box.FrameUnavailable {
		return box, "not_rendered: frame unavailable"
	}
	if !box.Connected {
		return box, "not_rendered: example unavailable"
	}
	e.Env.ViewportW = box.Viewport
	if !box.Inside {
		return box, "impure: container resize"
	}
	if box.Invisible || box.Width <= 0 || box.Height <= 0 || !box.Intersects {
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
	if box.Clipped {
		return box, "not_rendered: clipped by frame or ancestor"
	}
	if why := p.coverage(box); why != "" {
		return box, "not_rendered: " + why
	}
	e.Longhands = props
	if props["visibility"] == "hidden" || props["visibility"] == "collapse" {
		return box, "not_rendered: not visible"
	}
	var motion bool
	if p.evaluate("renderState.motion()", &motion) != nil || motion {
		return box, "not_rendered: motion not suppressed"
	}
	rect := paddedRect(box, props)
	if rect.W <= 0 || rect.H <= 0 || rect.W > 10000 || rect.H > 10000 || rect.W*rect.H > designlib.MaxStatePixels || rect.X > 1000000 || rect.Y > 1000000 {
		return box, "not_rendered: shot budget"
	}
	// Check the requested extent before the document clamp too.
	pad := shotPadding(props)
	if math.Floor(box.X-pad) < box.Left || math.Floor(box.Y-pad) < box.Top || math.Ceil(box.X+box.Width+pad) > min(box.Right, box.DocWidth) || math.Ceil(box.Y+box.Height+pad) > min(box.Bottom, box.DocHeight) {
		return box, "not_rendered: incomplete padding"
	}
	e.Measurement = p.stateMeasurement(s, box, props)
	e.PadRect = rect
	return box, ""
}

func screenshot(rect designlib.Rect) *page.CaptureScreenshotParams {
	clip := &page.Viewport{X: float64(rect.X), Y: float64(rect.Y), Width: float64(rect.W), Height: float64(rect.H), Scale: 1}
	// The full clip has already been verified visible. Capturing beyond
	// the viewport can temporarily override the emulated device metrics.
	return page.CaptureScreenshot().WithFormat(page.CaptureScreenshotFormatPng).WithCaptureBeyondViewport(false).WithClip(clip)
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

// Compare the settled, unchanged example to the original capture. A
// refused base (e.g. hidden until activated) has no pixels to reproduce.
func (p *renderPage) checkBaseline(base renderSample, e *designlib.Evidence) {
	if !p.checkBaseStyle() {
		e.Render = "not_rendered: example unavailable"
		return
	}
	props, err := trackedStyles(p.ctx, p.node)
	if err != nil {
		e.Render = "not_rendered: " + err.Error()
		return
	}
	e.Longhands = props
	e.Render = "not_rendered: baseline mismatch"
	if base.sheetDigest == "" || base.sheetDigest != p.sheetDigest || p.matched(renderState{}, e) != "" || !reflect.DeepEqual(base.evidence.MatchedRules, e.MatchedRules) {
		return
	}
	if len(base.evidence.Longhands) > 0 && !reflect.DeepEqual(props, base.evidence.Longhands) {
		return
	}
	if len(base.png) == 0 {
		e.Render = "pure"
		return
	}
	var box renderBox
	rect := base.evidence.PadRect
	if p.evaluate("renderState.geometry()", &box) != nil || box.FrameUnavailable || !box.Connected || box.Transformed || box.SubjectTransform || box.HasFrame || p.coverage(box) != "" || box.Invisible || box.Clipped || !box.Intersects || paddedRect(box, props) != rect {
		return
	}
	png, err := screenshot(rect).Do(p.ctx)
	if err != nil {
		return
	}
	differs, err := designlib.PixelsDiffer(base.png, png, 8)
	if err == nil && !differs {
		e.Render = "pure"
	}
}

func (p *renderPage) read(s renderState, e *designlib.Evidence) []byte {
	before, why := p.measure(s, e)
	if why != "" {
		e.Render = why
		return nil
	}
	rect := e.PadRect
	shot := screenshot(rect)
	first, err := shot.Do(p.ctx)
	if err != nil {
		e.Render = "not_rendered: screenshot failed"
		return nil
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(first))
	if err != nil || cfg.Width != rect.W || cfg.Height != rect.H {
		e.Render = "not_rendered: screenshot dimensions"
		return nil
	}
	second, err := shot.Do(p.ctx)
	if err != nil {
		e.Render = "not_rendered: screenshot failed"
		return nil
	}
	var post designlib.Evidence
	after, why := p.measure(s, &post)
	if !reflect.DeepEqual(e.Measurement, post.Measurement) {
		e.Measurement = nil
	}
	if why != "" || after != before || e.PadRect != post.PadRect || !reflect.DeepEqual(e.MatchedRules, post.MatchedRules) || !reflect.DeepEqual(e.Longhands, post.Longhands) {
		e.Diagnostics = append(e.Diagnostics, "impure: observation changed")
		if why != "" {
			if strings.HasPrefix(why, "not_rendered: ") {
				e.Render = why
				return nil
			}
			e.Diagnostics = append(e.Diagnostics, why)
		}
	}
	diff, err := designlib.PixelsDiffer(first, second, 0)
	switch {
	case err != nil:
		e.Render = "not_rendered: screenshot failed"
		return nil
	case diff:
		e.Render = "impure: unstable pixels"
	default:
		e.Render = "pure"
	}
	return first
}
