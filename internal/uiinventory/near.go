package uiinventory

import (
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// cssToken is one piece of a computed value.
type cssToken struct {
	kind byte // 'c' colour, 'n' number with unit, 'w' anything else
	text string
	num  float64
	unit string
	lab  [3]float64
	a    float64
}

var tokenRE = regexp.MustCompile(`rgba?\([^()]*\)|-?[0-9]*\.?[0-9]+(?:[a-z%]+)?|[^\s,()]+|[(),]`)
var numberRE = regexp.MustCompile(`^(-?[0-9]*\.?[0-9]+)([a-z%]*)$`)

func tokenize(v string) []cssToken {
	var out []cssToken
	for _, t := range tokenRE.FindAllString(v, -1) {
		if lab, a, ok := parseRGB(t); ok {
			out = append(out, cssToken{kind: 'c', text: t, lab: lab, a: a})
		} else if m := numberRE.FindStringSubmatch(t); m != nil {
			n, _ := strconv.ParseFloat(m[1], 64)
			out = append(out, cssToken{kind: 'n', text: t, num: n, unit: m[2]})
		} else {
			out = append(out, cssToken{kind: 'w', text: t})
		}
	}
	return out
}

// parseRGB reads the rgb()/rgba() form inventory.js writes, as CIE Lab (D65).
func parseRGB(s string) (lab [3]float64, alpha float64, ok bool) {
	body, found := strings.CutPrefix(s, "rgba(")
	if !found {
		if body, found = strings.CutPrefix(s, "rgb("); !found {
			return lab, 0, false
		}
	}
	parts := strings.Split(strings.TrimSuffix(body, ")"), ",")
	if len(parts) < 3 || len(parts) > 4 {
		return lab, 0, false
	}
	v := [4]float64{3: 1}
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil {
			return lab, 0, false
		}
		v[i] = f
	}
	lin := func(c float64) float64 {
		c /= 255
		if c <= 0.04045 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	r, g, b := lin(v[0]), lin(v[1]), lin(v[2])
	f := func(t float64) float64 {
		if t > 216.0/24389 {
			return math.Cbrt(t)
		}
		return (24389.0/27*t + 16) / 116
	}
	x := f((0.4124564*r + 0.3575761*g + 0.1804375*b) / 0.95047)
	y := f(0.2126729*r + 0.7151522*g + 0.0721750*b)
	z := f((0.0193339*r + 0.1191920*g + 0.9503041*b) / 1.08883)
	return [3]float64{116*y - 16, 500 * (x - y), 200 * (y - z)}, v[3], true
}

func colorsNear(a, b cssToken) bool {
	d := 0.0
	for i := range a.lab {
		d += (a.lab[i] - b.lab[i]) * (a.lab[i] - b.lab[i])
	}
	return math.Sqrt(d) <= NearColor && math.Abs(a.a-b.a) <= NearAlpha+1e-9
}

// expandSides undoes the CSS shorthand folding of padding and border-radius,
// so "8px" and "8px 10px" compare side by side.
func expandSides(prop string, t []cssToken) []cssToken {
	if prop != "padding" && prop != "border-radius" {
		return t
	}
	switch len(t) {
	case 1:
		return []cssToken{t[0], t[0], t[0], t[0]}
	case 2:
		return []cssToken{t[0], t[1], t[0], t[1]}
	}
	return t
}

// valuesNear reports whether two values of prop have the same form and differ
// only by colours and lengths within the thresholds.
func valuesNear(prop string, a, b []cssToken) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		x, y := a[i], b[i]
		if x.kind != y.kind {
			return false
		}
		switch x.kind {
		case 'c':
			if !colorsNear(x, y) {
				return false
			}
		case 'n':
			limit := 0.0
			switch {
			case prop == "font-weight":
				limit = NearWeight
			case prop == "font-size":
				limit = NearFontSize
			case x.unit == "px":
				limit = NearLength
			}
			if x.unit != y.unit || math.Abs(x.num-y.num) > limit+1e-9 {
				return false
			}
		default:
			if x.text != y.text {
				return false
			}
		}
	}
	return true
}

type nearInput struct {
	v      *Variant
	tokens map[string][]cssToken
}

// nearPairs finds the pairs of variants that almost match. Only resting and
// disabled styles are compared: a hover style is meant to differ a little.
func nearPairs(vs []Variant) (pairs []Near, lost int) {
	groups := map[string][]nearInput{}
	for i := range vs {
		v := &vs[i]
		if v.State != "" && v.State != "disabled" {
			continue
		}
		in := nearInput{v: v, tokens: map[string][]cssToken{}}
		for p, val := range v.Style {
			in.tokens[p] = expandSides(p, tokenize(val))
		}
		k := v.Kind + "|" + v.Sub + "|" + v.State
		groups[k] = append(groups[k], in)
	}
	for _, k := range slices.Sorted(maps.Keys(groups)) {
		g := groups[k]
		for i := range g {
			for j := i + 1; j < len(g); j++ {
				diffs := nearDiffs(g[i], g[j])
				if diffs == nil || responsivePair(g[i].v, g[j].v) {
					continue
				}
				if len(pairs) >= maxNearPairs {
					lost++
					continue
				}
				pairs = append(pairs, Near{A: g[i].v.ID, B: g[j].v.ID, Diffs: diffs})
			}
		}
	}
	return pairs, lost
}

func nearDiffs(a, b nearInput) []Diff {
	if len(a.v.Style) != len(b.v.Style) {
		return nil // one has a border, shadow or background the other lacks
	}
	var diffs []Diff
	for p, av := range a.v.Style {
		bv, ok := b.v.Style[p]
		if !ok {
			return nil
		}
		if av == bv {
			continue
		}
		if len(diffs) == NearProps || !valuesNear(p, a.tokens[p], b.tokens[p]) {
			return nil
		}
		diffs = append(diffs, Diff{Prop: p, A: av, B: bv})
	}
	slices.SortFunc(diffs, func(x, y Diff) int { return strings.Compare(x.Prop, y.Prop) })
	return diffs
}

// responsivePair: the same element drew both, at different widths. That is one
// control following a breakpoint, not two that drifted apart.
func responsivePair(a, b *Variant) bool {
	at := map[string]int{}
	for _, s := range a.Samples {
		at[s.Page+"|"+s.Selector] = bucket(s.Width)
	}
	for _, s := range b.Samples {
		if w, ok := at[s.Page+"|"+s.Selector]; ok && w != bucket(s.Width) {
			return true
		}
	}
	return false
}
