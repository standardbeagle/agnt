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
  let scanLimit=false;
  function scan(start, initial=false) {
    if (scanLimit) return;
    let remaining=50000;
    const pending=[start];
    for (let i=0;i<pending.length;i++) {
      const root=pending[i];
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
      for (let node=walker.nextNode();node;node=walker.nextNode()) {
        if (--remaining<0) { scanLimit=true; return; }
        if (node!==uiHost && node.shadowRoot) {
          if (pending.length>=512) { scanLimit=true; return; }
          pending.push(node.shadowRoot);
        }
      }
    }
    // Validate the complete traversal before adopting sheets or
    // subscribing. Count detached roots still retained by observers.
    const fresh=pending.filter(root=>!watched.has(root));
    if (roots.length+fresh.length>512) { scanLimit=true; return; }
    for (const root of fresh) {
      if (!initial) mutated = true; // Includes attachment to an existing host.
      watched.add(root);
      roots.push(root);
      if (root !== document) root.adoptedStyleSheets.push(freeze);
      const observer = new MutationObserver(records => { if (records.some(pageMutation)) mutated = true; });
      observer.observe(root, {subtree:true, childList:true, attributes:true, characterData:true});
      observers.push(observer);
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
    let own = true, clean = true;
    for (const observer of observers) {
      for (const record of observer.takeRecords()) {
        if (own && record.type === 'attributes' && record.target === node && record.attributeName === attribute)
          own = false;
        else if (pageMutation(record)) { mutated = true; clean = false; }
      }
    }
    return clean;
  }
  function snapshot(node, name) {
    const previous = node.getAttribute(name);
    undo.push(() => write(node,name,() => {
      if (previous === null) node.removeAttribute(name);
      else node.setAttribute(name, previous);
    }));
  }
  // In quirks mode a bare :hover or :active matches only links. Any other
  // pseudo-class in the compound lifts that.
  const pseudoOn = (n,pseudo) => n.matches(pseudo+':nth-child(n)');
  // Composed ancestry also covers slotted light-DOM examples.
  const parentOf = n => n.assignedSlot || n.parentElement || n.getRootNode().host;
  function resolve(anchor, path) {
    if (anchor === 'self') return el;
    if (anchor === 'host') return el.getRootNode().host || 'needs host';
    if (anchor.startsWith('ancestor(')) {
      const sel = anchor.slice(9,-1);
      // The nearest matching ancestor may have the wrong relationship
      // to the example. S1's witness path binds :scope to the candidate.
      for (let n=parentOf(el); n; n=parentOf(n)) {
        if (!n.matches(sel)) continue;
        if (!path || Array.from(n.querySelectorAll(path)).includes(el)) return n;
        // querySelectorAll cannot cross a slot or shadow boundary.
        if (path===':scope *' || (path===':scope > *' && n===parentOf(el))) return n;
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
  const sizeType = s => s.containerType.split(/\s+/).some(t=>t==='inline-size'||t==='size');
  // getRandomValues is available even on HTTP origins without Web Crypto's
  // secure-context methods.
  const uniqueName = () => 'data-agnt-'+Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16)).join('-');
  function container(name) {
    for (let n=parentOf(el); n; n=parentOf(n)) {
      const s=getComputedStyle(n);
      if (sizeType(s) &&
          (name === '*' || s.containerName.split(/\s+/).includes(name))) return n;
    }
  }
  // Install the rule before observation. Editing even an adopted sheet
  // during a capture triggers inspector stylesheet-change notifications.
  // Each node gets a fresh name, never a style or class attribute.
  const sizing = new Map(), sizeSheets=new Set();
  function prepareSizing(node) {
    const root=node.getRootNode();
    const name=uniqueName();
    const selector='['+name+']';
    const sheet=new CSSStyleSheet();
    sheet.replaceSync(selector+'{inline-size:attr('+name+' px)!important}');
    sizeSheets.add(sheet);
    sizing.set(node,{root,sheet,name,selector});
    root.adoptedStyleSheets.push(sheet);
  }
  function sizeContainer(c,lo,hi) {
    const entry=sizing.get(c);
    if (!entry) return false;
    const {root,sheet,name,selector}=entry;
    if (root.querySelector(selector) || !sheet.cssRules[0]?.style.inlineSize) return false;
    let parent=parentOf(c);
    while (parent && ['contents','inline'].includes(getComputedStyle(parent).display)) parent=parentOf(parent);
    if (!parent && c!==document.documentElement) return false;
    const padding=s=>parseFloat(s.paddingLeft)+parseFloat(s.paddingRight);
    const edges=s=>padding(s)+parseFloat(s.borderLeftWidth)+parseFloat(s.borderRightWidth);
    const s=getComputedStyle(c);
    const extra=s.boxSizing==='border-box' ? edges(s) : 0;
    const available=Math.floor(Math.min(viewport(document).clientWidth,
      parent ? parent.clientWidth-padding(getComputedStyle(parent)) : viewport(document).clientWidth)-edges(s));
    const upper=Math.max(lo,Math.min(hi,available));
    const requested=Math.round((lo+upper)/2);
    const size=String(requested+extra);
    const unique=()=>{
      const matches=root.querySelectorAll(selector);
      return matches.length===1 && matches[0]===c && c.getAttribute(name)===size;
    };
    snapshot(c,name);
    if (!write(c,name,()=>c.setAttribute(name,size))) return false;
    // Both measurement passes must see the requested content box.
    // Computed sizes retain layout fractions. clientWidth rounds to a
    // CSS pixel and excludes classic scrollbars.
    checks.push(['container size',()=>{
      const actual=getComputedStyle(c);
      const width=parseFloat(actual.inlineSize)-(actual.boxSizing==='border-box' ? edges(actual) : 0);
      return unique() && c.isConnected && actual.writingMode==='horizontal-tb' &&
        Math.abs(width-requested)<=1/64 && (c===document.documentElement || Math.abs(c.clientWidth-padding(actual)-requested)<=0.5+1/64);
    }]);
    return unique();
  }
  function apply(changes) {
    const pseudos = new Map(), bounds = new Map();
    for (const {Anchor:a, Kind:k, Name:name, Value:v, Operation:op, Path:path} of changes) {
      if (k === 'media' || k === 'container') continue;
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
        const old=node.getAttribute(name);
        const matches=()=>op==='absent' ? !node.hasAttribute(name) : op==='present' ? node.hasAttribute(name) :
          op==='=' ? node.getAttribute(name)===v : node.matches('['+CSS.escape(name)+op+'"'+CSS.escape(v)+'"]');
        const satisfied=matches();
        // Verify the original tokens too, even after a page reaction that
        // leaves the requested token in place.
        const tokens=op==='~=' && old ? old.split(/[\t\n\f\r ]+/).filter(Boolean) : [];
        checks.push([a+' attribute '+name,()=>node.isConnected && matches() &&
          (!satisfied || node.getAttribute(name)===old) &&
          tokens.every(t=>node.matches('['+CSS.escape(name)+'~="'+CSS.escape(t)+'"]'))]);
        if (satisfied) continue;
        snapshot(node,name);
        write(node, name, () => {
          if (op==='absent') node.removeAttribute(name);
          else if (op==='present') node.setAttribute(name,'');
          else if (op==='~=' && old) node.setAttribute(name,old+' '+v);
          else node.setAttribute(name,v);
        });
      } else if (k === 'pseudo' || k === 'keyboard-focus') {
        const names=k === 'keyboard-focus' ? ['focus','focus-visible'] : [name];
        for (const n of names)
          checks.push([a+' :'+n,()=>node.isConnected && pseudoOn(node,':'+n)===(v==='on')]);
        if (v === 'on') {
          if (!pseudos.has(node)) pseudos.set(node,new Set());
          for (const n of names) pseudos.get(node).add(n);
        }
      } else return {reason:'not forceable'};
    }
    // Different names (including the unnamed query) can resolve to the
    // same node. Keep the per-query order for CDP proof, but resize once.
    for (const {Kind, Anchor, MinWidth, MaxWidth} of changes) {
      if (Kind !== 'container') continue;
      const c=container(Anchor);
      if (!c) return {reason:'needs container ' + Anchor};
      if (!sizing.has(c)) return {reason:'container sizing limit'};
      if (!MinWidth || !MaxWidth || getComputedStyle(c).writingMode !== 'horizontal-tb')
        return {reason:'container query not supported'};
      const [lo,hi]=bounds.get(c) || [1,10000];
      bounds.set(c,[Math.max(lo,MinWidth),Math.min(hi,MaxWidth)]);
      containers.push(c);
    }
    if (bounds.size) {
      const reason='container not sizable';
      try {
        // Adding one attribute leaves tree structure intact. Even inside
        // :has(), nesting and wildcard namespaces, an attribute selector
        // must name its local part. CSSOM serializes our ASCII identifier
        // literally. Refuse a mention anywhere, including attr() values.
        statePredicates(true);
        // CDP proof uses query order, sizing uses composed ancestry.
        // A child's available width depends on its resized parent.
        const ordered=[];
        for (let n=parentOf(el);n;n=parentOf(n)) if (bounds.has(n)) ordered.push(n);
        if (ordered.length!==bounds.size) return {reason};
        for (const c of ordered.reverse()) {
          const [lo,hi]=bounds.get(c);
          if (lo>hi) return {reason:'contradictory'};
          if (!sizeContainer(c,lo,hi)) return {reason};
        }
      } catch (_) { return {reason}; }
    }
    for (const {Exclusive:group} of changes) {
      if (!group) continue;
      const conflict=()=>group.filter(name=>el.classList.contains(name));
      const active=conflict();
      if (active.length>1) return {reason:'exclusive classes '+active.join(' ')};
      checks.unshift([()=> 'exclusive classes '+conflict().join(' '),()=>conflict().length<=1]);
    }
    for (const node of pseudos.keys()) forced.push(node);
    return {pseudos:Array.from(pseudos.values(), set=>Array.from(set))};
  }
  // Inspector selector text can retain authored quotes and combinator
  // spacing. Serialise through the same CSSOM as S1. Never install this sheet.
  function scopeText(rule) {
    return '@scope'+(rule.start ? ' ('+rule.start+')' : '')+(rule.end ? ' to ('+rule.end+')' : '');
  }
  function canonicalRules(rules,expand=true) {
    const sheet = new CSSStyleSheet();
    function parse(text) {
      sheet.replaceSync(text + '{}');
      return sheet.cssRules.length === 1 ? sheet.cssRules[0] : null;
    }
    function selector(text,relative) {
      if (relative) sheet.replaceSync('*{'+text+'{} }');
      const rule=relative ? sheet.cssRules[0]?.cssRules[0] : parse(text);
      return rule instanceof CSSStyleRule ? rule.selectorText : text;
    }
    for (const r of rules) {
      let parent='';
      r.at = r.at?.map(at => {
        if (!at.startsWith('@')) {
          const part=selector(at,!!parent);
          parent=__agnt_cssstates.nested(part,parent);
          return part;
        }
        if (/^@scope(?: |$)/.test(at)) {
          const rule=parse(at);
          return globalThis.CSSScopeRule && rule instanceof CSSScopeRule ? scopeText(rule) : at;
        }
        if (!/^@(media|container|supports) /.test(at)) return at;
        const rule = parse(at);
        return rule?.conditionText ? at.slice(0, at.indexOf(' ')+1) + rule.conditionText : at;
      });
      // S1 expands nesting into the selector. For source lookup keep
      // the CSSOM path intact until the authored rule is identified.
      r.selector=selector(r.selector,!!parent);
      if (parent && expand) {
        r.selector=selector(__agnt_cssstates.nested(r.selector,parent),false);
        r.at=r.at.filter(at=>at.startsWith('@'));
      }
    }
    return rules;
  }
  // Resolve CDP's transient sheet handles to S1's CSSOM identities.
  // Equal selector lists in one sheet are ordered by authored source
  // position, and only paired when the entire group can be accounted for.
  const owners=new Map();
  function bindSheet(id,node) { owners.set(id,node.sheet); }
  function bindAdopted(id,text) {
    const parsed=new CSSStyleSheet();
    parsed.replaceSync(text);
    const rules=Array.from(parsed.cssRules,r=>r.cssText);
    const candidates=new Set();
    for (const root of roots) for (const sheet of root.adoptedStyleSheets) {
      if (sizeSheets.has(sheet) || sheet.disabled) continue;
      if (rules.length===sheet.cssRules.length && rules.every((r,i)=>r===sheet.cssRules[i].cssText))
        candidates.add(sheet);
    }
    if (candidates.size!==1) return '';
    const sheet=candidates.values().next().value;
    owners.set(id,sheet);
    return sheet===freeze ? 'freeze' : 'author';
  }
  // Keep sheet identities across declaration experiments and app edits.
  // Resolve the live selector and index every time. The independent watch
  // still vetoes purity for an edit anywhere in the sheet.
  const identify=__agnt_cssstates.sheetIdentity();
  function ruleSources(matches) {
    const index=new Map(), byURL=new Map();
    let remaining=50000;
    function visit(sheet,depth) {
      if (!sheet || sheet.disabled || index.has(sheet) || sizeSheets.has(sheet) || sheet===freeze) return;
      if (depth>64 || --remaining<0) throw Error('rule budget');
      const id=identify(sheet), lists=new Map();
      index.set(sheet,lists);
      if (sheet.href) {
        const url=sheet.href;
        byURL.set(url,byURL.has(url) ? null : sheet);
      }
      function walk(rules,path,depth) {
        if (depth>64) throw Error('rule depth');
        for (let i=0;i<rules.length;i++) {
          if (--remaining<0) throw Error('rule budget');
          const rule=rules[i], source=path+'.'+i;
          if (rule instanceof CSSStyleRule) {
            const key=rule.selectorText;
            if (!lists.has(key)) lists.set(key,[]);
            lists.get(key).push({source,rule_key:__agnt_cssstates.hash(source),rule});
          }
          if (rule instanceof CSSImportRule) visit(rule.styleSheet,depth+1);
          else if (rule.cssRules) walk(rule.cssRules,source,depth+1);
        }
      }
      walk(sheet.cssRules,id,depth);
    }
    for (const root of roots)
      for (const sheet of [...root.styleSheets,...root.adoptedStyleSheets]) visit(sheet,0);
    const groups=new Map();
    const result=Array(matches.length).fill(null);
    for (const [i,m] of canonicalRules(matches,false).entries()) {
      const sheet=owners.get(m.sheet) || byURL.get(m.url);
      const candidates=index.get(sheet)?.get(m.selector);
      if (!candidates) continue;
      if (!groups.has(candidates)) groups.set(candidates,[]);
      groups.get(candidates).push({...m,i});
    }
    function assign(candidates,items) {
      if (candidates.length!==items.length) return;
      items.sort((a,b)=>a.line-b.line || a.column-b.column);
      if (items.length>1 && items.some((m,i)=>m.line<0 ||
          i && m.line===items[i-1].line && m.column===items[i-1].column)) return;
      items.forEach(({i},j)=>{
        const {source,rule_key}=candidates[j];
        result[i]={source,rule_key};
      });
    }
    function context(rule) {
      const path=[];
      for (let r=rule.parentRule;r;r=r.parentRule) {
        if (r instanceof CSSMediaRule) path.push('@media '+r.conditionText);
        else if (r instanceof CSSContainerRule) path.push('@container '+r.conditionText);
        else if (r instanceof CSSSupportsRule) path.push('@supports '+r.conditionText);
        else if (r instanceof CSSLayerBlockRule) path.push(('@layer '+r.name).trim());
        else if (globalThis.CSSScopeRule && r instanceof CSSScopeRule)
          path.push(scopeText(r));
        else if (globalThis.CSSStartingStyleRule && r instanceof CSSStartingStyleRule) path.push('@starting-style');
        else if (r instanceof CSSStyleRule) path.push(r.selectorText);
        else return null;
      }
      return JSON.stringify(path.reverse());
    }
    for (const [candidates,items] of groups) {
      if (candidates.length===items.length && (items.length===1 || items.every(m=>m.line>=0))) {
        assign(candidates,items);
        continue;
      }
      // insertRule can omit source ranges, even for wholly active groups.
      // Partition by the full CSSOM path before requiring positions.
      const byPath=Map.groupBy(candidates,c=>context(c.rule));
      for (const [path,matches] of Map.groupBy(items,m=>JSON.stringify(m.at || [])))
        assign(byPath.get(path) || [],matches);
    }
    return result;
  }
  // Names author CSS reads at cascade time. A dashed name right after an
  // opening parenthesis covers var(--x), style(--x: v) and
  // style((--a) and (--b)); attr(name) reads an attribute. CSSOM keeps
  // these values as authored, so resolve identifier escapes first.
  const ident=String.raw`(?:\\[\da-fA-F]{1,6}[ \t\n]?|\\[^\n\da-fA-F]|[-\w\P{ASCII}])`;
  const propertyRead=new RegExp(String.raw`\(\s*(--${ident}*)`,'gu');
  const attributeRead=new RegExp(String.raw`\battr\(\s*(?:(?:\*|${ident}+)?\|)?(${ident}+)`,'giu');
  const unescape=name=>name.replace(/\\(?:([\da-fA-F]{1,6})[ \t\n]?|(.))/gsu,(_,hex,c)=>{
    if (!hex) return c;
    const n=parseInt(hex,16);
    return String.fromCodePoint(n && n<=0x10FFFF && (n<0xD800 || n>0xDFFF) ? n : 0xFFFD);
  });
  function references(text,vars,attrs) {
    for (const [,name] of text.matchAll(propertyRead)) vars.add(unescape(name));
    for (const [,name] of text.matchAll(attributeRead)) attrs.add(unescape(name).toLowerCase());
  }
  // Use the *predicates* in author selectors. A generated ID or data
  // timestamp must not invalidate a replacement unless CSS distinguishes
  // the two values. CSSOM normalizes attribute strings and escapes. Let
  // matches handle case folding, operators and escaped names, including
  // tests inside :not(), :is(), :host() and inactive conditional rules.
  // Also collect the custom properties and attributes author CSS reads.
  function statePredicates(sizingCheck=false) {
    let structural=false, relational=false;
    const qualified=new Set(), vars=new Set();
    const tests=new Set(), seen=new Set();
    let remaining=50000;
    function add(text) {
      relational ||= /:has\(/i.test(text);
      structural ||= relational || /[+~](?!=)|:(?:empty\b|(?:nth-(?:last-)?|first-|only-|last-)(?:child|of-type)\b)/i.test(text);
      // Consume quoted strings and escapes as units, never as selectors.
      const tokens=/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[(?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'\\])*\]|[.#](?:[-\w\P{ASCII}]|\\(?:[\da-fA-F]{1,6}\s?|.))+/gu;
      for (const [token] of text.matchAll(tokens)) {
        // matches() has no stylesheet namespace map. Compare the
        // namespace and value of each candidate attribute privately.
        const ns=/^\[\s*(?:\*|(?:\\.|[-\w\P{ASCII}])+)?\|([^=\s~|^$*\]]+)/u.exec(token);
        if (ns) qualified.add(ns[1].toLowerCase());
        else if ('[.#'.includes(token[0])) tests.add(token);
        if (tests.size+qualified.size>8192) throw RangeError();
      }
    }
    function visit(list,depth) {
      if (depth>64) throw RangeError();
      for (const rule of list) {
        if (--remaining<0) throw RangeError();
        if (sizingCheck) {
          const text=rule.cssText.toLowerCase();
          if (text.includes('data-agnt-'))
            for (const {name} of sizing.values()) if (text.includes(name)) throw Error('collision');
        } else {
          if (rule instanceof CSSStyleRule) add(rule.selectorText);
          // A grouping rule adds its own declarations and condition
          // (style() queries). Its children are visited below.
          references(rule.cssRules ? (rule.style?.cssText ?? '')+' '+(rule.conditionText ?? '') : rule.cssText,vars,qualified);
          if (tests.size+qualified.size>8192 || vars.size>8192) throw RangeError();
        }
        if (globalThis.CSSScopeRule && rule instanceof CSSScopeRule) add(scopeText(rule));
        if (rule instanceof CSSImportRule) sheet(rule.styleSheet,depth+1);
        else if (rule.cssRules) visit(rule.cssRules,depth+1);
      }
    }
    function sheet(s,depth) {
      if (!s || s.disabled || seen.has(s) || s===freeze || sizeSheets.has(s)) return;
      seen.add(s);
      visit(s.cssRules,depth);
    }
    for (const root of roots)
      for (const s of [...root.styleSheets,...root.adoptedStyleSheets]) sheet(s,0);
    return {tests:[...tests].sort(),structural,relational,qualified,vars};
  }
  let predicates;
  function startingState() {
    try {
      predicates ??= statePredicates();
      const {tests,structural,relational,qualified,vars}=predicates;
      const values=[], inline=[];
      // A state rule can consume values on the subject, its composed
      // ancestors and its subtree that leave the unchanged example alike.
      const lineage=new Set();
      for (let n=el;n;n=parentOf(n)) lineage.add(n);
      let nodes=512, work=2000000, units=65536;
      const charge=value=>{
        if ((units-=value.length+1)<0) throw RangeError();
        values.push(value);
      };
      // Parsed declarations, so serialisation and order do not matter.
      // A longhand pending var() substitution reads as empty: keep the
      // canonical text too, which can refuse on order but never miss.
      function inputs(n,at) {
        const s=n.style, decls=[], read=new Set(), attrs=[], animations=[];
        let pending=false;
        for (let i=0;i<(s?.length ?? 0);i++) {
          if (--work<0) throw RangeError();
          const name=s[i], value=s.getPropertyValue(name), refs=new Set();
          references(value,refs,read);
          pending ||= !value && !name.startsWith('--');
          decls.push({name,text:[value,s.getPropertyPriority(name)],refs});
        }
        if (pending) {
          const refs=new Set();
          references(s.cssText,refs,read);
          decls.push({name:'',text:[s.cssText],refs});
        }
        decls.sort((a,b)=>a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
        // attr() in an inline value reads this element's own attribute.
        if (read.size) for (const a of n.attributes) {
          if (--work<0) throw RangeError();
          if (read.has(a.localName.toLowerCase())) attrs.push([a.namespaceURI,a.localName,a.value]);
        }
        // A finished fill-forwards animation keeps its values, inherited
        // custom properties included. motion() refuses running ones.
        for (const a of n.getAnimations()) {
          if (--work<0) throw RangeError();
          const e=a.effect;
          animations.push([a.playState,e instanceof KeyframeEffect ?
            [e.pseudoElement,e.composite,e.getKeyframes(),e.getComputedTiming().progress] : null]);
        }
        if (decls.length || attrs.length || animations.length) inline.push({at,decls,attrs,animations});
      }
      function record(n,depth=0,inside=false) {
        if (--nodes<0 || (work-=tests.length+__agnt_cssstates.livePseudos.length)<0) throw RangeError();
        const matches=[];
        for (let i=0;i<tests.length;i++) if (n.matches(tests[i])) matches.push(i);
        // Properties need not reflect to attributes (e.g. a dirty checkbox).
        const live=__agnt_cssstates.livePseudos.filter(p=>pseudoOn(n,p));
        const attrs=[];
        if (qualified.size) for (const a of n.attributes) {
          if (--work<0) throw RangeError();
          if (qualified.has(a.localName.toLowerCase())) attrs.push([a.namespaceURI,a.localName,a.value]);
        }
        const value=JSON.stringify([n.localName,n instanceof HTMLElement ? '' : n.namespaceURI,depth,n===el,matches,live,attrs,
          structural && n.matches(':empty'),
          n.checked===true,n.indeterminate===true,n.disabled===true,n.open===true,n.selected===true]);
        charge(value);
        if (inside || lineage.has(n)) inputs(n,values.length-1);
      }
      function walk(root,depth,inside=false) {
        for (let n=root.firstElementChild;n;n=n.nextElementSibling) {
          record(n,depth,inside);
          walk(n,depth+1,inside || n===el);
        }
        if (root!==uiHost && root.shadowRoot) {
          values.push('|');
          walk(root.shadowRoot,depth+1,inside || root===el);
          values.push('/');
        }
      }
      if (relational) {
        // Even an ancestor's :has() can read a remote subtree.
        walk(document,0);
      } else if (structural) {
        // Compare sibling order at every anchor, and the subject subtree.
        for (let n=el;n;n=parentOf(n)) {
          values.push('|');
          for (let peer=n.parentNode.firstElementChild;peer;peer=peer.nextElementSibling) {
            if (peer===n) values.push('>');
            record(peer);
          }
        }
        walk(el,1,true);
      } else {
        record(el);
        for (let n=parentOf(el);n;n=parentOf(n)) record(n);
        values.push('|');
        for (let n=el.previousElementSibling;n;n=n.previousElementSibling) record(n);
        // A descendant can match only once the state is active
        // (.b:hover .icon.on).
        values.push('|');
        walk(el,1,true);
      }
      // A custom property counts only when author CSS or a compared
      // inline declaration reads it, so --b counts for a compared
      // --a: var(--b). Ordinary declarations always count: inherit,
      // currentColor, em and % let any state rule consume them.
      const custom=new Map(), queue=[...vars], known=new Set();
      const use=d=>{ d.used=true; queue.push(...d.refs); };
      for (const {decls} of inline) for (const d of decls) {
        if (!d.name.startsWith('--')) use(d);
        else if (custom.has(d.name)) custom.get(d.name).push(d);
        else custom.set(d.name,[d]);
      }
      while (queue.length) {
        const name=queue.pop();
        if (known.has(name)) continue;
        known.add(name);
        for (const d of custom.get(name) || []) use(d);
      }
      for (const {at,decls,attrs,animations} of inline) {
        const used=decls.filter(d=>d.used).map(d=>[d.name,...d.text]);
        if (used.length || attrs.length || animations.length) charge(JSON.stringify([at,used,attrs,animations]));
      }
      return {value:values.join('\n')};
    } catch (err) {
      return {reason:err instanceof RangeError ? 'starting state budget' : 'starting state unreadable'};
    }
  }
  function verify() {
    for (const [what, test] of checks) {
      try { if (test()) continue; } catch (_) { /* unsupported selector */ }
      return typeof what==='function' ? what() : 'not realised '+what;
    }
    return '';
  }
  async function settle(ms, editing=false, holdScroll=false) {
    if (el) scan(document);
    if (!holdScroll) el?.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    for(let i=0;i<2;i++) await new Promise(resolve=>requestAnimationFrame(resolve));
    await document.fonts.ready;
    if (ms) await new Promise(resolve=>setTimeout(resolve,ms));
    // For a declaration experiment the normal watch runs after restoration.
    if (el && !editing) watch();
    return true;
  }
  // Chrome's stylesheet events cover inspector edits. A script can also
  // edit a CSSRule in place without any DOM or inspector notification.
  function sheetSnapshot() {
    if (scanLimit) return null;
    const result=[];
    let remaining=4<<20;
    try {
      const seen=new Set();
      function visit(sheet) {
        if (!sheet || result.length>50000) return false;
        const href=sheet.href;
        remaining-=(href?.length || 0);
        if (remaining<0) return false;
        result.push(sheet,href);
        if (seen.has(sheet)) return true;
        seen.add(sheet);
        const media=sheet.media.mediaText;
        remaining-=media.length;
        if (remaining<0) return false;
        result.push(sheet.disabled,media);
        for (const rule of sheet.cssRules) {
          const text=rule.cssText;
          remaining-=text.length;
          if (remaining<0 || result.length>50000) return false;
          result.push(text);
          if (rule instanceof CSSImportRule && rule.styleSheet && !visit(rule.styleSheet)) return false;
        }
        return true;
      }
      for (const root of roots) {
        // Capture the charged values now. A host ID can change before
        // the asynchronous digest runs.
        const tag=root.host?.localName, id=root.host?.id;
        remaining-=(tag?.length || 0)+(id?.length || 0);
        if (remaining<0 || result.length>50000) return null;
        // Host IDs can be generated on each load. Selector-visible host
        // state is compared by startingState, independently of sheet text.
        result.push(root,tag,root.styleSheets.length,root.adoptedStyleSheets.length);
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
    for (let n=parentOf(el);n;n=parentOf(n))
      if (n.getAnimations().some(a=>a.playState!=='finished')) return true;
    for (const root of roots) {
      if (root===document) continue;
      for (const animation of root.getAnimations()) {
        if (animation.playState==='finished') continue;
        for (let n=animation.effect?.target;n;n=parentOf(n)) if (n===el) return true;
      }
    }
    for (const pseudo of [null,'::before','::after']) {
      const s=getComputedStyle(el,pseudo);
      if (s.animationName!=='none' ||
          (s.transitionProperty!=='none' &&
           [s.transitionDuration,s.transitionDelay].some(v=>v.split(',').some(t=>parseFloat(t)!==0)))) return true;
    }
    return false;
  }
  function hasFrame(root) {
    if (root.matches('iframe,frame,object,embed')) return true;
    for (const child of root.shadowRoot?.children || root.children)
      if (hasFrame(child)) return true;
    if (root instanceof HTMLSlotElement)
      for (const child of root.assignedElements()) if (hasFrame(child)) return true;
    return false;
  }
  function coveringSelector(hit) {
    if (hit.nodeType!==Node.ELEMENT_NODE) hit=hit.parentElement;
    for (let n=hit;n;n=parentOf(n)) if (n===el) return {};
    if (!hit) return {reason:'hit test unavailable'};
    // A label can collide even before truncation. Keep a private DOM path
    // across hosts, sibling positions and the cover's full identifying data.
    const path=[];
    let left=65536;
    for (let n=hit;n;n=n.parentElement || n.getRootNode().host) {
      let index=0;
      for (let p=n.previousElementSibling;p;p=p.previousElementSibling) index++;
      if (path.length>=512 || (left-=n.localName.length)<0) return {reason:'cover identity budget'};
      path.push([n.localName,index,!n.parentElement]);
    }
    const attrs=[];
    for (const {name,value} of hit.attributes) {
      if ((left-=name.length+value.length)<0) return {reason:'cover identity budget'};
      attrs.push([name,value]);
    }
    attrs.sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0);
    const label=hit.id ? '#'+CSS.escape(hit.id.slice(0,200)) :
      hit.localName+(hit.classList.length ? '.'+CSS.escape(hit.classList[0].slice(0,200)) : '');
    let ancestor=false;
    for (let n=parentOf(el);n;n=parentOf(n)) if (hit===n) ancestor=true;
    return {label,ancestor,identity:JSON.stringify([path,attrs])};
  }
  function foreignFrame(x,y,w,h) {
    const frame=window.frameElement, f=frame.getBoundingClientRect();
    function intersects(root,ox,oy) {
      for (const n of root.querySelectorAll('iframe,frame,object,embed')) {
        if (n===frame) continue;
        const b=n.getBoundingClientRect();
        if (b.width && b.height && b.right+ox>x && b.bottom+oy>y && b.left+ox<x+w && b.top+oy<y+h) return true;
      }
      return false;
    }
    return intersects(parent.document,0,0) ||
      roots.some(root=>intersects(root,f.left+frame.clientLeft,f.top+frame.clientTop));
  }
  // Suppress the entire composited subject without writing a DOM attribute
  // (which could match an author selector) or changing layout.
  // A filter establishes a containing block for positioned descendants.
  // Generated boxes have no JS rect, so refuse those conservatively.
  function inversionSafe(node=el, budget={left:50000}, absoluteBlock=false) {
    if (--budget.left<0) return false;
    const moves=s=>s.position==='fixed'||(s.position==='absolute' && !absoluteBlock);
    const style=getComputedStyle(node);
    if (node!==el && moves(style)) return false;
    // A positioned subject (or nearer positioned box) already contains
    // absolute children, including generated control decorations.
    if (style.position!=='static' && style.display!=='contents') absoluteBlock=true;
    for (const pseudo of ['::before','::after']) {
      const s=getComputedStyle(node,pseudo);
      if (s.content!=='none' && moves(s)) return false;
    }
    const children=node.shadowRoot?.children || (node instanceof HTMLSlotElement && node.assignedNodes().length
      ? node.assignedElements() : node.children);
    for (const child of children) if (!inversionSafe(child,budget,absoluteBlock)) return false;
    return true;
  }
  let suppression;
  function suppress(on,invert=false) {
    if (on) {
      // Forced colours can paint a white control on white paper. Invert
      // only its existing paint, never introduce a background or undo a
      // filter. Transparent pixels must stay transparent.
      if (invert && (getComputedStyle(el).filter!=='none' || !inversionSafe())) return false;
      const effect=invert ? {filter:'invert(1)'} : {opacity:0};
      suppression=el.animate([effect,effect],{duration:1,fill:'both'});
      suppression.pause();
      suppression.currentTime=0;
      return invert ? getComputedStyle(el).filter==='invert(1)' : getComputedStyle(el).opacity==='0';
    }
    suppression?.cancel();
    suppression=undefined;
    return true;
  }
  const viewport=doc=>doc.compatMode==='BackCompat' ? doc.body : doc.documentElement;
  function geometry(pad=0) {
    const r=el.getBoundingClientRect(), frame=window.frameElement;
    if (!frame || !frame.isConnected || !frame.checkVisibility({visibilityProperty:true,opacityProperty:true}))
      return {frameUnavailable:true};
    if (parent.scrollX || parent.scrollY) return {wrapperScrolled:true};
    const f=frame.getBoundingClientRect(), doc=document.documentElement;
    const view=viewport(document), outer=viewport(parent.document);
    const ox=f.left+frame.clientLeft, oy=f.top+frame.clientTop;
    // In RTL the initial viewport is the right edge. scrollX runs from
    // zero down to clientWidth-scrollWidth and can still be zero here.
    const scroll=document.scrollingElement || doc;
    const style=getComputedStyle(doc);
    const leftward=style.writingMode==='horizontal-tb' ? style.direction==='rtl' : style.writingMode.endsWith('-rl');
    const startX=leftward ? Math.min(0,view.clientWidth-scroll.scrollWidth) : 0;
    const inDocument=r.right+scrollX>startX && r.bottom+scrollY>0 &&
      r.left+scrollX<startX+scroll.scrollWidth && r.top+scrollY<scroll.scrollHeight;
    const intersects=inDocument &&
      r.right>0 && r.bottom>0 && r.left<view.clientWidth && r.top<view.clientHeight;
    const inside=containers.every(node=>{
      const b=node.getBoundingClientRect();
      return node.isConnected && inDocument &&
        r.left>=b.left-1/64 && r.right<=b.right+1/64 && r.top>=b.top-1/64 && r.bottom<=b.bottom+1/64;
    });
    let left=Math.max(0,ox), top=Math.max(0,oy);
    let right=Math.min(outer.clientWidth,ox+Math.min(view.clientWidth,frame.clientWidth));
    let bottom=Math.min(outer.clientHeight,oy+Math.min(view.clientHeight,frame.clientHeight));
    let uncertain=false;
    let transformed=false, subjectTransform=false, transparent=false, masked=false;
    function clip(subject,x,y) {
      let positioned='';
      for (let n=subject;n;n=parentOf(n)) {
        const s=n.ownerDocument.defaultView.getComputedStyle(n);
        if (s.display==='contents') continue;
        // Client offsets are untransformed CSS pixels. Never combine
        // them with transformed ancestor or proxy-frame rectangles.
        if (s.transform!=='none' || s.translate!=='none' || s.scale!=='none' ||
            s.rotate!=='none' || s.perspective!=='none' || s.offsetPath!=='none' || parseFloat(s.zoom)!==1) {
          if (n===el) subjectTransform=true;
          else transformed=true;
        }
        const paint=s.contentVisibility==='auto' || /\b(paint|strict|content)\b/.test(s.contain);
        // Overflow between a positioned box and its containing block
        // does not clip it. A positioned ancestor also establishes an
        // absolute containing block, but not a fixed one.
        if (positioned && (paint || /\blayout\b/.test(s.contain) || s.filter!=='none' ||
            s.backdropFilter!=='none' || (positioned==='absolute' && s.position!=='static') ||
            /\b(transform|filter|perspective|contain|translate|rotate|scale)\b/.test(s.willChange))) positioned='';
        const escapes=positioned;
        if (!escapes && (s.position==='fixed' || s.position==='absolute')) positioned=s.position;
        if (/\bopacity\(0%?\)/.test(s.filter)) transparent=true;
        if (s.clipPath!=='none' || s.clip!=='auto' || s.maskImage!=='none') masked=true;
        if (n===subject) continue;
        // Root overflow is already bounded by the viewport. Its rect
        // scrolls while its client dimensions remain viewport-relative.
        if (escapes || n===n.ownerDocument.documentElement) continue;
        if (!paint && s.overflowX==='visible' && s.overflowY==='visible') continue;
        // With visible root overflow, the body's overflow propagates
        // to the viewport unless containment disables propagation.
        if (n===n.ownerDocument.body && s.display!=='none' && s.contain==='none' &&
            s.containerType==='normal' && s.contentVisibility==='visible') {
          const root=n.ownerDocument.defaultView.getComputedStyle(n.ownerDocument.documentElement);
          if (root.overflowX==='visible' && root.overflowY==='visible' && root.contain==='none' &&
              root.containerType==='normal' && root.contentVisibility==='visible') continue;
        }
        // clientWidth rounds. Keep the fractional padding box and
        // subtract only actual scrollbar gutters (whole CSS pixels).
        const b=n.getBoundingClientRect();
        const bl=parseFloat(s.borderLeftWidth), bt=parseFloat(s.borderTopWidth);
        const w=b.width-bl-parseFloat(s.borderRightWidth), h=b.height-bt-parseFloat(s.borderBottomWidth);
        const l=x+b.left+n.clientLeft,t=y+b.top+n.clientTop;
        const endX=l+w-Math.max(0,Math.round(w)-n.clientWidth);
        const endY=t+h-Math.max(0,Math.round(h)-n.clientHeight);
        if (s.borderRadius!=='0px') {
          // Corner squares conservatively enclose the clipping arcs.
          const rx=[ox+r.left-pad-l,endX-(ox+r.right+pad)];
          const ry=[oy+r.top-pad-t,endY-(oy+r.bottom+pad)];
          const length=(v,size)=>v.endsWith('%') ? size*parseFloat(v)/100 : v.endsWith('px') ? parseFloat(v) : Infinity;
          for (const [i,v] of [s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius].entries()) {
            const [h,k=h]=v.split(' ');
            if (rx[i===0 || i===3 ? 0 : 1]<length(h,b.width) && ry[i>>1]<length(k,b.height)) uncertain=true;
          }
        }
        if (paint || s.overflowX!=='visible') {left=Math.max(left,l);right=Math.min(right,endX);}
        if (paint || s.overflowY!=='visible') {top=Math.max(top,t);bottom=Math.min(bottom,endY);}
      }
    }
    clip(el,ox,oy);
    clip(frame,0,0);
    const clipped=masked || uncertain || r.left+ox<left || r.top+oy<top || r.right+ox>right || r.bottom+oy>bottom;
    return {x:r.x+ox+parent.scrollX, y:r.y+oy+parent.scrollY,
      left:left+parent.scrollX,top:top+parent.scrollY,right:right+parent.scrollX,bottom:bottom+parent.scrollY,
      docLeft:ox+startX-scrollX+parent.scrollX,docTop:oy-scrollY+parent.scrollY,
      docWidth:scroll.scrollWidth,docHeight:scroll.scrollHeight,
      invisible:transparent || !el.checkVisibility({visibilityProperty:true,opacityProperty:true}),masked,hasFrame:hasFrame(el),transformed,subjectTransform,hitX:r.x+ox,hitY:r.y+oy,
      width:r.width,height:r.height,inside,intersects,clipped,viewport:innerWidth,connected:el.isConnected};
  }
  return {
    init(sel,css) {
      selector=sel;
      el=__devtool_page.query(sel);
      if (!el) return false;
      // Distinguish the injected sheet even from an author sheet with
      // byte-identical freeze declarations. The marker cannot match.
      freeze.replaceSync(css+':not(*)['+uniqueName()+']{}');
      scan(document,true);
      if (scanLimit) return true; // sheetDigest will refuse the incomplete scan.
      const current=[], potential=[];
      for (let n=parentOf(el);n && current.length<32;n=parentOf(n)) {
        const style=getComputedStyle(n);
        if (sizeType(style)) current.push(n);
        else if (potential.length<32) potential.push(n);
      }
      // Reserve existing containers first. A class/attribute can make an
      // ordinary ancestor a query container during apply.
      for (const n of potential.slice(0,32-current.length)) prepareSizing(n);
      for (const n of current) prepareSizing(n);
      // Flush stylesheet activation before the inspector event fence.
      el.getBoundingClientRect();
      sheets=sheetSnapshot();
      return true;
    },
    baseStyle(){
      return __devtool_page.query(selector)===el ? __devtool_designlib.styleFor(selector) : null;
    },
    reset(){
      for (const restore of undo.reverse()) restore();
      undo.length=forced.length=containers.length=checks.length=0;
      drain();
      return true;
    },
    async sheetDigest() {
      if (!sheets) return '';
      // Compare contents and root boundaries across loads, never JS
      // object identities or per-session inspector IDs.
      // Only renderer-generated rule text contains random selector names.
      const generated=new Set(Array.from(sizeSheets,s=>s.cssRules[0]?.cssText));
      generated.add(freeze.cssRules[1].cssText);
      const data=JSON.stringify(sheets.map(v=>generated.has(v) ? ['generated'] : v instanceof CSSStyleSheet ? ['sheet'] :
        v instanceof Node ? ['root'] : v));
      if (!crypto.subtle) return data; // Go hashes the same bounded UTF-8 input.
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
      return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    },
    watch, motion, containers, coveringSelector, bindSheet, bindAdopted, ruleSources, startingState, foreignFrame, suppress,
    get element(){return el;}, forced, apply, canonicalRules, verify, settle, geometry
  };
})();
