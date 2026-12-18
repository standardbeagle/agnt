package daemon

import (
	"maps"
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

func alsoSetBy(matches []*css.RuleMatch, owner *css.Rule, prop *css.Property) []string {
	var names []string
	for _, match := range matches {
		r := match.Rule
		if r == nil || r == owner || r.Style == nil || r.SelectorList == nil || r.Origin != css.StyleSheetOriginRegular {
			continue
		}
		for _, other := range r.Style.CSSProperties {
			if other.Disabled || other.Name != prop.Name {
				continue
			}
			for _, idx := range match.MatchingSelectors {
				if idx >= 0 && idx < int64(len(r.SelectorList.Selectors)) {
					names = append(names, designlib.StateText(r.SelectorList.Selectors[idx].Text, designlib.MaxSelectorLen))
				}
			}
			break
		}
	}
	slices.Sort(names)
	return slices.Compact(names)
}

func (a *familyAudit) experiments(p *renderPage, s renderState, e *designlib.Evidence, shot []byte) {
	if len(s.assignment) == 0 {
		return
	}
	f := a.family
	checks := f.coverage.Checks
	var matches []*css.RuleMatch
	for _, r := range f.witnesses {
		w := r.witness
		if e.Example != f.examples[r.example].example || !slices.Equal(e.Assignment, assignmentOf(w.All)) {
			continue
		}
		i := a.find(e.Example, assignmentOf(w.All[:len(w.All)-1]))
		proof := r.proof()
		if e.Witness != nil && e.Witness.SameSelector(proof) && e.CanonicalWitness != nil {
			proof = *e.CanonicalWitness
		}
		if i < 0 || a.records[i].Render != "pure" || !slices.ContainsFunc(e.MatchedRules, proof.SameSelector) || slices.ContainsFunc(a.records[i].MatchedRules, proof.SameSelector) {
			continue
		}
		if matches == nil {
			done := p.deadline()
			_, _, rules, pseudos, _, _, _, _, _, _, _, _, _, _, err := css.GetMatchedStylesForNode(p.node).Do(p.ctx)
			done()
			if err != nil {
				checks.RemovalSkipped++
				return
			}
			matches = rules
			for _, pseudo := range pseudos {
				matches = append(matches, pseudo.Matches...)
			}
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
			checks.RemovalSkipped++
			continue
		}
		same := a.equal[[2]int{i, len(a.records)}] && maps.Equal(a.records[i].Longhands, e.Longhands)
		for _, prop := range owner.Style.CSSProperties {
			if prop.Range == nil || prop.Disabled || prop.Implicit || !same && !partialEffect(prop, a.records[i].Longhands, e.Longhands) {
				continue
			}
			if p.retired || *a.remaining <= 0 || f.used+checks.Removals >= designlib.MaxFamilyEvidence || len(prop.Text) > 1024 || len(prop.Name) > 200 {
				checks.RemovalSkipped++
				continue
			}
			s.removal = prepareRemoval(owner.Style, prop)
			if s.removal == nil {
				checks.RemovalSkipped++
				continue
			}
			checks.Removals++
			*a.remaining--
			result := designlib.Evidence{Env: e.Env, Assignment: e.Assignment}
			png := p.capture(s, &result)
			removal := designlib.Removal{Rule: r.label, Property: designlib.StateText(prop.Name, 200), Declaration: designlib.StateText(prop.Text, 1024), Render: result.Render, AlsoSetBy: alsoSetBy(matches, owner, prop)}
			if result.Render != "pure" {
				checks.RemovalFailed++
			} else if result.PadRect == e.PadRect && maps.Equal(e.Longhands, result.Longhands) {
				differs, err := designlib.PixelsDiffer(shot, png, 8)
				removal.Unchanged = err == nil && !differs
			}
			e.Measurement.Removals = append(e.Measurement.Removals, removal)
			if !e.FitsStorage() {
				e.Measurement.Removals = e.Measurement.Removals[:len(e.Measurement.Removals)-1]
				checks.RemovalSkipped++
			}
		}
	}
}
