//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/stretchr/testify/require"
)

const historyPage = `<!doctype html><style>
  body {margin:60px} .card {padding:4px;width:180px;height:60px}
  #beta {margin-top:180px}
</style><div class="card" id="alpha">A</div><div class="card" id="beta">B</div>`

func TestE2E_Inspect_HistoryAcrossReselect(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, historyPage, "beta")
	s := inspectScenario{t, ctx}
	s.check(`se.open(el('alpha')); se.editProperty('padding','20px');
	  return padding('alpha') === '20px' && padding('beta') === '4px';`)
	realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[title="Re-select element"]')`, "Re-select"))
	realClick(ctx, t, pointOf(ctx, t, `__i.page('beta')`, "second card"))
	require.Contains(t, readInspect(ctx, t).Selector, "#beta")
	block := s.attachments(1)[0]
	require.Contains(t, block, "style-edit: #alpha")
	require.Contains(t, block, "padding: 4px → 20px")
	s.check(`return padding('alpha') === '20px' && se.undo() && padding('alpha') === '4px' &&
	  !el('alpha').style.padding && padding('beta') === '4px' && !se.getChanges().length;`)
	s.check(`return se.redo() && padding('alpha') === '4px' && padding('beta') === '4px' &&
	  visible('#__devtool-toast-container','Redo skipped: another element is selected now.');`)
	require.Equal(t, block, s.attachments(1)[0])
}

func TestE2E_Inspect_UndoAttachedRevert(t *testing.T) {
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, historyPage, "beta")}
	s.check(`se.open(el('alpha')); se.editProperty('padding','20px'); return padding('alpha') === '20px';`)
	s.attach()
	first := s.attachments(1)[0]
	require.Contains(t, first, "padding: 4px → 20px")
	s.check(`return se.undo() && padding('alpha') === '4px' && !se.getChanges().length;`)
	s.wait(`return visible('#__devtool-toast-container','already attached');`)
	const revert = `function queued(){
	  var changes = se.getChanges();
	  return changes.length === 1 && changes[0].kind === 'revert' && padding('alpha') === '4px';
	}`
	s.check(revert + `root.querySelector('[data-agnt-toast-action="Revert the change you sent"]').click();
	  return queued() && ind.state.attachments.length === 1;`)
	s.check(`return se.undo() && !se.getChanges().length && padding('alpha') === '4px';`)
	s.check(revert + `return se.redo() && queued();`)
	s.attach()
	blocks := s.attachments(2)
	require.Equal(t, first, blocks[0])
	require.Contains(t, blocks[1], "Revert the change you sent for #alpha: put padding back from 20px to 4px.")
	require.Contains(t, blocks[1], "rule: .card")
}
