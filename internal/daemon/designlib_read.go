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
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/page"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

func cssNumber(raw string) float64 {
	v, _ := strconv.ParseFloat(strings.TrimSuffix(raw, "px"), 64)
	return v
}

var shadowLength = regexp.MustCompile(`-?(?:[0-9]+\.)?[0-9]+px`)

type renderBox struct {
	X, Y, Width, Height                    float64
	Inside, Connected, Intersects, Clipped bool
	DocWidth, DocHeight                    float64
	Viewport                               int
}

func paddedRect(box renderBox, props map[string]string) designlib.Rect {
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
	pad += max(0, cssNumber(props["outline-width"])+cssNumber(props["outline-offset"]))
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
func ruleContext(r *css.Rule) []string {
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
	for _, q := range r.NestingSelectors {
		add(css.RuleTypeStyleRule, q)
	}
	var result []string
	for _, kind := range r.RuleTypes {
		if items := byType[kind]; len(items) > 0 {
			result = append(result, items[0])
			byType[kind] = items[1:]
		}
	}
	for _, kind := range []css.RuleType{css.RuleTypeStyleRule, css.RuleTypeScopeRule, css.RuleTypeLayerRule, css.RuleTypeSupportsRule, css.RuleTypeContainerRule, css.RuleTypeMediaRule} {
		result = append(result, byType[kind]...)
	}
	slices.Reverse(result)
	return result
}

func (p *renderPage) matched(s renderState, e *designlib.Evidence) string {
	_, _, rules, pseudos, _, _, _, _, _, _, _, _, _, _, err := css.GetMatchedStylesForNode(p.node).Do(p.ctx)
	if err != nil {
		return "matched styles unavailable"
	}
	collect := func(matches []*css.RuleMatch, pseudo string) bool {
		for _, match := range matches {
			r := match.Rule
			if r == nil || r.SelectorList == nil {
				continue
			}
			at := ruleContext(r)
			for i, text := range at {
				if strings.HasPrefix(text, "@media ") {
					text = strings.Join(strings.Fields(text), " ")
				}
				if len(text) > 200 || text != designlib.StateText(text, 200) {
					return false
				}
				at[i] = text
			}
			for _, idx := range match.MatchingSelectors {
				if idx < 0 || idx >= int64(len(r.SelectorList.Selectors)) {
					return false
				}
				sel := strings.TrimSpace(r.SelectorList.Selectors[idx].Text)
				if len(e.MatchedRules) >= designlib.MaxMatchedRules || len(at) > 64 || len(sel) > designlib.MaxSelectorLen || sel == "" || sel != designlib.StateText(sel, designlib.MaxSelectorLen) || len(pseudo) > 200 {
					return false
				}
				e.MatchedRules = append(e.MatchedRules, designlib.MatchedRule{Selector: designlib.StateText(sel, designlib.MaxSelectorLen), Index: idx, At: at, PseudoElement: designlib.StateText(pseudo, 200)})
			}
		}
		return true
	}
	if !collect(rules, "") {
		return "matched rules budget"
	}
	for _, pseudo := range pseudos {
		if !collect(pseudo.Matches, string(pseudo.PseudoType)) {
			return "matched rules budget"
		}
	}
	if s.witness.Selector != "" && confirmWitness(s, e.MatchedRules) != "" {
		// Inspector can retain authored quotes, while S1's parser removes
		// spaces around combinators. Compare both sides through CSSOM.
		raw, _ := json.Marshal(append(e.MatchedRules, s.witness))
		var canonical []designlib.MatchedRule
		if p.evaluate("renderState.canonicalRules("+string(raw)+")", &canonical) != nil || len(canonical) != len(e.MatchedRules)+1 {
			return "matched styles unavailable"
		}
		s.witness = canonical[len(e.MatchedRules)]
		e.Witness = &s.witness
		e.MatchedRules = canonical[:len(e.MatchedRules)]
	}
	return confirmWitness(s, e.MatchedRules)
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

func (p *renderPage) read(s renderState, e *designlib.Evidence) []byte {
	var box renderBox
	if p.evaluate("renderState.geometry()", &box) != nil || !box.Connected {
		e.Render = "not_rendered: example unavailable"
		return nil
	}
	e.Env.ViewportW = box.Viewport
	if box.Width <= 0 || box.Height <= 0 || !box.Intersects && box.Inside {
		e.Render = "not_rendered: not visible"
		return nil
	}
	if !box.Inside {
		e.Diagnostics = append(e.Diagnostics, "impure: container resize")
	}
	if box.Clipped && box.Inside {
		e.Render = "not_rendered: clipped by frame"
		return nil
	}
	if why := p.matched(s, e); why != "" {
		e.Render = "not_rendered: " + designlib.StateText(why, 200)
		return nil
	}
	props, err := trackedStyles(p.ctx, p.node)
	if err != nil {
		e.Render = "not_rendered: " + err.Error()
		return nil
	}
	e.Longhands = props
	if props["visibility"] == "hidden" || props["visibility"] == "collapse" {
		e.Render = "not_rendered: not visible"
		return nil
	}
	rect := paddedRect(box, e.Longhands)
	if rect.W <= 0 || rect.H <= 0 || rect.W > 10000 || rect.H > 10000 || rect.W*rect.H > designlib.MaxStatePixels || rect.X < -1000000 || rect.Y < -1000000 || rect.X > 1000000 || rect.Y > 1000000 {
		e.Render = "not_rendered: shot budget"
		return nil
	}
	e.PadRect = rect
	clip := &page.Viewport{X: float64(rect.X), Y: float64(rect.Y), Width: float64(rect.W), Height: float64(rect.H), Scale: 1}
	shot := page.CaptureScreenshot().WithFormat(page.CaptureScreenshotFormatPng).WithCaptureBeyondViewport(true).WithClip(clip)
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
