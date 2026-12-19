//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_StyleReplacement(t *testing.T) {
	const page = `<!doctype html><style id="sheet">.card {padding:4px} #loser {padding:10px}</style>
	  <div class="card" id="alpha">A</div><div class="card" id="beta">B</div>
	  <div class="card" id="loser">C</div><div class="card" id="other">D</div>`
	for _, mode := range []string{"changed", "unchanged"} {
		t.Run(mode, func(t *testing.T) {
			s := inspectScenario{t, startInspectFixture(t, 1280, 800, page, "other")}
			s.check(`se.open(el('alpha'));
			  se.setSelection([el('alpha'),el('beta'),el('loser')]);
			  var rule = el('sheet').sheet.cssRules[0];
			  var result = se.addToRule(rule,'padding','20px',{confirmedUtility:true});
			  return result.ok && padding('alpha') === '20px' && padding('beta') === '20px' &&
			    padding('loser') === '10px' && padding('other') === '20px';`)
			if mode == "unchanged" {
				s.check(`var node = el('sheet'), old = node.sheet.cssRules[0];
				  node.textContent = node.textContent;
				  return old !== node.sheet.cssRules[0];`)
				s.wait(`return padding('other') === '20px' && padding('loser') === '10px' &&
				  el('sheet').sheet.cssRules[0].style.padding === '20px' &&
				  ['alpha','beta'].every(function(id){return padding(id) === '20px' && !el(id).style.padding;});`)
				s.attach()
				block := s.attachments(1)[0]
				require.Contains(t, block, "style-rule-edit: .card")
				require.Contains(t, block, "padding: 4px → 20px")
				return
			}
			s.check(`var node = el('sheet');
			  node.textContent = node.textContent.replace('4px','8px');
			  return node.sheet.cssRules[0].style.padding === '8px';`)
			s.wait(`return visible('#__devtool-toast-container','the change now applies to the 2 elements selected when you made it') &&
			  ['alpha','beta'].every(function(id){return padding(id) === '20px' && el(id).style.padding === '20px';}) &&
			  padding('other') === '8px' && padding('loser') === '10px' && !el('loser').style.padding;`)
			s.attach()
			block := s.attachments(1)[0]
			require.Contains(t, block, "style-edit: #alpha")
			require.Contains(t, block, "elements (2 of 3 selected)")
			require.Contains(t, block, "#beta")
			require.Contains(t, block, "padding: 4px → 20px")
			require.NotContains(t, block, "#loser")
			require.NotContains(t, block, "#other")
			s.check(`return se.undo() && padding('alpha') === '8px' && padding('beta') === '8px';`)
		})
	}
}
