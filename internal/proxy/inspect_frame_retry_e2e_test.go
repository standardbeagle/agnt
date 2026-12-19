//go:build chromee2e

package proxy

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_FrameRetryReload(t *testing.T) {
	const page = `<!doctype html><style>.card {padding:8px}
	  @media (max-width: 501px) { .card {padding:4px} }</style>
	  <div class="card" id="alpha">A</div><div class="card" id="beta">B</div>`
	s := inspectScenario{t, startInspectPageWith(t, 1280, 800, "1", true, page, "beta", 10*time.Second)}
	s.check(`se.open(el('alpha'));
	  se.setSelection([el('alpha'),el('beta')]);
	  se.setScope('mq:(max-width: 501px)');
	  return se.showAtThisWidth();`)
	// Poll from the stable shell. The preview WindowProxy survives reload,
	// so wait for the replacement document before looking up its editor.
	const documentReady = `
	  var f = cw.__devtool_responsive.getFrameWindow();
	  return !!(f && f.document !== __i.oldDocument && f.document.readyState === 'complete' &&
	    f.document.getElementById('beta'));`
	s.wait(documentReady)
	const frame = `
	  var f = cw.__devtool_responsive.getFrameWindow();
	  var editor = f && f.__devtool_style_editor;
	  var client = editor && editor._frameSync && editor._frameSync.getFrameClient();
	  var session = se._frameSync.getMainSession();
	  function ready() {
	    return client && client.active && session && client.epoch === session.epoch &&
	      f.innerWidth === 500 && editor.getSelection().length === 2;
	  }
	  function both(value) {
	    return ['alpha','beta'].every(function(id) {
	      return f.getComputedStyle(f.document.getElementById(id)).paddingTop === value && padding(id) === '8px';
	    });
	  }`
	s.wait(frame + `return !!(ready() && both('4px'));`)
	// Drop the first acknowledgement on just this MessagePort. The real
	// retry timer must deliver the same operation twice to the main editor.
	s.check(frame + `
	  var port = session.port, post = port.postMessage;
	  var acks = __i.acks = [], ops = __i.ops = [];
	  port.addEventListener('message',function(e){
	    if (e.data.t === 'op') ops.push(e.data.opId);
	  });
	  __i.oldEpoch = client.epoch;
	  __i.oldDocument = f.document;
	  port.postMessage = function(msg) {
	    if (msg.t === 'ack') {
	      acks.push(msg);
	      if (acks.length === 1) return;
	      delete port.postMessage;
	    }
	    post.call(port,msg);
	  };
	  editor.editProperty('padding','24px');
	  return se._historyLength() === 0;`)
	s.wait(frame + `return __i.acks.length === 2 && !client.inFlight.length && both('24px');`)
	s.check(frame + `var a = __i.acks;
	  if (__i.ops.length !== 2 || __i.ops[0] !== __i.ops[1] || __i.ops[0] !== a[0].opId ||
	      !a[0].opId || a[0].result !== 'applied' || JSON.stringify(a[0]) !== JSON.stringify(a[1]) ||
	      se._historyLength() !== 1) return false;
	  // Start navigation in a later shell task, after this evaluation returns.
	  setTimeout(function() { f.location.reload(); }, 0);
	  return true;`)
	s.wait(documentReady)
	s.wait(frame + `return !!(ready() && f.document !== __i.oldDocument && client.epoch !== __i.oldEpoch && both('24px'));`)
	// An obsolete sync would erase both previews. Observe its actual delivery
	// before asserting the new frame ignored it.
	s.check(frame + `client.port.addEventListener('message',function(e){
	  if (e.data.t === 'sync' && e.data.epoch === __i.oldEpoch) __i.delivered = true;
	});
	session.port.postMessage({t:'sync',epoch:__i.oldEpoch,changes:[]});
	return true;`)
	s.wait(`return !!__i.delivered;`)
	s.check(frame + `return both('24px') && se._historyLength() === 1 && ['alpha','beta'].every(function(id){
	  var changes = se.getChanges(el(id));
	  return changes.length === 1 && changes[0].seenAt === 500 && changes[0].current === '24px';
	});`)
	s.attach()
	block := s.attachments(1)[0]
	require.Contains(t, block, "elements (2)")
	require.Contains(t, block, "#alpha <div")
	require.Contains(t, block, "#beta <div")
	require.Equal(t, 1, strings.Count(block, "\n  padding:"))
	require.Contains(t, block, "padding: 4px → 24px (@media (max-width: 501px))")
	s.check(`var data = ind.state.attachments[0].data;
	  return data.changes.length === 1 && data.elements.map(function(e){return e.id;}).sort().join() === 'alpha,beta';`)
}
