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
	s.check(`return se.undo() && padding('alpha') === '4px' && visible('[data-changed-strip]', 'revert: restore padding: 4px');`)
	s.wait(`return visible('#__devtool-toast-container','already attached');`)
	const revert = `function queued(){
	  var changes = se.getChanges();
	  return changes.length === 1 && changes[0].kind === 'revert' && padding('alpha') === '4px';
	}`
	s.check(revert + `return queued() && ind.state.attachments.length === 1;`)
	s.check(`return se.redo() && !se.getChanges().length && padding('alpha') === '20px';`)
	s.check(revert + `return se.undo() && queued();`)
	s.attach()
	blocks := s.attachments(2)
	require.Equal(t, first, blocks[0])
	require.Contains(t, blocks[1], "padding: 20px → 4px (base style) — revert the earlier change")
	require.Contains(t, blocks[1], "rule: restore padding: 4px in .card")
}

func TestE2E_InspectReviewSelection(t *testing.T) {
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, historyPage, "beta")}
	s.check(`se.open(el('alpha'));
	  se.setSelection([el('alpha'),el('beta')]);
	  se.editProperty('font-size','23px');
	  return root.querySelector('[data-changed-strip] [data-section-count]').textContent==='2' &&
	    visible('#__devtool-style-attach-btn','Attach Changes (2)');`)
	s.check(`se.setSelection([el('alpha')]);
	  return root.querySelector('[data-changed-strip] [data-section-count]').textContent==='1' &&
	    visible('[data-changed-elsewhere]','1 more') && visible('#__devtool-style-attach-btn','Attach Changes (2)');`)
	s.wait(`return ['alpha','beta'].every(function(id){
	  var map=se.getChanges(el(id))[0].sourceMap;
	  return map && map.kind==='unmapped' && map.reason && map.reason!=='the source map was still loading';
	});`)
	s.check(`root.querySelector('#__devtool-style-attach-btn').click();
	  var dialog=root.querySelector('[aria-label="Review changes"]');
	  var attach=dialog.querySelector('[data-review-send]'), cancel=dialog.querySelector('[data-review-cancel]');
	  var badges=dialog.querySelectorAll('[data-review-status=unmapped]');
	  return badges.length===2 && badges[0].title && badges[0].title===badges[1].title &&
	    dialog.innerText.split(badges[0].title).length===2 &&
	    cw.getComputedStyle(badges[0]).backgroundColor==='rgb(241, 245, 249)' &&
	    dialog.getRootNode().activeElement===dialog.querySelector('[role=heading]') &&
	    cw.getComputedStyle(attach).backgroundColor!==cw.getComputedStyle(cancel).backgroundColor &&
	    dialog.querySelectorAll('[data-review-row]').length===2 && !ind.state.attachments.length;`)
}

func TestE2E_InspectReviewCancelAndAttach(t *testing.T) {
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, historyPage, "beta")}
	s.check(`se.open(el('alpha')); se.editProperty('padding','20px');
	  root.querySelector('#__devtool-style-attach-btn').click();
	  return visible('[aria-label="Review changes"]', '#alpha') && visible('[data-review-row]', 'padding 4px → 20px');`)
	s.check(`root.querySelector('[data-review-cancel]').click();
	  return !root.querySelector('[data-review-send]') && se.getChanges().length === 1 &&
	    padding('alpha') === '20px' && !ind.state.attachments.length;`)
	s.attach()
	block := s.attachments(1)[0]
	require.Contains(t, block, "style-edit: #alpha")
	require.Contains(t, block, "padding: 4px → 20px")
	s.check(`return !se.getChanges().length && ind.state.attachments.length === 1;`)
}

func TestE2E_InspectSplitMessages(t *testing.T) {
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, historyPage, "beta")}
	s.check(`ind.togglePanel(true); ind.switchTab('compose'); return true;`)
	s.wait(`return !!__i.root().querySelector('.__devtool-send');`)
	s.check(`var core=window.__devtool_core, original=core.send, parts=[];
      core.send=function(type,data){ if(type==='panel_message'){parts.push(data.payload);return true;} return original.apply(core,arguments); };
      try {
        for(var i=0;i<3;i++) ind.addAttachment('style-edit',{selector:'#card'+i,changes:[{property:'content',original:'none',current:'界'.repeat(12000)}]});
        ind.setMessage('Apply');
        __i.root().querySelector('.__devtool-send').click();
        return parts.length===3 && parts.every(function(p,i){
          return p.message.startsWith('part '+(i+1)+' of 3') && new Blob([p.message]).size<=65536 &&
            p.attachments.length===1 && p.attachments[0].selector==='#card'+i;
        });
      } finally { core.send=original; }`)
}
