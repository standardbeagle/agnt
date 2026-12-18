// Runs only in the content frame's isolated world. Keep handles across class
// changes, since the original selector may no longer match the same element.
globalThis.renderState = (() => {
  const observers = [], roots = [], undo = [], forced = [], containers = [], checks = [];
  const watched = new WeakSet(), freeze = new CSSStyleSheet();
  let el, selector, sheets, mutated = false, cssChanged = false, unknown = false;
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
      roots.push(root);
      if (root !== document) root.adoptedStyleSheets.push(freeze);
      const observer = new MutationObserver(records => { if (records.some(pageMutation)) mutated = true; });
      observer.observe(root, {subtree:true, childList:true, attributes:true, characterData:true});
      observers.push(observer);
    }
    for (const node of root.querySelectorAll('*')) {
      if (node !== uiHost && node.shadowRoot) scan(node.shadowRoot, initial);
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
    const attribute = node instanceof HTMLElement ? name.replace(/[A-Z]/g,c=>c.toLowerCase()) : name;
    let own = true;
    for (const observer of observers) {
      for (const record of observer.takeRecords()) {
        if (own && record.type === 'attributes' && record.target === node && record.attributeName === attribute)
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
    if (!anchor.startsWith('sibling(') || !/,[ ](adjacent|general)\)$/.test(anchor)) return 'not forceable';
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
      if (s.containerType.split(/\s+/).some(t=>t==='inline-size'||t==='size') &&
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
        if (!size || getComputedStyle(c).writingMode !== 'horizontal-tb') return {reason:'container query not supported'};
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
    if (el) watch();
    return true;
  }
  // Chrome's stylesheet events cover inspector edits. A script can also
  // edit a CSSRule in place without any DOM or inspector notification.
  function sheetSnapshot() {
    const result=[];
    let remaining=4<<20;
    try {
      const seen=new Set();
      function visit(sheet) {
        if (!sheet || result.length>50000) return false;
        result.push(sheet);
        if (seen.has(sheet)) return true;
        seen.add(sheet);
        result.push(sheet.disabled,sheet.media.mediaText);
        for (const rule of sheet.cssRules) {
          const text=rule.cssText;
          remaining-=text.length;
          if (remaining<0 || result.length>50000) return false;
          result.push(text);
          if (rule instanceof CSSImportRule && !visit(rule.styleSheet)) return false;
        }
        return true;
      }
      for (const root of roots) {
        result.push(root,root.styleSheets.length,root.adoptedStyleSheets.length);
        for (const sheet of root.styleSheets) if (!visit(sheet)) return null;
        for (const sheet of root.adoptedStyleSheets) if (!visit(sheet)) return null;
      }
    } catch (_) {return null;}
    return result;
  }
  function watch() {
    scan(document);
    drain();
    const now=sheetSnapshot();
    if (!sheets || !now) unknown=true;
    else if (now.length!==sheets.length || now.some((v,i)=>v!==sheets[i])) cssChanged=true;
    return {mutated, unknown, cssChanged};
  }
  function motion() {
    // A zero playback rate also freezes intermediate WAAPI and transition
    // frames. Refuse them even when two screenshots would be identical.
    if (el.getAnimations({subtree:true}).some(a=>a.playState!=='finished')) return true;
    for (let n=el.parentElement;n;n=n.parentElement)
      if (n.getAnimations().some(a=>a.playState!=='finished')) return true;
    for (const pseudo of [null,'::before','::after']) {
      const s=getComputedStyle(el,pseudo);
      if (s.animationName!=='none' ||
          (s.transitionProperty!=='none' &&
           [s.transitionDuration,s.transitionDelay].some(v=>v.split(',').some(t=>parseFloat(t)!==0)))) return true;
    }
    return false;
  }
  function geometry() {
    const r=el.getBoundingClientRect(), frame=window.frameElement;
    if (!frame || !frame.isConnected || !frame.checkVisibility({visibilityProperty:true,opacityProperty:true}))
      return {frameUnavailable:true};
    const f=frame.getBoundingClientRect(), doc=document.documentElement;
    const ox=f.left+frame.clientLeft, oy=f.top+frame.clientTop;
    const intersects=r.right+scrollX>0 && r.bottom+scrollY>0 &&
      r.left+scrollX<doc.scrollWidth && r.top+scrollY<doc.scrollHeight &&
      r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight;
    const inside=containers.every(node=>{
      const b=node.getBoundingClientRect();
      return node.isConnected && intersects &&
        r.left>=b.left && r.right<=b.right && r.top>=b.top && r.bottom<=b.bottom;
    });
    let left=Math.max(0,ox), top=Math.max(0,oy);
    let right=Math.min(parent.innerWidth,ox+Math.min(innerWidth,frame.clientWidth));
    let bottom=Math.min(parent.innerHeight,oy+Math.min(innerHeight,frame.clientHeight));
    let uncertain=f.width!==frame.offsetWidth || f.height!==frame.offsetHeight;
    function clip(n,x,y) {
      for (;n;n=n.parentElement) {
        const s=n.ownerDocument.defaultView.getComputedStyle(n);
        const paint=/\b(paint|strict|content)\b/.test(s.contain);
        if (s.clipPath!=='none' || s.clip!=='auto' || s.maskImage!=='none') uncertain=true;
        if (!paint && s.overflowX==='visible' && s.overflowY==='visible') continue;
        if (s.transform!=='none' || s.borderRadius!=='0px') uncertain=true;
        const b=n.getBoundingClientRect(), l=x+b.left+n.clientLeft,t=y+b.top+n.clientTop;
        if (paint || s.overflowX!=='visible') {left=Math.max(left,l);right=Math.min(right,l+n.clientWidth);}
        if (paint || s.overflowY!=='visible') {top=Math.max(top,t);bottom=Math.min(bottom,t+n.clientHeight);}
      }
    }
    clip(el.parentElement,ox,oy);
    clip(frame.parentElement,0,0);
    const clipped=uncertain || r.left+ox<left || r.top+oy<top || r.right+ox>right || r.bottom+oy>bottom;
    return {x:r.x+ox+parent.scrollX, y:r.y+oy+parent.scrollY,
      left:left+parent.scrollX,top:top+parent.scrollY,right:right+parent.scrollX,bottom:bottom+parent.scrollY,
      docWidth:parent.document.documentElement.scrollWidth,docHeight:parent.document.documentElement.scrollHeight,
      width:r.width,height:r.height,inside,intersects,clipped,viewport:innerWidth,connected:el.isConnected};
  }
  return {
    init(sel,css) {
      selector=sel;
      el=document.querySelector(sel);
      if (!el) return false;
      freeze.replaceSync(css);
      scan(document,true);
      sheets=sheetSnapshot();
      return true;
    },
    baseStyle(){
      return document.querySelector(selector)===el ? __devtool_designlib.styleFor(selector) : null;
    },
    reset(){
      for (const restore of undo.reverse()) restore();
      undo.length=forced.length=containers.length=checks.length=0;
      drain();
      return true;
    },
    watch, motion, containers,
    get element(){return el;}, forced, apply, canonicalRules, verify, settle, geometry
  };
})();
