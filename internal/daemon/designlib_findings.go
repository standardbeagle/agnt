package daemon

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

type familyAudit struct {
	contexts  contextInventory
	family    *familyPlan
	check     *designRecheck
	remaining *int
	records   []designlib.Evidence
	shots     map[int][]byte
	equal     map[[2]int]bool
	current   []byte
	// Source locations of no_match witnesses, by witnessSourceKey.
	edits map[string]*designlib.SourceLocation
}

// Measure shorter assignments first so a witness's partner is available
// before its disposable context closes. Only keep one example's PNGs.
func (a *familyAudit) run(ctx context.Context, r *stateRenderer, g *designlib.StateGraph) error {
	a.contexts = r.visitor.contexts
	f := a.family
	f.coverage.Checks = &designlib.StateChecks{}
	start := len(g.Evidence)
	run := func(b Bundle, states []renderState) error {
		for _, s := range states {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			b.states = []renderState{s}
			a.current = nil
			e := r.renderBundle(ctx, b)[0]
			prior := len(a.records)
			g.Add(e)
			a.records = g.Evidence[start:]
			if len(a.records) == prior {
				for pair := range a.equal {
					if pair[1] == prior {
						delete(a.equal, pair)
					}
				}
				continue
			}
			if e.Render == "pure" && len(a.records) > 0 && a.current != nil && len(a.current) <= designlib.MaxShotBytes {
				a.shots[len(a.records)-1] = a.current
			}
		}
		return nil
	}
	for _, b := range f.examples {
		a.shots = map[int][]byte{}
		states := slices.Clone(b.states)
		slices.SortStableFunc(states, func(x, y renderState) int { return len(x.assignment) - len(y.assignment) })
		if err := run(b, states); err != nil {
			return err
		}
	}
	a.shots = nil
	a.current = nil
	a.records = nil
	return nil
}

func (a *familyAudit) find(x designlib.ExampleIdentity, assignment designlib.Assignment) int {
	return slices.IndexFunc(a.records, func(e designlib.Evidence) bool {
		return e.Example == x && e.Origin == "rendered" && slices.Equal(e.Assignment, assignment)
	})
}

func (a *familyAudit) inspect(p *renderPage, s renderState, e *designlib.Evidence, shot []byte) {
	a.current = shot
	if len(e.Assignment) == 0 || e.Measurement == nil {
		return
	}
	for i, prior := range a.records {
		if prior.Example != e.Example || prior.Render != "pure" || a.shots[i] == nil {
			continue
		}
		if len(prior.Assignment) != len(e.Assignment)-1 {
			continue
		}
		// Base against focus, in normal and in forced colors.
		focus := e.Assignment.Value(keyboardID) == "on" && prior.Assignment.Value(keyboardID) != "on" &&
			(len(e.Assignment) == 1 || e.Assignment.Value("media.forced-colors") == "active")
		var differs bool
		var err error
		if focus {
			differs, err = designlib.FocusPaintChanged(a.shots[i], shot, prior.PadRect, e.PadRect)
			e.Measurement.FocusPaintChanged = differs
		} else if prior.PadRect == e.PadRect {
			differs, err = designlib.PixelsDiffer(a.shots[i], shot, 8)
		} else {
			continue
		}
		if err != nil {
			finalizeEvidence(e, "not_rendered: pixel comparison failed")
			return
		}
		if prior.PadRect == e.PadRect {
			a.equal[[2]int{i, len(a.records)}] = !differs
		}
	}
	a.experiments(p, s, e, shot)
}

func assignmentOf(parts []designlib.StateAssignment) designlib.Assignment {
	var pairs []string
	for _, part := range parts {
		pairs = append(pairs, designlib.StatePair(part.ID, part.Value))
	}
	return designlib.NewAssignment(pairs...)
}

func (r orderedWitness) proof() designlib.MatchedRule {
	w := r.witness
	return designlib.MatchedRule{RuleKey: r.ruleKey, Selector: w.Selector, Index: w.SelectorIndex, At: w.At, PseudoElement: w.PseudoElement}
}

func (a *familyAudit) same(i, j int) bool {
	return a.equal[[2]int{i, j}] && maps.Equal(a.records[i].Longhands, a.records[j].Longhands)
}

func disabledSame(left, right map[string]string) bool {
	for _, name := range []string{"color", "background-color", "background-image", "opacity", "filter", "cursor", "text-decoration-line", "text-decoration-style", "text-decoration-color", "text-decoration-thickness"} {
		if left[name] == "" || left[name] != right[name] {
			return false
		}
	}
	return true
}

// A modifier may already be present on another example. Prefer its direct
// interaction when the modifier's measured partner and the failing state
// reproduce the same paint transition under the same newly matched rules.
// Keep the original base and intervention in the finding's evidence too.
func (a *familyAudit) contrastPair(g *designlib.StateGraph, i, j int) (int, designlib.Assignment) {
	e := a.records[j]
	if len(e.Assignment) < 2 {
		return i, e.Assignment
	}
	last := len(e.Assignment) - 1
	interaction := e.Assignment[last:]
	if !strings.HasPrefix(interaction[0], "self.pseudo.") && interaction[0] != "self.keyboard-focus=on" {
		return i, e.Assignment
	}
	for _, part := range e.Assignment[:last] {
		if !strings.HasPrefix(part, "self.class.") {
			return i, e.Assignment
		}
	}
	partner := a.find(e.Example, e.Assignment[:last])
	if partner < 0 || !g.Eligible(a.records[partner]) {
		return i, e.Assignment
	}
	samePaint := func(x, y *designlib.StateMeasurement) bool {
		return x.Foreground == y.Foreground && x.Background == y.Background && x.Threshold == y.Threshold && x.Ratio == y.Ratio
	}
	added := func(before, after designlib.Evidence) []designlib.MatchedRule {
		var rules []designlib.MatchedRule
		for _, rule := range after.MatchedRules {
			if !slices.ContainsFunc(before.MatchedRules, rule.SameSelector) {
				rules = append(rules, rule)
			}
		}
		return rules
	}
	before := a.records[partner]
	if before.Measurement.Ratio == 0 || before.Measurement.Ratio < before.Measurement.Threshold {
		return i, e.Assignment
	}
	rules := added(before, e)
	if len(rules) == 0 {
		return i, e.Assignment
	}
	for _, direct := range a.records {
		if !slices.Equal(interaction, direct.Assignment) || !g.Eligible(direct) || !samePaint(e.Measurement, direct.Measurement) {
			continue
		}
		base := a.find(direct.Example, nil)
		if base < 0 || !g.Eligible(a.records[base]) || !samePaint(before.Measurement, a.records[base].Measurement) {
			continue
		}
		if slices.EqualFunc(rules, added(a.records[base], direct), designlib.MatchedRule.SameSelector) {
			return partner, interaction
		}
	}
	return i, e.Assignment
}

func (a *familyAudit) invisibleFocus(i, j int) bool {
	b, e := a.records[i], a.records[j]
	base, m := b.Measurement, e.Measurement
	return b.Render == "pure" && e.Render == "pure" && base != nil && m != nil && base.Enabled && m.TabReachable &&
		(e.Longhands["outline-style"] == "none" || e.Longhands["outline-width"] == "0px") &&
		base.Ancestors != "" && base.Ancestors == m.Ancestors && a.same(i, j)
}

// Plain :focus can look identical to rest precisely because the rule
// suppresses the browser's keyboard ring. Prefer the specific accessibility
// finding when the same selector also matches that failed keyboard probe.
func (a *familyAudit) focusReset(j int, proof designlib.MatchedRule) bool {
	e := a.records[j]
	if len(e.Assignment) != 1 || (e.Assignment[0] != "self.pseudo.focus=on" && e.Assignment[0] != "self.keyboard-focus=on") {
		return false
	}
	i := a.find(e.Example, nil)
	k := a.find(e.Example, designlib.NewAssignment("self.keyboard-focus=on"))
	return i >= 0 && k >= 0 && a.records[k].Intent == "probe" && a.invisibleFocus(i, k) && slices.ContainsFunc(a.records[k].MatchedRules, proof.SameSelector)
}

func (a *familyAudit) findings(g *designlib.StateGraph) {
	id := a.family.id
	a.records, _ = g.FamilyEvidence(id)
	checks := a.family.coverage.Checks
	report := func(f designlib.Finding) { g.Report(id, a.records, f) }
	for j, e := range a.records {
		if !g.Eligible(e) {
			continue
		}
		m := e.Measurement
		if m.Ratio == 0 {
			checks.Undetermined++
		}
		if len(e.Assignment) == 0 {
			if m.Interactive && (m.Width < 24 || m.Height < 24) {
				report(designlib.Finding{Kind: "target_size", Message: fmt.Sprintf("Target at rest is %.1f × %.1f CSS px. Check WCAG 2.5.8 spacing and inline exceptions.", m.Width, m.Height), Evidence: []int{j}, Contract: "The original interactive border box is below 24 CSS px on at least one axis."})
			}
			continue
		}
		i := a.find(e.Example, nil)
		if i < 0 || !g.Eligible(a.records[i]) {
			continue
		}
		b := a.records[i]
		base := b.Measurement
		pair := []int{i, j}
		state := designlib.StateLabel(e.Assignment)
		if base.Ratio >= base.Threshold && base.Ratio > 0 && m.Ratio > 0 && m.Ratio < m.Threshold {
			from, assignment := a.contrastPair(g, i, j)
			evidence := pair
			if from != i {
				evidence = []int{i, from, j}
			}
			report(designlib.Finding{Kind: "contrast", Condition: designlib.StateLabel(assignment), Message: fmt.Sprintf("Text contrast in %s falls from %.2f:1 to %.2f:1 (requires %.2f:1).", designlib.StateLabel(assignment), a.records[from].Measurement.Ratio, m.Ratio, m.Threshold), Evidence: evidence, Contract: "Opaque text and known opaque background, full effective opacity, no image, filter, blend, painted pseudo overlap or obstruction at the text corners and centre. Base passes and state fails (4.50:1, or 3.00:1 for large text)."})
		}
		if base.Interactive && m.Interactive && base.Width >= 24 && base.Height >= 24 && (m.Width < 24 || m.Height < 24) {
			// Do not blame hover for a size already measured on its partner.
			if len(e.Assignment) > 1 {
				k := a.find(e.Example, e.Assignment[:len(e.Assignment)-1])
				if k >= 0 && g.Eligible(a.records[k]) {
					prev := a.records[k].Measurement
					if prev.Interactive && prev.Width == m.Width && prev.Height == m.Height {
						continue
					}
				}
			}
			if simulated, real := a.targetClasses(e); simulated {
				if real {
					continue
				}
				state = "simulated " + state
			}
			report(designlib.Finding{Kind: "target_size", Message: fmt.Sprintf("Target in %s is %.1f × %.1f CSS px. Check WCAG 2.5.8's spacing and inline exceptions.", state, m.Width, m.Height), Evidence: pair, Contract: "Interactive border box meets 24 × 24 CSS px at base and falls below it in this state."})
		}
		if e.Intent != "probe" || len(e.Assignment) != 1 {
			continue
		}
		switch e.Assignment[0] {
		case "self.keyboard-focus=on":
			if !m.TabReachable || !base.Enabled {
				continue
			}
			if a.invisibleFocus(i, j) {
				report(designlib.Finding{Kind: "no_visible_focus", Message: "No visible keyboard focus. A possible WCAG 2.4.7 failure. A script-drawn indicator or one outside the padded rect is not excluded.", Evidence: pair, Contract: "AX focusable, nonnegative tabIndex, enabled and visible. Focus and focus-visible forced together. No outline, no tracked element or intersecting ancestor changes, no stable pixel delta above 8/255."})
			}
			k := a.find(e.Example, designlib.NewAssignment("media.forced-colors=active"))
			l := a.find(e.Example, designlib.NewAssignment("media.forced-colors=active", "self.keyboard-focus=on"))
			equal, known := a.equal[[2]int{i, j}]
			if k >= 0 && l >= 0 && g.Eligible(a.records[k]) && g.Eligible(a.records[l]) && a.records[l].Measurement.TabReachable && a.records[k].Env.Media["forced-colors"] == "active" && a.records[l].Env.Media["forced-colors"] == "active" && (!maps.Equal(b.Longhands, e.Longhands) || known && !equal) && a.same(k, l) {
				report(designlib.Finding{Kind: "forced_colours", Message: "Base and keyboard focus can't be told apart in forced-colors mode (emulated).", Evidence: []int{i, j, k, l}, Contract: "Normal pair differs. With forced-colors active, the same pair has identical tracked longhands and no stable pixel change above 8/255."})
			}
		case "self.pseudo.disabled=on", "self.attr.aria-disabled==true":
			if base.Enabled && base.DisabledStyle != "" && base.DisabledStyle == m.DisabledStyle && disabledSame(b.Longhands, e.Longhands) && a.equal[[2]int{i, j}] {
				report(designlib.Finding{Kind: "disabled_looks_enabled", Evidence: pair, Message: "Disabled looks enabled (" + state + "), possibly deliberate.", Contract: "Enabled base and disabled probe have unchanged color, background, opacity, filter, cursor and text decoration, and no stable pixel change above 8/255."})
			}
		}
	}
	a.rules(report)
}

func (a *familyAudit) rules(report func(designlib.Finding)) {
	f := a.family
	type group struct {
		tested    []int
		witness   designlib.StateWitness
		reason    string
		blocked   bool
		changed   bool
		unchanged [][2]int
	}
	groups := map[string]*group{}
	unused, seen := map[string]bool{}, map[string]bool{}
	for _, r := range f.witnesses {
		w := r.witness
		if a.outsideModel(w.All) {
			report(designlib.Finding{Kind: "not_in_model", Rule: r.label, Evidence: []int{}, Message: fmt.Sprintf("%s styles a value the %s model's exhaustive binding never sets. Either the model lacks a state or the rule is left over.", r.label, f.name), Contract: "Exhaustive bindings exclude every required value, with no contradictory capture. Required values " + assignmentOf(w.All).Canonical()})
		}
		x := f.examples[r.example].example
		j := a.find(x, assignmentOf(w.All))
		if j < 0 {
			continue
		}
		e := a.records[j]
		// A modifier forced onto a different subject is not a check of
		// the relationship on an authored instance of the selector.
		if w.Requires != "" && slices.ContainsFunc(w.SubjectClasses, func(name string) bool {
			return !slices.Contains(f.variants[x].Classes, name)
		}) {
			continue
		}
		if groups[r.label] == nil {
			groups[r.label] = &group{}
		}
		gr := groups[r.label]
		reason := e.Render
		if w.Requires != "" && e.Render == "pure" && e.Measurement != nil && slices.Contains(e.Measurement.Missing, "not_rendered: "+w.Requires) {
			reason = "not_rendered: " + w.Requires
		}
		if missingContext(reason) && (w.Requires == "" || reason == "not_rendered: "+w.Requires) && len(e.Diagnostics) == 0 && (gr.reason == "" || gr.reason == reason) {
			if !slices.Contains(gr.tested, j) {
				gr.tested = append(gr.tested, j)
			}
			gr.reason = reason
			gr.witness = w
			continue
		}
		gr.blocked = true
		proof := r.proof()
		if e.Witness != nil && e.Witness.SameSelector(proof) && e.CanonicalWitness != nil {
			proof = *e.CanonicalWitness
		}
		if e.Render != "pure" || !slices.ContainsFunc(e.MatchedRules, proof.SameSelector) {
			continue
		}
		unused[r.label] = true
		for _, capture := range f.captures {
			if !slices.ContainsFunc(w.All, func(p designlib.StateAssignment) bool { return capture.Assignment.Value(p.ID) != p.Value }) {
				seen[r.label] = true
			}
		}
		i := a.find(x, assignmentOf(w.All[:len(w.All)-1]))
		if i < 0 || a.records[i].Render != "pure" || slices.ContainsFunc(a.records[i].MatchedRules, proof.SameSelector) {
			gr.changed = true
			continue
		}
		if a.focusReset(j, proof) || !maps.Equal(a.records[i].Longhands, e.Longhands) {
			gr.changed = true
		} else if equal, measured := a.equal[[2]int{i, j}]; measured {
			if equal {
				gr.unchanged = append(gr.unchanged, [2]int{i, j})
			} else {
				gr.changed = true
			}
		} else {
			gr.changed = true
		}
	}
	for label := range unused {
		if !seen[label] {
			f.coverage.Checks.UnusedHere++
		}
	}
	for _, label := range slices.Sorted(maps.Keys(groups)) {
		gr := groups[label]
		// A matched variant without a paired test cannot support a
		// selector-wide conclusion, even when a different pair is identical.
		var matched []int
		for j, e := range a.records {
			if e.Render != "pure" || !slices.ContainsFunc(e.MatchedRules, func(rule designlib.MatchedRule) bool {
				return strings.TrimSpace(strings.Join(rule.At, " ")+" "+rule.Selector) == label
			}) {
				continue
			}
			matched = append(matched, j)
			if !slices.ContainsFunc(gr.unchanged, func(pair [2]int) bool { return pair[1] == j }) {
				gr.changed = true
			}
		}
		a.declarations(label, matched, report)
		if !gr.changed {
			for _, pair := range gr.unchanged {
				report(designlib.Finding{Kind: "rule_no_effect", Rule: label, Evidence: pair[:], Message: label + " had no measured effect on any tested variant.", Contract: "Selector matches in the witness only. Removing the last state part changes neither tracked longhands nor stable pixels above 8/255."})
			}
		}
		if gr.blocked || len(gr.tested) == 0 {
			continue
		}
		tested := map[designlib.ExampleIdentity]bool{}
		for _, i := range gr.tested {
			tested[a.records[i].Example] = true
		}
		var untested designlib.Examples
		w := gr.witness
		for _, x := range f.identities {
			v := f.variants[x]
			if tested[x] || !v.Candidates[w.Candidate] || len(w.SubjectClasses) == 0 || slices.ContainsFunc(w.SubjectClasses, func(name string) bool { return !slices.Contains(v.Classes, name) }) {
				continue
			}
			untested.Add((designlib.Evidence{Example: x, Label: v.Label}).Name())
		}
		relation, selector, _ := strings.Cut(strings.TrimPrefix(gr.reason, "not_rendered: needs "), " ")
		context := "inside " + selector
		if relation == "sibling" {
			context = "next to " + selector
		}
		if relation == "container" {
			context = "in a " + selector + " container"
		}
		rendered := 0
		for _, i := range gr.tested {
			if a.records[i].Render == "pure" {
				rendered++
			}
		}
		state := designlib.StateLabel(a.records[gr.tested[0]].Assignment)
		contract := fmt.Sprintf("%d of %d checks rendered in isolation. The selector needs %s %s, missing on every tested example.", rendered, len(gr.tested), relation, selector)
		if rendered == len(gr.tested) {
			contract = fmt.Sprintf("The %s state rendered in isolation on every tested example. The selector needs %s %s, missing on every example.", state, relation, selector)
		}
		msg := "None of the tested examples matched this rule. It may be dead CSS or an untested case. " + a.contexts.describe(relation, selector)
		e := a.records[gr.tested[0]]
		next := contextNext(f.variants[e.Example], label, relation, selector)
		if untested.Count > 0 {
			msg += " Untested in that context · " + untested.String() + "."
		}
		report(designlib.Finding{Kind: "no_match", Rule: label, Declaration: designlib.StateText(strings.TrimSuffix(w.Declaration, ";"), 512), Source: designlib.StateText(w.Source, 512), Line: w.Line, Edit: a.edits[witnessSourceKey(w)], Untested: &untested, Measured: "Rule not tested " + context, Required: selector + " " + relation, Next: next, Evidence: gr.tested, Message: msg, Contract: contract})
	}
}

func (a *familyAudit) outsideModel(parts []designlib.StateAssignment) bool {
	b := a.family.binding
	if b == nil || len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		if part.Value == "base" || part.Value == "unknown" || !b.exhaustive[part.ID] || slices.ContainsFunc(b.tuples, func(t []designlib.StateAssignment) bool { return slices.Contains(t, part) }) {
			return false
		}
		for _, capture := range a.family.captures {
			if slices.Contains(capture.Assignment, designlib.StatePair(part.ID, part.Value)) {
				return false
			}
		}
	}
	return true
}

// Only fall back to a synthetic class combination if no original subject
// carries all the requested modifiers.
func (a *familyAudit) targetClasses(e designlib.Evidence) (simulated, real bool) {
	var names []string
	for _, pair := range e.Assignment {
		if name, ok := strings.CutPrefix(pair, "self.class."); ok && strings.HasSuffix(name, "=on") {
			names = append(names, strings.TrimSuffix(name, "=on"))
		}
	}
	carries := func(v designlib.Variant) bool {
		for _, name := range names {
			if !slices.Contains(v.Classes, name) {
				return false
			}
		}
		return true
	}
	if carries(a.family.variants[e.Example]) {
		return false, true
	}
	for _, v := range a.family.variants {
		if carries(v) {
			return true, true
		}
	}
	return true, false
}

// Require a successful removal on every measured match. A changed
// declaration usually doesn't even need an experiment, so absence of
// a result must veto the claim too.
func (a *familyAudit) declarations(label string, matched []int, report func(designlib.Finding)) {
	if len(matched) == 0 {
		return
	}
	first := a.records[matched[0]].Measurement
	if first == nil {
		return
	}
	for _, r := range first.Removals {
		if r.Rule != label || r.Render != "pure" || !r.Unchanged {
			continue
		}
		ok := true
		for _, j := range matched {
			e := a.records[j]
			if e.Measurement == nil || !slices.ContainsFunc(e.Measurement.Removals, func(other designlib.Removal) bool {
				return other.Rule == label && other.Declaration == r.Declaration && other.Render == "pure" && other.Unchanged
			}) || strings.HasPrefix(r.Property, "outline") && slices.ContainsFunc(e.MatchedRules, func(rule designlib.MatchedRule) bool { return rule.Selector == label && a.focusReset(j, rule) }) {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		msg := fmt.Sprintf("Removing %s from %s had no measured effect on any tested variant.", r.Declaration, label)
		if r.Winner != "" {
			msg += " Winning rule on the first example · " + r.Winner + "."
		}
		report(designlib.Finding{Kind: "declaration_no_effect", Message: msg, Contract: "Each measured match kept the same tracked longhands and stable pixels after removal. Descendants, frozen animations and paint outside the preview are excluded.", Rule: label, Declaration: r.Declaration, AlsoSetBy: r.AlsoSetBy, Winner: r.Winner, Evidence: matched})
	}
}
