(function () {
  'use strict';

  const pseudos = new Set(('hover focus focus-visible focus-within active disabled enabled checked ' +
    'indeterminate invalid valid required placeholder-shown open popover-open target visited read-only read-write').split(' '));
  const flags = ['off', 'on'];
  const branches = n => n.type === 'list' ? n.list : [n];
  const parts = n => n.type === 'compound' ? n.list : [n];
  const unescapeCSS = s => s.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, x) =>
    /^[0-9a-f]/i.test(x) ? String.fromCodePoint(parseInt(x, 16)) : x);
  // Parsel's name stops at the first CSS escape (e.g. hover\:bg-blue).
  const className = n => unescapeCSS(n.content.slice(1));
  const state = n => (n.type === 'pseudo-class' && pseudos.has(n.name)) ||
    (n.type === 'attribute' && ((n.operator && n.operator !== '=') || /^(aria-|data-|open$|disabled$|checked$|selected$|hidden$)/i.test(n.name)));

  function nested(text, parent) {
    if (!parent) return text;
    // Ignore escaped characters, strings and commas inside functional selectors.
    const ref = ':is(' + parent + ')';
    let used = false, result = '';
    let depth = 0, start = 0, size = 0;
    const list = [];
    (text + ',').replace(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[(),&]/g, (token, i) => {
      if (token === '(') depth++;
      if (token === ')') depth--;
      if (token === '&') {
        result += text.slice(start, i) + ref;
        if (result.length > 65536) throw Error('nesting');
        used = true;
        start = i + 1;
      } else if (token === ',' && !depth) {
        list.push((used ? '' : ref + ' ') + result + text.slice(start, i));
        size += list[list.length - 1].length;
        if (size > 65536) throw Error('nesting');
        used = false;
        result = '';
        start = i + 1;
      }
      return token;
    });
    return list.join(',');
  }

  function chain(n) {
    if (n.type !== 'complex') return [{nodes: parts(n)}];
    const left = chain(n.left);
    left[left.length - 1].op = n.combinator;
    return left.concat(chain(n.right));
  }

  function relational(n) {
    return n.type === 'complex' && [' ', '~', '+'].includes(n.combinator) &&
      n.right.type === 'universal' && n.left.type !== 'complex' && parts(n.left).some(state);
  }

  // Inline the stable :is(parent) introduced by nesting and Tailwind's
  // :is(:where(.peer):checked ~ .utility). Keep logical state lists together.
  function expand(seq, out, depth) {
    if (depth > 32 || out.length >= 256) throw Error('selector expansion');
    for (let i = 0; i < seq.length; i++) {
      const c = seq[i];
      for (const n of c.nodes) {
        if (!n.subtree || !['is','where','not'].includes(n.name)) continue;
        const args = branches(n.subtree);
        if (args.every(x => state(x) || (n.name === 'not' && x.type === 'class'))) continue;
        for (const arg of args) {
          const sub = chain(arg);
          if (relational(arg)) {
            sub[0].nodes = sub[0].nodes.map(x => state(x) ?
              Object.assign({}, x, {logic:n.name === 'not' ? 'none-of' : 'any-of'}) : x);
          }
          const last = sub[sub.length - 1];
          const rest = c.nodes.filter(x => x !== n);
          last.nodes = last.nodes.filter(x => x.type !== 'universal' || !rest.length).concat(rest);
          last.op = c.op;
          expand(seq.slice(0,i).concat(sub, seq.slice(i+1)), out, depth+1);
        }
        return;
      }
    }
    out.push(seq);
  }

  function inspect(n, info) {
    if (n.type === 'complex') {
      inspect(n.left, info);
      inspect(n.right, info);
    } else if (n.list) n.list.forEach(x => inspect(x, info));
    else if (n.type === 'pseudo-class' || n.type === 'pseudo-element') {
      if (/^(has|empty|nth-.*|(only|first|last)-(child|of-type))$/.test(n.name)) info.structural = true;
      if (['host','host-context','slotted'].includes(n.name)) {
        info.shadow = n;
        if (n.argument) n.subtree = parsel.parse(n.argument);
      }
      if (n.subtree) {
        if (n.name === 'not' && !branches(n.subtree).every(x => state(x) || x.type === 'class' || relational(x))) info.structural = true;
        inspect(n.subtree, info);
      }
    }
  }

  function splitCompound(c) {
    const stable = [], states = [], classes = [];
    let pseudoElement;
    for (const n of c.nodes) {
      if (n.type === 'pseudo-element') pseudoElement = n.name;
      else if (n.hostState || state(n)) states.push(n);
      else if (n.subtree && ['is','not','where'].includes(n.name)) {
        for (const arg of branches(n.subtree)) states.push(Object.assign({},arg,{logic:n.name === 'not' ? 'none-of' : 'any-of'}));
      } else if (n.type === 'class') classes.push(n);
      else stable.push(n);
    }
    return {stable, states, classes, pseudoElement, op:c.op};
  }

  function condition(n, anchor) {
    if (n.type === 'class') return {
      id:anchor+'.class.'+className(n), anchor, kind:anchor === 'self' ? 'class' : 'context',
      row:anchor === 'self' ? 5 : 'ctx', logic:n.logic, values:flags
    };
    const attr = n.type === 'attribute';
    const name = attr ? n.name.toLowerCase() : n.name;
    const value = attr && n.operator === '=';
    const keyboard = !attr && name === 'focus-visible' && anchor === 'self';
    const kind = attr ? (value ? 'attr-value' : 'attr-present') : (keyboard ? 'keyboard-focus' : 'pseudo');
    return {
      id: anchor + (keyboard ? '.keyboard-focus' : (attr ? '.attr.' : '.pseudo.') + name),
      attrValue:!!value, op:attr && !value ? n.operator : undefined,
      operatorValue:attr && n.operator && !value ? n.operator+unescapeCSS(n.value.replace(/^(['"])(.*)\1$/, '$2')) : undefined,
      anchor, kind: anchor === 'self' ? kind : 'context',
      values: value ? ['absent', unescapeCSS(n.value.replace(/^(['"])(.*)\1$/, '$2'))] : flags,
      row: anchor !== 'self' ? 'ctx' : attr ? 'attr' : 4, logic:n.logic
    };
  }

  // Sources retain the actual conditions, including conjunctions. Expose
  // the matching and alternative settings for each discrete feature.
  const mediaValues = new Map([
    ['prefers-color-scheme', ['absent','dark','light']],
    ['prefers-reduced-motion', ['no-preference','reduce']],
    ['forced-colors', ['active','none']],
    ['hover', ['hover','none']],
    ['pointer', ['coarse','fine','none']]
  ]);

  function environment(ctx) {
    const dims = [];
    for (const query of ctx.media) {
      for (const test of query.match(/\([^()]*\)/g) || []) {
        const body = test.slice(1,-1).trim().toLowerCase();
        const feature = body.split(':',1)[0].trim();
        const values = mediaValues.get(feature);
        if (values) {
          dims.push({id:'media.'+feature, kind:'media', anchor:'media', row:'at', values});
        } else if (/\b(?:min-|max-)?width\b/.test(body)) {
          dims.push({id:'media.width', kind:'media', anchor:'media', row:'at',
            values:[body.replace(/\s*([:<>]=?|=)\s*/g,'$1').replace(/\s+/g,' ')]});
        }
      }
    }
    for (const c of ctx.container) {
      dims.push({id:'container.'+(c.name || '*')+'.'+c.query, kind:'container', anchor:c.name || '*', row:'at', values:flags});
    }
    return dims;
  }

  function add(map, dim, selector, pseudoElement, rule) {
    let d = map.get(dim.id);
    if (!d) {
      d = Object.assign({prefixOnly:false, observedHere:false}, dim,
        {values:[], keys:new Set(), sources:new Set(), valueKeys:Object.create(null)});
      map.set(d.id,d);
    }
    if (dim.attrValue && !d.attrValue) {
      d.kind = dim.kind;
      d.attrValue = true;
      delete d.valueKeys.off;
      delete d.valueKeys.on;
    }
    if (dim.row === 5 && d.row === 6) d.row = 5;
    if (!dim.prefixOnly && !dim.contextOnly) {
      d.prefixOnly = d.contextOnly = false;
      d.baseClass = dim.baseClass;
    }
    if (dim.observedHere) d.observedHere = true;
    if (pseudoElement) d.pseudoElement = pseudoElement;
    if (dim.logic) d.logic = dim.logic;
    d.keys.add(rule);
    d.sources.add(selector + (dim.op ? ' [op='+dim.op+']' : ''));
    const values = !dim.attrValue && d.attrValue ? [] : dim.values;
    for (const value of dim.operatorValue ? values.concat(dim.operatorValue) : values) {
      (d.valueKeys[value] ||= new Set()).add(rule);
    }
  }

  function extract(opts) {
    opts = opts || {};
    const doc = document;
    const sheets = {read:0, unread:[], viaText:[]};
    const counts = {rules:0, notIndexed:0, unresolved:0, structural:0, unmatchedStatic:0, unresolvable:0,
      shadowScoped:0, shadowLocal:0, global:0, variantsCut:Math.max(0,(opts.variants || []).length-80)};
    const diagnostics = {global:[], structural:[], unmatchedStatic:[], unresolvable:[], pseudoElements:[], atRules:[], shadowScoped:[], shadowLocal:[]};
    function record(name, item) {
      counts[name] = (counts[name] || 0) + 1;
      if (diagnostics[name].length < 200) diagnostics[name].push(item);
      else counts[name+'Cut'] = (counts[name+'Cut'] || 0) + 1;
    }
    const limit = Math.min(50000, opts.maxRules == null ? 50000 : opts.maxRules);
    const known = new Set(opts.knownRules || []), keys = new Set();
    let spent = 0;
    const encoder = new TextEncoder();
    function bounded(s) {
      if (encoder.encode(s).length <= 200) return true;
      counts.overlong = (counts.overlong || 0) + 1;
      return false;
    }
    const variants = (opts.variants || []).slice(0,80).filter(v => bounded(v.family) && bounded(v.fp)).map(v => {
      const elements = new Set();
      for (const sel of v.examples) {
        try { const el = doc.querySelector(sel); if (el) elements.add(el); } catch (_) {}
      }
      const els = Array.from(elements);
      const common = new Set(els.length ? Array.from(els[0].classList).filter(x => els.every(e => e.classList.contains(x))) : []);
      const observed = new Set();
      for (const el of els) for (const name of el.classList) observed.add(name);
      return {family:v.family, fp:v.fp, els, common, observed, dims:new Map()};
    });

    function classify(seq, selector, ctx, root, rule, shadow) {
      const compounds = seq.map(splitCompound);
      const subject = compounds.pop();
      const {classes, stable, states, pseudoElement} = subject;
      const contexts = [];
      let prefix = '';
      for (const c of compounds) {
        const mods = c.classes.filter(n => /^(dark|light|is-.+|has-.+|theme-.+)$/.test(className(n)));
        const base = c.stable.concat(c.classes.filter(n => !mods.includes(n))).map(n => n.content).join('');
        const target = base || mods.map(n => n.content).join('') || '*';
        const anchor = c.op === '+' || c.op === '~' ?
          'sibling('+target+', '+(c.op === '+' ? 'adjacent' : 'general')+')' : 'ancestor('+target+')';
        for (const n of c.states.concat(mods)) contexts.push(condition(n,anchor));
        if (base || !mods.length) prefix += (base || '*') + (c.op === ' ' ? ' ' : ' '+c.op+' ');
      }
      if (pseudoElement) record('pseudoElements',{selector, part:pseudoElement});
      const typed = stable.some(n => n.type === 'type' || n.type === 'universal');
      if (!shadow && !classes.length && typed && stable.length === 1 && !compounds.length && states.length) {
        record('global',{selector,part:states.map(n => n.content).join('')});
        return true;
      }
      if (!shadow && !classes.length && !stable.length) return states.length ? 'unresolvable' : 'unmatchedStatic';
      const env = environment(ctx);
      const source = [...ctx.media.map(q => '@media '+q), ...ctx.container.map(c =>
        '@container '+c.name+' '+c.query), selector].join(' ');
      const names = classes.map(className);
      const match = names.length === 1 && names[0].match(/^(.+?)--(.+)$/);

      let owned = false;
      for (const v of variants) {
        const els = root === doc ? v.els : v.els.filter(e => shadow && shadow.name === 'slotted' ?
          e.assignedSlot && e.assignedSlot.getRootNode() === root &&
            (!shadow.slotSelector || e.assignedSlot.matches(shadow.slotSelector)) : root.host === e);
        if (!els.length) continue;
        const anchor = !match && (classes.find((n,i) => v.common.has(names[i]) && !/^(is-|has-)|--/.test(names[i])) ||
          classes.find((n,i) => v.common.has(names[i])));
        const mods = classes.filter(n => !anchor || n.content !== anchor.content);
        const standalone = !anchor && classes.length === 1;
        if (!anchor && classes.length > 1) continue;
        // Reject unrelated utility rules before parsing a candidate for each variant.
        if (standalone && !v.observed.has(names[0]) && !(match && v.observed.has(match[1]))) continue;
        const base = stable.map(n => n.content).join('') + (anchor ? anchor.content : '');
        const candidate = prefix + (base || '*');
        let observed = false, bem = false;
        try {
          if (!parsel.parse(candidate)) continue;
          const matches = els.filter(e => e.matches(candidate));
          if (!matches.length) continue;
          if (standalone) {
            observed = matches.some(e => e.classList.contains(names[0]));
            bem = !!match && matches.some(e => e.classList.contains(match[1]));
            if (!observed && !bem) continue;
          }
        } catch (_) { continue; }
        owned = true;
        const emit = template => {
          const dim = {...template};
          if (anchor) dim.baseClass = className(anchor);
          if (!anchor && bem && !observed) dim.prefixOnly = true;
          if (!anchor && !bem && !observed && !shadow && dim.row !== 6) dim.contextOnly = true;
          add(v.dims,dim,source,pseudoElement,rule);
        };
        for (const mod of mods) {
          const name = className(mod);
          emit({id:'self.class.'+name, kind:'class', anchor:'self', values:flags,
            row:anchor ? 5 : 6, prefixOnly:!anchor && bem && !observed,
            observedHere:standalone ? observed : els.some(e => e.classList.contains(name))});
        }
        for (const n of states) {
          if (n.type === 'attribute' && !n.operator && els.every(e => e.hasAttribute(n.name))) continue;
          emit(condition(n,'self'));
        }
        for (const dim of contexts) emit(Object.assign({},dim,{contextOnly:!anchor}));
        env.forEach(emit);
      }
      if (owned) return true;
      return states.length || contexts.length ? 'unmatched' : 'unmatchedStatic';
    }

    function selectorRule(ast, ctx, root, rule) {
      const info = {};
      inspect(ast, info);
      const selector = parsel.stringify(ast);
      if (info.structural) { record('structural',selector); return; }
      const seq = chain(ast);
      const shadow = info.shadow;
      if (shadow) {
        const subject = seq[seq.length-1];
        if (root === doc || !subject.nodes.includes(shadow) || shadow.name === 'host-context') {
          record('shadowScoped',selector);
          return;
        }
        const args = shadow.subtree ? parts(shadow.subtree) : [];
        const rest = subject.nodes.filter(n => n !== shadow);
        if (shadow.name === 'host') {
          // The host supplies the stable subject, even for an absent class.
          subject.nodes = rest.concat(args.map(n => n.type === 'class' ? {...n, hostState:true} : n));
        } else {
          shadow.slotSelector = rest.map(n => n.content).join('');
          subject.nodes = args;
        }
      } else if (root !== doc && !variants.some(v => v.els.includes(root.host))) {
        record('shadowLocal',selector);
        return;
      }
      const expanded = [];
      expand(seq,expanded,0);
      let owned = false, reason = 'unmatchedStatic';
      for (const branch of expanded) {
        const result = classify(branch,selector,ctx,root,rule,shadow);
        if (result === true) owned = true;
        else if (reason !== 'unresolvable') reason = result;
      }
      if (!owned && shadow) record('shadowScoped',selector);
      else if (!owned && reason === 'unmatched') counts.unmatched = (counts.unmatched || 0) + 1;
      else if (!owned) record(reason,selector);
    }

    function walk(rules, ctx, parent, root, path) {
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i], key = path+'.'+i;
        const type = r.constructor.name;
        if (type === 'CSSImportRule') {
          const media = r.media && r.media.mediaText;
          const imported = media ? Object.assign({},ctx,{media:ctx.media.concat(media)}) : ctx;
          if (r.styleSheet) sheet(r.styleSheet,root,imported);
          else unread(r.href);
        } else if (type === 'CSSStyleRule' || type === 'CSSNestedDeclarationsRule' || type === 'CSSNestedDeclarations') {
          if (!keys.has(key)) {
            if (keys.size >= 50000 || (!known.has(key) && spent >= limit)) {
              counts.notIndexed++;
              continue;
            }
            if (!known.has(key)) spent++;
          }
          keys.add(key);
          counts.rules = keys.size;
          let selector = null;
          try {
            if (parent === null) throw Error('unresolved parent');
            selector = type === 'CSSStyleRule' ? nested(r.selectorText,parent) : parent;
            if (!selector || selector.length > 65536) throw Error('nesting');
            for (const ast of branches(parsel.parse(selector))) selectorRule(ast,ctx,root,key);
          } catch (_) { selector = null; counts.unresolved++; }
          if (r.cssRules && r.cssRules.length) walk(r.cssRules,ctx,selector,root,key);
        } else if (['CSSMediaRule','CSSContainerRule','CSSSupportsRule','CSSLayerBlockRule','CSSScopeRule'].includes(type)) {
          const next = Object.assign({},ctx);
          if (type === 'CSSMediaRule') next.media = ctx.media.concat(r.conditionText);
          else if (type === 'CSSContainerRule') next.container = ctx.container.concat({name:r.containerName, query:r.containerQuery || r.conditionText});
          else record('atRules',r.cssText.split('{',1)[0].trim());
          walk(r.cssRules,next,parent,root,key);
        }
      }
    }

    // Compact fingerprints keep a large rule index within the CDP payload budget.
    function hash(text) {
      let a = 2166136261, b = 5381;
      for (let i = 0; i < text.length; i++) {
        a = Math.imul(a ^ text.charCodeAt(i),16777619);
        b = Math.imul(b,33) ^ text.charCodeAt(i);
      }
      return (a>>>0).toString(36)+'-'+(b>>>0).toString(36);
    }
    let owner = 0;
    function unread(name) {
      sheets.unread.push(name);
      counts.unread = sheets.unread.length;
    }

    // replaceSync discards imports. Follow CDP-provided text once per root
    // and context, including when imports form a cycle or a diamond.
    function textSheet(href, root, ctx, seen) {
      const text = opts.texts && opts.texts[href];
      if (typeof text !== 'string') { unread(href); return; }
      if (seen.has(href)) return;
      seen.add(href);
      let rules;
      try {
        const copy = new CSSStyleSheet();
        copy.replaceSync(text);
        rules = copy.cssRules;
      } catch (_) { unread(href); return; }
      sheets.viaText.push(href);
      const imports = /@import\s*(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s);]+))/gi;
      for (const m of text.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(imports)) {
        const raw = m[1] || m[2] || m[3];
        let child;
        try { child = new URL(raw,href).href; } catch (_) { unread(raw); continue; }
        textSheet(child,root,ctx,seen);
      }
      sheets.read++;
      walk(rules,ctx,'',root,hash(href));
    }

    function sheet(s, root, ctx) {
      const index = owner++;
      const media = s.media && s.media.mediaText;
      const next = media ? Object.assign({},ctx,{media:ctx.media.concat(media)}) : ctx;
      let rules;
      try { rules = s.cssRules; }
      catch (e) {
        if (e.name === 'SecurityError' && s.href) textSheet(s.href,root,next,new Set());
        else unread(s.href || 'inline:'+(s.ownerNode && s.ownerNode.localName || 'constructed')+'#'+index);
        return;
      }
      sheets.read++;
      const id = s.href ? hash(s.href) : 'inline:'+index+':'+hash(s.ownerNode && s.ownerNode.textContent ||
        Array.from(rules,r => r.cssText).join(''));
      walk(rules,next,'',root,id);
    }
    function visit(root) {
      for (const s of Array.from(root.styleSheets).concat(Array.from(root.adoptedStyleSheets || []))) {
        sheet(s,root,{media:[],container:[]});
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
    }
    visit(doc);
    return {...diagnostics,sheets,counts,spent,ruleKeys:Array.from(keys),variants:variants.map(v => {
      const focus = v.dims.get('self.pseudo.focus');
      const keyboard = v.dims.get('self.keyboard-focus');
      if (focus && keyboard) {
        for (const key of focus.keys) keyboard.keys.add(key);
        if (!focus.prefixOnly && !focus.contextOnly) {
          keyboard.prefixOnly = keyboard.contextOnly = false;
          keyboard.baseClass = focus.baseClass;
        }
        keyboard.valueKeys.off = keyboard.valueKeys.on = keyboard.keys;
        if (!keyboard.pseudoElement) keyboard.pseudoElement = focus.pseudoElement;
        for (const src of focus.sources) keyboard.sources.add(src);
        v.dims.delete(focus.id);
      }
      const dims = Array.from(v.dims.values()).filter(d => {
        if (!bounded(d.id) || !bounded(d.anchor) || !bounded(d.baseClass || '')) return false;
        d.valueRules = Object.create(null);
        for (const [value, keys] of Object.entries(d.valueKeys)) {
          if (!bounded(value)) { delete d.valueKeys[value]; continue; }
          // Keep operator evidence for a later page that adds equality values.
          const hidden = !d.attrValue && d.id.includes('.attr.') && value !== 'off' && value !== 'on';
          if (!hidden) {
            d.values.push(value);
            d.valueRules[value] = keys.size;
          }
          if (!hidden && keys.size === d.keys.size) delete d.valueKeys[value];
          else d.valueKeys[value] = Array.from(keys);
        }
        return d.values.length;
      }).sort((a,b) => a.id < b.id ? -1 : 1);
      for (const d of dims) {
        d.ruleKeys = Array.from(d.keys);
        d.rules = d.keys.size;
        d.sourcesTotal = d.sources.size;
        d.sources = Array.from(d.sources).slice(0,5);
        delete d.keys;
        delete d.op;
        delete d.operatorValue;
        if (!Object.keys(d.valueKeys).length) delete d.valueKeys;
        d.values.sort();
      }
      return {family:v.family,fp:v.fp,examples:v.els.length,anchors:Array.from(v.common).filter(bounded).sort(),dims};
    })};
  }
  window.__agnt_cssstates = {version:1, extract:extract};
})();
