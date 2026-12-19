//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_UnpreviewedMoveNotice(t *testing.T) {
	const page = `<!doctype html><style>main div {height:60px} main div + div {margin-top:8px}</style>
	  <main id="list"><div id="alpha">A</div><div id="beta">B</div></main>`
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, page, "alpha")}
	s.check(`se.open(el('alpha'));
	  se._loadExtension('layout').then(layout => { __i.layout = layout; });
	  return true;`)
	s.wait(`return !!__i.layout;`)
	s.check(`return __i.layout.move(el('alpha'),el('list'),null) && visible('[data-layout-notice]','not previewed');`)
	s.check(`const panel = __i.panel(), undo = panel.querySelector('[data-undo-move]');
	  panel.style.width = '320px';
	  const style = cw.getComputedStyle(undo);
	  return undo.offsetHeight === parseFloat(style.lineHeight) + 2 &&
	    undo.scrollWidth <= undo.clientWidth && undo.scrollHeight <= undo.clientHeight;`)
	s.check(`se.setSelection([el('beta')]);
	  return !root.querySelector('[data-layout-notice]');`)
	s.check(`__i.panel().querySelector('#__devtool-style-attach-btn').click();
	  return !root.querySelector('[data-layout-notice]') &&
	    visible('[aria-label="Review changes"]', 'not previewed') && visible('[data-review-send]', 'Attach');`)
}

func TestE2E_Inspect_CopyMoveRerender(t *testing.T) {
	const page = `<!doctype html><style>main {padding:4px} main div {height:60px}</style>
	  <main id="list"><div id="alpha">A</div><div id="beta">B</div></main>
	  <script>
	    var list = document.getElementById('list'), template = list.cloneNode(true);
	    list.__reactFiber$test = {};
	    function renderList() {
	      var next = template.cloneNode(true);
	      list.replaceChildren(next.firstChild,next.lastChild);
	    }
	  </script>`
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, page, "beta")}
	// A separate valid edit gives a positive control for the Attach action.
	s.check(`se.open(el('list')); se.editProperty('padding','12px');
	  se.setSelection([el('alpha')]);
	  se._loadExtension('layout').then(function(layout){__i.layout = layout;});
	  return padding('list') === '12px';`)
	s.wait(`return !!__i.layout;`)
	s.check(`var a = __i.original = el('alpha');
	  if (!__i.layout.move(a,el('list'),null)) return false;
	  var copy = el('beta').nextElementSibling;
	  return copy && copy.hasAttribute('data-devtool-move-copy') && copy.textContent === 'A' &&
	    copy.getBoundingClientRect().height > 0 && cw.getComputedStyle(a).display === 'none';`)
	s.check(`cw.renderList(); return el('alpha') !== __i.original;`)
	s.wait(`return visible('[data-layout-notice]','still queued but no longer previewed');`)
	s.check(`var moves = se.getChanges(__i.original);
	  return moves.length === 1 && moves[0].kind === 'move' && moves[0].preview === 'copy' &&
	    !__i.original.hasAttribute('data-devtool-move-source') &&
	    !cw.document.querySelector('[data-devtool-move-copy],[data-devtool="layout-copy"]') &&
	    cw.getComputedStyle(el('alpha')).display === 'block' && el('alpha').nextElementSibling === el('beta');`)
	s.attach()
	s.wait(`return visible('[data-layout-notice]','The list changed. The move was not attached. Drop it again.');`)
	block := s.attachments(1)[0]
	require.Contains(t, block, "style-edit: #list")
	require.Contains(t, block, "padding: 4px → 12px")
	require.NotContains(t, block, "dom-position")
	s.check(`return !se.getChanges(__i.original).length && se.undo() && padding('list') === '12px' &&
	  el('alpha').nextElementSibling === el('beta') && !__i.original.isConnected;`)
}
