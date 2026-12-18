// Runs only in the content frame's isolated world. Keep handles across class
// changes, since the original selector may no longer match the same element.
globalThis.renderState = (() => {
  const observers = [], undo = [], forced = [], containers = [], checks = [];
  const watched = new WeakSet(), freeze = new CSSStyleSheet();
  let el, mutated = false;
  // ui-tokens.js reapplies the palette after load and on media changes.
  // Pin the injected host once. App nodes (including open shadow trees)
  // remain observable even if they use the same attribute names.
  const uiHost = document.querySelector(':root > div#__devtool-root')?.shadowRoot?.host;
  function pageMutation(record) {
    return record.target !== uiHost || record.type !== 'attributes' ||
      !['style', 'data-agnt-scheme', 'data-agnt-motion'].includes(record.attributeName);
  }
  function scan(root, initial=false) {
    if (!watched.has(root)) {
      if (!initial) mutated = true; // Includes attachment to an existing host.
      watched.add(root);
      if (root !== document) root.adoptedStyleSheets.push(freeze);
      const observer = new MutationObserver(records => { if (records.some(pageMutation)) mutated = true; });
      observer.observe(root, {subtree:true, childList:true, attributes:true, characterData:true});
      observers.push(observer);
    }
    for (const node of root.querySelectorAll('*')) {
      if (node.shadowRoot) scan(node.shadowRoot, initial);
    }
  }
  function drain() {
    for (const observer of observers) if (observer.takeRecords().some(pageMutation)) mutated = true;
  }
  // Discard exactly our attribute record. A synchronous custom-element
  // reaction can already have queued other records in this same task.
  function write(node, name, change) {
    drain();
    change();
    let own = true;
    for (const observer of observers) {
      for (const record of observer.takeRecords()) {
        if (own && record.type === 'attributes' && record.target === node && record.attributeName === name)
          own = false;
        else if (pageMutation(record)) mutated = true;
      }
    }
  }
  function snapshot(node, name) {
    const previous = node.getAttribute(name);
    undo.push(() => write(node,name,() => {
      if (previous === null) node.removeAttribute(name);
      else node.setAttribute(name, previous);
    }));
  }
  function resolve(anchor, path) {
    if (anchor === 'self') return el;
    if (anchor === 'host') return el.getRootNode().host || 'needs host';
    if (anchor.startsWith('ancestor(')) {
      const sel = anchor.slice(9,-1);
      // The nearest matching ancestor may have the wrong relationship
      // to the example. S1's witness path binds :scope to the candidate.
      for (let n=el.parentElement; n; n=n.parentElement) {
        if (n.matches(sel) && (!path || Array.from(n.querySelectorAll(path)).includes(el))) return n;
      }
      return 'needs ancestor ' + sel;
    }
    const split = anchor.lastIndexOf(',');
    const sel = anchor.slice(8,split);
    for (let n=el.previousElementSibling; n; n=n.previousElementSibling) {
      if (n.matches(sel)) return n;
      if (anchor.endsWith('adjacent)')) break;
    }
    return 'needs sibling ' + sel;
  }
  function container(name) {
    for (let n=el.parentElement; n; n=n.parentElement) {
      const s=getComputedStyle(n);
      if (s.containerType !== 'normal' &&
          (name === '*' || s.containerName.split(/\s+/).includes(name))) return n;
    }
  }
  function apply(changes) {
    const pseudos = new Map();
    for (const {Anchor:a, Kind:k, Name:name, Value:v, Operation:op, Path:path, Size:size} of changes) {
      if (k === 'media') continue;
      if (k === 'container') {
        const c=container(a);
        if (!c) return {reason:'needs container ' + a};
        if (!size) return {reason:'container query not supported'};
        snapshot(c,'style');
        write(c, 'style', () => c.style.setProperty('inline-size',size+'px','important'));
        containers.push(c);
        continue;
      }
      const node=resolve(a,path);
      if (typeof node === 'string') return {reason:node};
      if (k === 'class') {
        checks.push([a+' class '+name,()=>node.isConnected && node.classList.contains(name)===(v==='on')]);
        snapshot(node,'class');
        write(node, 'class', () => node.classList.toggle(name,v === 'on'));
      } else if (k === 'attr') {
        // Only S1 state attributes are writable, even for forged input.
        if (!/__STATE_ATTRIBUTE__/u.test(name))
          return {reason:'not forceable'};
        if (!op) return {reason:'not realised '+a+' attribute '+name};
        checks.push([a+' attribute '+name,()=>node.isConnected &&
          (op==='absent' ? !node.hasAttribute(name) : op==='present' ? node.hasAttribute(name) :
            node.getAttribute(name)===v && (op==='=' || node.matches('['+CSS.escape(name)+op+'"'+CSS.escape(v)+'"]')))]);
        snapshot(node,name);
        write(node, name, () => {
          if (op==='absent') node.removeAttribute(name);
          else if (op==='present') {
            if (!node.hasAttribute(name)) node.setAttribute(name,'');
          } else node.setAttribute(name,v);
        });
      } else if (k === 'pseudo' || k === 'keyboard-focus') {
        // :not(:focus-visible) still allows :focus on the same subject.
        const names=k === 'keyboard-focus' ? (v==='on' ? ['focus','focus-visible'] : ['focus-visible']) : [name];
        for (const n of names)
          checks.push([a+' :'+n,()=>node.isConnected && node.matches(':'+n)===(v==='on')]);
        if (v === 'on') {
          if (!pseudos.has(node)) pseudos.set(node,new Set());
          for (const n of names) pseudos.get(node).add(n);
        }
      } else return {reason:'not forceable'};
    }
    for (const node of pseudos.keys()) forced.push(node);
    return {pseudos:Array.from(pseudos.values(), set=>Array.from(set))};
  }
  // Inspector selector text can retain authored quotes and combinator
  // spacing. Serialise through the same CSSOM as S1. Never install this sheet.
  function canonicalRules(rules) {
    const sheet = new CSSStyleSheet();
    function parse(text) {
      sheet.replaceSync(text + '{}');
      return sheet.cssRules.length === 1 ? sheet.cssRules[0] : null;
    }
    for (const r of rules) {
      const style = parse(r.selector);
      if (style instanceof CSSStyleRule) r.selector = style.selectorText;
      r.at = r.at?.map(at => {
        if (!/^@(media|container|supports) /.test(at)) return at;
        const rule = parse(at);
        return rule?.conditionText ? at.slice(0, at.indexOf(' ')+1) + rule.conditionText : at;
      });
    }
    return rules;
  }
  function verify() {
    for (const [what, test] of checks) {
      try { if (test()) continue; } catch (_) { /* unsupported selector */ }
      return 'not realised '+what;
    }
    return '';
  }
  async function settle(ms) {
    if (el) scan(document);
    el?.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    for(let i=0;i<2;i++) await new Promise(resolve=>requestAnimationFrame(resolve));
    await document.fonts.ready;
    if (ms) await new Promise(resolve=>setTimeout(resolve,ms));
    if (el) scan(document);
    return true;
  }
  function geometry() {
    const r=el.getBoundingClientRect(), frame=window.frameElement;
    const f=frame.getBoundingClientRect(), doc=document.documentElement;
    const intersects=r.right+scrollX>0 && r.bottom+scrollY>0 &&
      r.left+scrollX<doc.scrollWidth && r.top+scrollY<doc.scrollHeight &&
      r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight;
    const clipped=r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight;
    const inside=containers.every(node=>{
      const b=node.getBoundingClientRect();
      return node.isConnected && intersects &&
        r.left>=b.left && r.right<=b.right && r.top>=b.top && r.bottom<=b.bottom;
    });
    return {x:r.x+f.left+frame.clientLeft+parent.scrollX, y:r.y+f.top+frame.clientTop+parent.scrollY,
      docWidth:parent.document.documentElement.scrollWidth,docHeight:parent.document.documentElement.scrollHeight,
      width:r.width,height:r.height,inside,intersects,clipped,viewport:innerWidth,connected:el.isConnected};
  }
  return {
    init(sel,css) {
      el=document.querySelector(sel);
      if (!el) return null;
      freeze.replaceSync(css);
      scan(document,true);
      return __devtool_designlib.styleFor(sel);
    },
    reset(){
      for (const restore of undo.reverse()) restore();
      undo.length=forced.length=containers.length=checks.length=0;
      drain();
      return true;
    },
    get changed(){scan(document); drain(); return mutated;},
    get element(){return el;}, forced, apply, canonicalRules, verify, settle, geometry
  };
})();
