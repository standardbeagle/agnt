package daemon

import (
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/chromedp/cdproto/cdp"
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

// DOM.getContentQuads uses the main frame viewport, like the hit tests.
// Re-read each pass. Only geometry crosses back into the isolated world.
// Never log or persist the shadow tree, input attributes or node values.
func (p *renderPage) nativeTextRect(box renderBox) []float64 {
	// Only inspect a small native editor. An input can also have an
	// arbitrarily large light subtree inserted by page script.
	var small bool
	if p.evaluate(`(()=>{const n=renderState.element;return n instanceof HTMLInputElement &&
		n.type==='text' && !n.hasChildNodes() && n.value.length<=4096 && n.placeholder.length<=4096})()`, &small) != nil || !small {
		return nil
	}
	n, err := dom.DescribeNode().WithNodeID(p.node).WithDepth(8).WithPierce(true).Do(p.ctx)
	if err != nil || n == nil || len(n.ShadowRoots) != 1 || n.ShadowRoots[0].ShadowRootType != cdp.ShadowRootTypeUserAgent {
		return nil
	}
	var text []cdp.BackendNodeID
	remaining := 64
	complete := true
	var visit func(*cdp.Node)
	visit = func(node *cdp.Node) {
		remaining--
		if remaining < 0 || node.ChildNodeCount > int64(len(node.Children)) {
			complete = false
			return
		}
		// Blink keeps placeholder text in a separate, hidden subtree
		// even while the editor contains a value.
		if node.AttributeValue("id") == "placeholder" {
			return
		}
		if node.NodeType == cdp.NodeTypeText {
			text = append(text, node.BackendNodeID)
		}
		for _, child := range node.Children {
			visit(child)
		}
	}
	visit(n.ShadowRoots[0])
	if !complete || len(text) != 1 || text[0] == 0 {
		return nil
	}
	quads, err := dom.GetContentQuads().WithBackendNodeID(text[0]).Do(p.ctx)
	if err != nil || len(quads) != 1 || len(quads[0]) != 8 {
		return nil
	}
	q := quads[0]
	if q[0] != q[6] || q[1] != q[3] || q[2] != q[4] || q[5] != q[7] {
		return nil
	}
	return []float64{q[0] - box.HitX, q[1] - box.HitY, q[2] - q[0], q[5] - q[1]}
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
	var native []float64
	if p.nativeInput {
		native = p.nativeTextRect(box)
	}
	geometry, _ := json.Marshal(native)
	expr := fmt.Sprintf("statePaint(%s,%g,%s,%s)", keys, shotPadding(props), checks, geometry)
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
	for _, pt := range [][2]float64{{0, 0}, {1, 0}, {1, 1}, {0, 1}, {.5, .5}} {
		px, xok := hitCoordinate(x, w, pt[0])
		py, yok := hitCoordinate(y, h, pt[1])
		if !xok || !yok {
			return false
		}
		id, frame, _, err := dom.GetNodeForLocation(px, py).WithIgnorePointerEventsNone(true).Do(p.ctx)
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
