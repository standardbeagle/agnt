package daemon

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/chromedp/cdproto/css"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

// CDP ranges use UTF-16 columns. Preserve all line breaks and columns so
// subsequent edits and the restoring edit use the same source coordinates.
func declarationOffset(text string, line, column int64) int {
	var row, col int64
	for i, ch := range text {
		if row == line && col == column {
			return i
		}
		if ch == '\n' {
			row++
			col = 0
			continue
		}
		col++
		if ch > 0xffff {
			col++
		}
	}
	if row == line && col == column {
		return len(text)
	}
	return -1
}

type removalEdit struct {
	sheet            css.StyleSheetID
	span             *css.SourceRange
	original, edited string
}

func prepareRemoval(style *css.Style, prop *css.Property) *removalEdit {
	if style.Range == nil || prop.Range == nil || style.StyleSheetID == "" || len(style.CSSText) > 65536 || prop.Text == "" {
		return nil
	}
	pos := func(line, col int64) int {
		if line == style.Range.StartLine {
			col -= style.Range.StartColumn
		}
		return declarationOffset(style.CSSText, line-style.Range.StartLine, col)
	}
	i, j := pos(prop.Range.StartLine, prop.Range.StartColumn), pos(prop.Range.EndLine, prop.Range.EndColumn)
	if i < 0 || j <= i || style.CSSText[i:j] != prop.Text {
		return nil
	}
	var blank strings.Builder
	for _, ch := range prop.Text {
		switch ch {
		case '\r', '\n':
			blank.WriteRune(ch)
		default:
			blank.WriteByte(' ')
			if ch > 0xffff {
				blank.WriteByte(' ')
			}
		}
	}
	return &removalEdit{style.StyleSheetID, style.Range, style.CSSText, style.CSSText[:i] + blank.String() + style.CSSText[j:]}
}

func (p *renderPage) editDeclaration(edit *removalEdit, text string) bool {
	// Consume at most one inspector change notification for this exact sheet.
	p.editing.Store(&edit.sheet)
	defer p.editing.Store(nil)
	styles, err := css.SetStyleTexts([]*css.StyleDeclarationEdit{{StyleSheetID: edit.sheet, Range: edit.span, Text: text}}).Do(p.ctx)
	return err == nil && len(styles) == 1 && styles[0].CSSText == text && styles[0].Range != nil && *styles[0].Range == *edit.span
}

func (p *renderPage) removed(s renderState, e *designlib.Evidence) []byte {
	edit := s.removal
	if !p.editDeclaration(edit, edit.edited) {
		e.Render = "not_rendered: declaration edit failed"
		return nil
	}
	defer func() {
		if !p.editDeclaration(edit, edit.original) {
			e.Render = "not_rendered: declaration restore failed"
		}
	}()
	if p.evaluate("renderState.settle(100,true)", nil) != nil {
		e.Render = "not_rendered: removal settle failed"
		return nil
	}
	return p.read(s, e)
}

func partialEffect(prop *css.Property, before, after map[string]string) bool {
	// Only a pointer to an experiment. An unchanged computed value alone
	// never proves the declaration ineffective (including var() values).
	if before[prop.Name] != "" {
		return before[prop.Name] == after[prop.Name]
	}
	for _, long := range prop.LonghandProperties {
		if before[long.Name] != "" && before[long.Name] != after[long.Name] {
			return false
		}
	}
	if len(prop.LonghandProperties) > 0 {
		return true
	}
	tracked := false
	for name, value := range before {
		if strings.HasPrefix(name, prop.Name+"-") {
			tracked = true
			if after[name] != value {
				return false
			}
		}
	}
	return tracked
}

// Chrome returns matching rules in increasing cascade order, so a stable
// sort of the reversed list preserves source order for specificity ties.
// Important declarations reverse layer order, including unlayered rules.
func cascade(matches []*css.RuleMatch, inline *css.Style, layers *css.LayerData, owner *css.Rule, prop *css.Property) ([]string, string) {
	type candidate struct {
		name                     string
		owner, important, inline bool
		layer                    float64
		specificity              css.Specificity
	}
	var list []candidate
	known := true
	for i := len(matches) - 1; i >= 0; i-- {
		match := matches[i]
		r := match.Rule
		if r == nil || r.Style == nil || r.SelectorList == nil || r.Origin != css.StyleSheetOriginRegular {
			continue
		}
		for _, other := range r.Style.CSSProperties {
			if other.Disabled || other.Name != prop.Name && !slices.ContainsFunc(other.LonghandProperties, func(long *css.Property) bool { return long.Name == prop.Name }) {
				continue
			}
			c := candidate{owner: r == owner, important: other.Important, layer: math.Inf(1)}
			if len(r.Layers) > 0 {
				node := layers
				for k := len(r.Layers) - 1; k >= 0 && node != nil; k-- {
					for _, name := range strings.Split(r.Layers[k].Text, ".") {
						ix := slices.IndexFunc(node.SubLayers, func(sub *css.LayerData) bool { return name != "" && sub.Name == name })
						if ix < 0 {
							node = nil
							break
						}
						node = node.SubLayers[ix]
					}
				}
				if node == nil {
					known = false
				} else {
					c.layer = node.Order
				}
			}
			for _, idx := range match.MatchingSelectors {
				if idx < 0 || idx >= int64(len(r.SelectorList.Selectors)) {
					continue
				}
				sel := r.SelectorList.Selectors[idx]
				spec := sel.Specificity
				if spec == nil {
					spec = &css.Specificity{}
				}
				if c.name == "" || compareSpecificity(*spec, c.specificity) > 0 {
					c.name = designlib.StateText(sel.Text, designlib.MaxSelectorLen)
					c.specificity = *spec
				}
			}
			if c.name != "" {
				list = append(list, c)
			}
		}
	}
	if inline != nil {
		for _, other := range inline.CSSProperties {
			if !other.Disabled && other.Name == prop.Name {
				list = append(list, candidate{name: "[style]", inline: true, important: other.Important})
			}
		}
	}
	slices.SortStableFunc(list, func(a, b candidate) int {
		if a.important != b.important {
			if a.important {
				return -1
			}
			return 1
		}
		if a.inline != b.inline {
			if a.inline {
				return -1
			}
			return 1
		}
		if a.layer != b.layer {
			if a.important {
				return cmp.Compare(a.layer, b.layer)
			}
			return cmp.Compare(b.layer, a.layer)
		}
		return compareSpecificity(b.specificity, a.specificity)
	})
	var names []string
	for _, c := range list {
		if !c.owner && !slices.Contains(names, c.name) {
			names = append(names, c.name)
		}
	}
	if !known || len(list) == 0 {
		return names, ""
	}
	return names, list[0].name
}

func compareSpecificity(a, b css.Specificity) int {
	return cmp.Or(cmp.Compare(a.A, b.A), cmp.Compare(a.B, b.B), cmp.Compare(a.C, b.C))
}

// experiments removes the witness rule's declarations one at a time. The
// crawl and family budgets are spent in plan order at commit, so record
// every declaration that reaches the budget check, in order, and run each
// one the budgets could still fund from what this job can see.
func (j *stateJob) experiments(p *renderPage, s renderState, e *designlib.Evidence, shot []byte) {
	if len(s.assignment) == 0 || j.budget == 0 {
		return
	}
	t := &j.trial
	t.entered = true
	f := j.audit.family
	ran := 0
	var groups map[string][]*css.RuleMatch
	var inline *css.Style
	var layers *css.LayerData
	for _, r := range f.witnesses {
		w := r.witness
		if e.Example != f.examples[r.example].example || !slices.Equal(e.Assignment, assignmentOf(w.All)) {
			continue
		}
		i := j.find(assignmentOf(w.All[:len(w.All)-1]))
		proof := r.proof()
		if e.Witness != nil && e.Witness.SameSelector(proof) && e.CanonicalWitness != nil {
			proof = *e.CanonicalWitness
		}
		if i == nil || i.record.Render != "pure" || !slices.ContainsFunc(e.MatchedRules, proof.SameSelector) || slices.ContainsFunc(i.record.MatchedRules, proof.SameSelector) {
			continue
		}
		if groups == nil {
			op, done := p.deadline()
			style, _, rules, pseudos, _, _, _, _, _, _, _, _, _, _, err := css.GetMatchedStylesForNode(p.node).Do(op.ctx)
			done()
			if err != nil {
				t.skipped++
				return
			}
			inline = style
			groups = map[string][]*css.RuleMatch{"": rules}
			for _, pseudo := range pseudos {
				groups[string(pseudo.PseudoType)] = pseudo.Matches
			}
		}
		matches := groups[proof.PseudoElement]
		if layers == nil && slices.ContainsFunc(matches, func(m *css.RuleMatch) bool { return m.Rule != nil && len(m.Rule.Layers) > 0 }) {
			op, done := p.deadline()
			layers, _ = css.GetLayersForNode(p.node).Do(op.ctx)
			done()
		}
		style := inline
		if proof.PseudoElement != "" {
			style = nil
		}
		var owner *css.Rule
		for _, match := range matches {
			rule := match.Rule
			if rule == nil || rule.Style == nil || rule.SelectorList == nil || rule.Origin != css.StyleSheetOriginRegular || !slices.Contains(match.MatchingSelectors, proof.Index) {
				continue
			}
			if proof.Index >= int64(len(rule.SelectorList.Selectors)) || cssWhitespace(rule.SelectorList.Selectors[proof.Index].Text) != proof.Selector {
				continue
			}
			at, ok := ruleContext(rule)
			if !ok || !slices.Equal(at, proof.At) {
				continue
			}
			if owner != nil {
				owner = nil
				break
			}
			owner = rule
		}
		if owner == nil {
			t.skipped++
			continue
		}
		same := j.equal[i.index] && maps.Equal(i.record.Longhands, e.Longhands)
		for _, prop := range owner.Style.CSSProperties {
			if j.audit.check != nil && !j.audit.check.removals[r.label][prop.Text] {
				continue
			}
			if prop.Range == nil || prop.Disabled || prop.Implicit || !same && !partialEffect(prop, i.record.Longhands, e.Longhands) {
				continue
			}
			// The budgets at commit are at most these job-local bounds.
			if p.retired || ran >= j.budget || f.used+ran >= designlib.MaxFamilyEvidence || len(prop.Text) > 1024 || len(prop.Name) > 200 {
				t.tries = append(t.tries, removalTry{})
				continue
			}
			s.removal = prepareRemoval(owner.Style, prop)
			if s.removal == nil {
				t.tries = append(t.tries, removalTry{})
				continue
			}
			ran++
			result := designlib.Evidence{Env: e.Env, Assignment: e.Assignment}
			j.styleTry = len(t.tries)
			png := p.capture(s, &result)
			j.styleTry = -1
			competitors, winner := cascade(matches, style, layers, owner, prop)
			try := removalTry{ran: true, removal: designlib.Removal{Winner: winner, Rule: r.label, Property: designlib.StateText(prop.Name, 200), Declaration: designlib.StateText(prop.Text, 1024), Render: result.Render, AlsoSetBy: competitors}}
			if result.Render != "pure" {
				try.failed = true
			} else if result.PadRect == e.PadRect && maps.Equal(e.Longhands, result.Longhands) {
				differs, err := designlib.PixelsDiffer(shot, png, 8)
				if err != nil {
					try.removal.Render = "not_rendered: pixel comparison failed"
					try.failed = true
				} else {
					try.removal.Unchanged = !differs
				}
			}
			t.tries = append(t.tries, try)
		}
	}
}

// removalTrial is one state's declaration removals before the budgets.
type removalTrial struct {
	entered bool // experiments ran past its entry checks
	skipped int  // skips not tied to one declaration
	tries   []removalTry
}

// removalTry is one declaration that reached the budget check. A try that
// did not run was skipped for a reason other than the commit's budgets.
type removalTry struct {
	removal     designlib.Removal
	ran, failed bool
}

// keepRemoval appends r to e unless e would no longer fit storage.
func keepRemoval(e *designlib.Evidence, r designlib.Removal) bool {
	e.Measurement.Removals = append(e.Measurement.Removals, r)
	if !e.FitsStorage() {
		e.Measurement.Removals = e.Measurement.Removals[:len(e.Measurement.Removals)-1]
		return false
	}
	return true
}
