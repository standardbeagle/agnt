package daemon

import (
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/runtime"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

//go:embed designlib_findings.js
var statePaintJS string

type prerequisite struct {
	Candidate string `json:"candidate"`
	Reason    string `json:"reason"`
}

func (p *renderPage) stateMeasurement(s renderState, box renderBox, props map[string]string) *designlib.StateMeasurement {
	m := &designlib.StateMeasurement{Width: box.Width, Height: box.Height}
	var result struct {
		Enabled, Interactive     bool
		Ancestors, DisabledStyle json.RawMessage
		Missing                  []string
		BG, FG, ContrastReason   string
		X, Y, W, H               float64
	}
	names := []string{}
	if len(s.assignment) == 0 || s.assignment.Value(keyboardID) == "on" {
		names = slices.Sorted(maps.Keys(props))
	}
	keys, _ := json.Marshal(names)
	checks, _ := json.Marshal(append([]prerequisite{}, s.prerequisites...))
	expr := fmt.Sprintf("statePaint(%s,%g,%s)", keys, shotPadding(props), checks)
	if p.evaluate(expr, &result) != nil {
		m.ContrastReason = "paint inspection failed"
		return m
	}
	m.Interactive, m.Enabled, m.Missing = result.Interactive, result.Enabled, result.Missing
	if len(result.DisabledStyle) > 0 {
		m.DisabledStyle = fmt.Sprintf("%x", sha256.Sum256(result.DisabledStyle))
	}
	if len(result.Ancestors) > 0 {
		m.Ancestors = fmt.Sprintf("%x", sha256.Sum256(result.Ancestors))
	}
	m.TabReachable = m.Enabled && s.intent == "probe" && s.assignment.Value(keyboardID) == "on"
	if result.BG == "" {
		m.ContrastReason = result.ContrastReason
	} else if !p.clearText(box.HitX+result.X, box.HitY+result.Y, result.W, result.H) {
		m.ContrastReason = "text hit test failed"
	} else {
		m.SetContrast(result.FG, result.BG, cssNumber(props["font-size"]), cssNumber(props["font-weight"]))
		if m.Ratio == 0 {
			m.ContrastReason = "unsupported colour or font metrics"
		}
	}
	return m
}

func (p *renderPage) clearText(x, y, w, h float64) bool {
	const group = "agnt-text-hits"
	defer runtime.ReleaseObjectGroup(group).Do(p.ctx)
	left, top, right, bottom := math.Ceil(x), math.Ceil(y), math.Ceil(x+w)-1, math.Ceil(y+h)-1
	for _, pt := range [][2]float64{{left, top}, {right, top}, {right, bottom}, {left, bottom}, {x + w/2, y + h/2}} {
		id, frame, _, err := dom.GetNodeForLocation(int64(pt[0]), int64(pt[1])).WithIgnorePointerEventsNone(true).Do(p.ctx)
		if err != nil || frame != p.world.frame || id == 0 {
			return false
		}
		hit, err := dom.ResolveNode().WithBackendNodeID(id).WithExecutionContextID(p.world.id).WithObjectGroup(group).Do(p.ctx)
		if err != nil || hit == nil || hit.ObjectID == "" {
			return false
		}
		ok, exception, err := runtime.CallFunctionOn("function(){return (this.nodeType===3?this.parentElement:this)===renderState.element}").WithObjectID(hit.ObjectID).WithReturnByValue(true).Do(p.ctx)
		if err != nil || exception != nil || ok == nil || string(ok.Value) != "true" {
			return false
		}
	}
	return true
}

func missingContext(reason string) bool {
	for _, prefix := range []string{"not_rendered: needs ancestor ", "not_rendered: needs sibling ", "not_rendered: needs container "} {
		if suffix, ok := strings.CutPrefix(reason, prefix); ok && suffix != "" {
			return true
		}
	}
	return false
}
