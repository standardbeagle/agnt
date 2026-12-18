(function () {
  'use strict';

  const pseudos = new Set(('hover focus focus-visible focus-within active disabled enabled checked ' +
    'indeterminate invalid valid required placeholder-shown open popover-open target visited read-only read-write').split(' '));
  const flags = ['off', 'on'];
  const parts = n => n.type === 'compound' ? n.list : [n];
  const unescapeCSS = s => s.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, x) =>
    /^[0-9a-f]/i.test(x) ? String.fromCodePoint(parseInt(x, 16)) : x);
  // Parsel's name stops at the first CSS escape (e.g. hover\:bg-blue).
  const className = n => unescapeCSS(n.content.slice(1));
  const stateAttribute = name => /^(?:aria-|data-|(?:open|disabled|checked|selected|hidden|required|readonly|multiple|inert|dir|popover|contenteditable)$)/i.test(name);
  const state = n => (n.type === 'pseudo-class' && pseudos.has(n.name)) ||
    (n.type === 'attribute' && stateAttribute(n.name));
  const contextClass = n => /^(dark|light|is-.+|has-.+|theme-.+)$/.test(className(n));
  const maxBytes = 1536 * 1024;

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

  // Split before parsing so a parser error cannot discard another branch.
  function selectorList(text) {
    const result = [];
    let start = 0, depth = 0;
    for (const m of (text + ',').matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[(),]/g)) {
      if (m[0] === '(') depth++;
      if (m[0] === ')') depth--;
      if (!depth && m[0] === ',') {
        result.push(text.slice(start, m.index).trim());
        start = m.index + 1;
      }
    }
    return result;
  }

  function inspect(node, info, depth = 0) {
    if (depth > 64) throw Error('depth');
    if (node.left) inspect(node.left, info, depth + 1);
    if (node.right) inspect(node.right, info, depth + 1);
    if (node.list) for (const part of node.list) inspect(part, info, depth + 1);
    if (node.type !== 'pseudo-class' && node.type !== 'pseudo-element') return;
    if (/^(has|empty|nth-.*|(only|first|last)-(child|of-type))$/.test(node.name)) info.structural = true;
    if (['host', 'host-context', 'slotted'].includes(node.name)) {
      info.shadow = node;
      if (node.argument) node.subtree = parsel.parse(node.argument);
    }
    if (node.subtree) inspect(node.subtree, info, depth + 1);
  }

  function condition(node, anchor = 'self') {
    const attr = node.type === 'attribute';
    const name = attr ? node.name.toLowerCase() : node.type === 'class' ? className(node) : node.name;
    const keyboard = !attr && node.type === 'pseudo-class' && name === 'focus-visible' && anchor === 'self';
    const kind = attr ? (node.operator === '=' ? 'attr-value' : 'attr-present') :
      keyboard ? 'keyboard-focus' : node.type === 'class' ? 'class' : 'pseudo';
    const id = keyboard ? 'self.keyboard-focus' :
      anchor + '.' + (attr ? 'attr' : kind) + '.' + name;
    const dim = {id, anchor, kind: anchor === 'self' ? kind : 'context', values: flags, value: node.negated ? 'off' : 'on'};
    if (attr && node.operator) {
      const value = unescapeCSS(node.value.replace(/^(['"])(.*)\1$/, '$2'));
      if (node.operator === '=') {
        dim.attrValue = true;
        dim.values = ['absent', value];
        dim.value = value;
      } else {
        dim.operatorValue = node.operator + value;
      }
    }
    return dim;
  }

  // A term is one conjunction. Stable fragments follow the AST, including
  // functional boundaries. In particular, :is(A B) never becomes A outside :is.
  const term = () => ({stable: '', classes: [], dims: [], local: []});
  function join(a, b) {
    return {
      stable: a.stable + b.stable, classes: a.classes.concat(b.classes),
      dims: a.dims.concat(b.dims), local: a.local.concat(b.local),
      pseudoElement: a.pseudoElement || b.pseudoElement,
      typed: a.typed || b.typed, contextual: a.contextual || b.contextual,
      subject: a.subject || b.subject
    };
  }
  function product(left, right, combine = join) {
    if (left.length * right.length > 256) throw Error('expansion');
    return left.flatMap(a => right.map(b => combine(a, b)));
  }

  // Finish a compound only once its stable context anchor is known.
  function finish(t, op) {
    let anchor = 'self';
    if (op) {
      const base = (t.compound ?? t.stable) || t.local.filter(n => n.type === 'class').map(n => n.content).join('') || '*';
      const target = base.replace(/^:(?:where|is)\((\.[\w-]+)\)$/, '$1');
      anchor = op === '+' || op === '~' ?
        'sibling(' + target + ', ' + (op === '+' ? 'adjacent' : 'general') + ')' :
        'ancestor(' + target + ')';
    }
    return {...t, local: [], dims: t.dims.concat(t.local.map(n => condition(n, anchor)))};
  }

  function negative(node, op, depth) {
    const alternatives = expand(node.subtree, op, depth + 1, true);
    // A stable negation, e.g. :not([type=submit]), remains a constraint.
    if (alternatives.every(a => !a.local.length && !a.dims.length)) {
      return [{...term(), stable: node.content, subject: true}];
    }
    // NOT(A OR B) = NOT(A) AND NOT(B). A compound in an argument
    // in turn contributes alternatives, one per negated conjunct.
    let result = [term()];
    for (const a of alternatives) {
      // Local predicates still need the surrounding compound's anchor.
      const choices = a.local.map(n => {
        if (n.operator) throw Error('negated attribute comparison');
        return {...term(), local: [{...n, negated: !n.negated}]};
      });
      for (const d of a.dims) {
        if (d.attrValue || d.operatorValue) throw Error('negated attribute comparison');
        choices.push({...term(), dims: [{...d, value: d.value === 'off' ? 'on' : 'off'}]});
      }
      if (!choices.length) throw Error('mixed negation');
      result = product(result, choices);
    }
    return result;
  }

  function expand(node, op, depth = 0, negated = false) {
    if (depth > 32) throw Error('expansion depth');
    if (node.type === 'list') {
      const out = [];
      for (const arg of node.list) {
        out.push(...expand(arg, op, depth, negated));
        if (out.length > 256) throw Error('expansion');
      }
      return out;
    }
    if (node.type === 'complex') {
      const left = expand(node.left, node.combinator, depth);
      const right = expand(node.right, op, depth, negated);
      return product(left, right, (a, b) => {
        const lhs = finish(a, node.combinator);
        const combined = join(lhs, b);
        combined.contextual = true;
        combined.typed = b.typed;
        combined.subject = b.subject;
        combined.compound = b.stable;
        combined.stable = parsel.stringify({...node,
          left: {content: lhs.stable || '*'}, right: {content: b.stable || '*'}});
        return combined;
      });
    }
    if (node.type === 'compound') {
      let result = [term()];
      for (const n of node.list) result = product(result, expand(n, op, depth, negated));
      return result;
    }
    if (node.subtree && ['is', 'where'].includes(node.name)) {
      return expand(node.subtree, op, depth + 1, negated).map(a => ({
        ...a, stable: ':' + node.name + '(' + (a.stable || '*') + ')'
      }));
    }
    if (node.subtree && node.name === 'not') return negative(node, op, depth);
    const a = term();
    if (node.type === 'pseudo-element') a.pseudoElement = node.name;
    else if (state(node) || node.hostState || (node.type === 'class' && (negated || (op && contextClass(node))))) a.local.push(node);
    else if (node.type === 'class' && !op) a.classes.push(className(node));
    else {
      a.stable = node.content;
      a.subject = true;
      a.typed = node.type === 'type' || node.type === 'universal';
    }
    return [a];
  }

  const mediaValues = new Map([
    ['prefers-color-scheme', ['absent','dark','light']],
    ['prefers-reduced-motion', ['no-preference','reduce']],
    ['forced-colors', ['active','none']],
    ['hover', ['hover','none']],
    ['pointer', ['coarse','fine','none']]
  ]);

  function mediaCondition(query) {
    const dims = [];
    for (const test of query.toLowerCase().split(/\s+and\s+/)) {
      if (/^(all|screen)$/.test(test.trim())) continue;
      const match = /^\(([^()]+)\)$/.exec(test.trim());
      if (!match) return null;
      const body = match[1].trim().replace(/\s*([:<>]=?|=)\s*/g, '$1').replace(/\s+/g, ' ');
      const [feature, value] = body.split(':');
      const values = mediaValues.get(feature);
      if (values && values.includes(value)) {
        dims.push({id: 'media.' + feature, kind: 'media', anchor: 'media', values, value});
      } else if (/\b(?:min-|max-)?width\b/.test(body) && /[:<>=]/.test(body)) {
        dims.push({id: 'media.width', kind: 'media', anchor: 'media', values: [body], value: body});
      } else return null;
    }
    return dims;
  }

  // replaceSync drops imports. Consume strings as whole tokens, both when
  // stripping comments and when scanning for imports (also see sheetReference).
  function* imports(text) {
    text = text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
      token => token.startsWith('/*') ? ' ' : token);
    const pattern = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@import\b\s*(?:url\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^\s()"'\\])+)\s*\)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;"'])*)(?:;|$)/gi;
    for (const m of text.matchAll(pattern)) {
      if (!m[1] && !m[2]) continue;
      const url = (m[1] || m[2]).replace(/^(['"])(.*)\1$/, '$2');
      let rest = m[3].trim();
      const layer = /^layer\b(?:\(([^)]*)\))?/i.exec(rest);
      if (layer) rest = rest.slice(layer[0].length).trim();
      let supports;
      if (/^supports\(/i.test(rest)) {
        const group = parsel.gobbleParens(rest, 8);
        supports = group.slice(1, -1);
        rest = rest.slice(8 + group.length).trim();
      }
      yield {url, layer: layer && (layer[1] || ''), supports, media: rest};
    }
  }

  // Fixed-size keys keep even the full 50k accounting table below 1.5 MiB.
  function hash(text) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
      a = Math.imul(a ^ text.charCodeAt(i), 16777619);
      b = Math.imul(b, 33) ^ text.charCodeAt(i);
    }
    return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
  }

  function extract(opts = {}) {
    const sheets = {read: 0, unread: [], viaText: []};
    const counts = {rules: 0, notIndexed: 0, unresolved: 0, structural: 0, unmatchedStatic: 0,
      unresolvable: 0, shadowScoped: 0, shadowLocal: 0, global: 0};
    const diagnostics = {global: [], structural: [], unmatchedStatic: [], unresolvable: [], pseudoElements: [],
      atRules: [], atRulesSkipped: [], shadowScoped: [], shadowLocal: [], unresolved: [], 'media.unparsed': []};
    function count(name, n = 1) {
      counts[name] = (counts[name] || 0) + n;
    }
    function record(name, item) {
      count(name);
      if (diagnostics[name].length < 200) diagnostics[name].push(item);
      else count(name + 'Cut');
    }
    const limit = Math.min(50000, opts.maxRules ?? 50000);
    const known = new Set(opts.knownRules || []), keys = new Map();
    let spent = 0, recordBytes = 0, omittedBytes = 0;
    const encoder = new TextEncoder();
    const variants = [];
    count('variantsCut', Math.max(0, (opts.variants || []).length - 80));
    for (const v of (opts.variants || []).slice(0, 80)) {
      const elements = new Set();
      let unresolvedExamples = 0;
      for (const selector of v.examples || []) {
        let el;
        try { if (selector) el = document.querySelector(selector); } catch (_) { /* counted below */ }
        if (el) elements.add(el);
        else unresolvedExamples++;
      }
      count('unresolvedExamples', unresolvedExamples);
      const classCounts = new Map(), attrCounts = new Map();
      for (const el of elements) {
        for (const name of el.classList) classCounts.set(name, (classCounts.get(name) || 0) + 1);
        for (const name of el.getAttributeNames()) {
          if (stateAttribute(name)) attrCounts.set(name, (attrCounts.get(name) || 0) + 1);
        }
      }
      count('classCountsCut', Math.max(0, classCounts.size - 64));
      variants.push({family: v.family, fp: v.fp, els: Array.from(elements), observed: classCounts, examples: elements.size,
        unresolvedExamples, classCounts: Object.fromEntries(Array.from(classCounts).slice(0, 64)),
        attrCounts: Object.fromEntries(attrCounts), records: [], total: 0});
    }

    function classify(t, selector, ctx, root, rule, shadow, slotSelector, emitted) {
      const names = Array.from(new Set(t.classes));
      const dims = finish(t).dims;
      if (!shadow && !names.length && t.typed && !t.contextual && dims.length &&
          /^(?:\*|[\w-]+)$/.test(t.stable)) {
        record('global', {selector, part: selector.slice(t.stable.length)});
        return true;
      }
      if (!shadow && !names.length && !t.subject) return dims.length ? 'unresolvable' : 'unmatchedStatic';
      const candidate = t.stable || '*';
      const block = names.length === 1 && names[0].match(/^(.+?)--.+$/);
      let owned = false;
      try {
        if (!parsel.parse(candidate)) throw Error('candidate');
        for (const v of variants) {
          // Most utility selectors have no class in this sample.
          if (names.length && !names.some(name => v.observed.has(name)) && !(block && v.observed.has(block[1]))) continue;
          const carried = Object.create(null);
          let matched = 0, prefix = 0;
          for (const el of v.els) {
            if (shadow?.name === 'slotted') {
              const slot = el.assignedSlot;
              if (slot?.getRootNode() !== root || (slotSelector && !slot.matches(slotSelector))) continue;
            } else if (shadow ? el !== root.host : el.getRootNode() !== root) continue;
            if (!el.matches(candidate)) continue;
            matched++;
            for (const name of names) if (el.classList.contains(name)) carried[name] = (carried[name] || 0) + 1;
            if (block && el.classList.contains(block[1])) prefix++;
          }
          if (!matched || (names.length && !Object.keys(carried).length && !prefix)) continue;
          owned = true;
          for (const environment of ctx.environments) {
            if (v.total >= 4000 || (emitted.get(v) || 0) >= 64) {
              count('witnessesCut');
              continue;
            }
            emitted.set(v, (emitted.get(v) || 0) + 1);
            const templates = dims.concat(environment);
            const record = {rule, selector, classes: names, carried, matched, prefix,
              shadow: shadow?.name, pseudoElement: t.pseudoElement, at: ctx.at, templates,
              all: templates.map(d => d.id + '=' + d.value)};
            // Include commas when measuring discarded records. Finish the
            // walk for accurate accounting without retaining a huge result.
            const size = encoder.encode(JSON.stringify(record)).length + (v.total++ ? 1 : 0);
            if (recordBytes > maxBytes) omittedBytes += size;
            else {
              recordBytes += size;
              v.records.push(record);
            }
          }
        }
      } catch (_) {
        count('candidateErrors');
        throw Error('candidate');
      }
      if (owned) return true;
      if (names.length === 1 && /^(is-|has-)/.test(names[0])) return 'unresolvable';
      return dims.length ? 'unmatched' : 'unmatchedStatic';
    }

    function selectorRule(ast, ctx, root, rule) {
      const info = {};
      inspect(ast, info);
      const selector = parsel.stringify(ast);
      if (info.structural) return record('structural', selector);
      const shadow = info.shadow;
      let slotSelector;
      if (shadow) {
        const subject = parts(ast.right || ast);
        if (root === document || !subject.includes(shadow) || shadow.name === 'host-context') {
          return record('shadowScoped', selector);
        }
        const args = shadow.subtree ? parts(shadow.subtree) : [];
        const rest = subject.filter(n => n !== shadow);
        if (shadow.name === 'slotted') {
          const slot = {type: 'compound', list: rest};
          slotSelector = ast.left ? parsel.stringify({...ast, right: rest.length ? slot : {content: 'slot'}}) : parsel.stringify(slot);
          ast = {type: 'compound', list: args};
        } else {
          ast = {type: 'compound', list: rest.concat(args.map(n => n.type === 'class' ? {...n, hostState: true} : n))};
        }
      } else if (root !== document && !variants.some(v => v.els.some(e => e.getRootNode() === root))) {
        return record('shadowLocal', selector);
      }
      const terms = expand(ast);
      const emitted = new Map();
      const pseudo = terms.find(t => t.pseudoElement);
      if (pseudo) record('pseudoElements', {selector, part: pseudo.pseudoElement});
      let reason = 'unmatchedStatic', owned = false;
      for (const t of terms) {
        const result = classify(t, selector, ctx, root, rule, shadow, slotSelector, emitted);
        if (result === true) owned = true;
        else if (reason !== 'unresolvable') reason = result;
      }
      if (owned) return;
      if (shadow) record('shadowScoped', selector);
      else if (reason === 'unmatched') count(reason);
      else record(reason, selector);
    }

    function withMedia(ctx, query) {
      if (!query) return ctx;
      const alternatives = selectorList(query).map(mediaCondition);
      const at = ctx.at.concat('@media ' + query);
      if (!alternatives.length || alternatives.includes(null) || alternatives.length * ctx.environments.length > 256) {
        record('media.unparsed', query);
        return {...ctx, at};
      }
      const environments = product(ctx.environments, alternatives, (a, b) => a.concat(b));
      return {at, environments};
    }
    function withAt(ctx, at) {
      record('atRules', at);
      return {...ctx, at: ctx.at.concat(at)};
    }
    function importContext(ctx, layer, supports, media) {
      if (layer != null) ctx = withAt(ctx, ('@layer ' + layer).trim());
      if (supports) ctx = withAt(ctx, '@supports ' + supports);
      return withMedia(ctx, media);
    }
    function unread(name) {
      const reason = opts.unreadReasons?.[name];
      sheets.unread.push(reason ? reason + ': ' + name : name);
      count('unread');
    }
    function depthExceeded(depth) {
      if (depth <= 64) return false;
      count('depthCut');
      return true;
    }
    const styleTypes = new Set(['CSSStyleRule', 'CSSNestedDeclarationsRule', 'CSSNestedDeclarations']);
    function skippedTree(rule) {
      const stack = [rule];
      while (stack.length) {
        const r = stack.pop();
        if (styleTypes.has(r.constructor.name)) count('notIndexed');
        for (const child of r.cssRules || []) stack.push(child);
      }
    }

    function walk(rules, ctx, parent, scope, path, depth) {
      if (depthExceeded(depth)) return;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i], key = path + '.' + i;
        const type = r.constructor.name;
        if (type === 'CSSImportRule') {
          const next = importContext(ctx, r.layerName, r.supportsText, r.media?.mediaText);
          if (r.styleSheet) sheet(r.styleSheet, scope, next, depth + 1, true);
          else unread(r.href);
        } else if (styleTypes.has(type)) {
          const id = hash(key);
          if (!keys.has(id)) {
            if (keys.size >= 50000 || (!known.has(id) && spent >= limit)) {
              skippedTree(r);
              continue;
            }
            if (!known.has(id)) spent++;
            keys.set(id, keys.size);
          }
          let selector = null;
          try {
            if (parent === null) throw Error('unresolved parent');
            const text = type === 'CSSStyleRule' ? nested(r.selectorText, parent) : parent;
            if (!text || text.length > 65536) throw Error('nesting');
            const valid = [];
            for (const branch of selectorList(text)) {
              try {
                // Guard the parser itself before its recursive descent.
                let nesting = 0;
                for (const m of branch.matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()]/g)) {
                  if (m[0] === '(' && ++nesting > 32) throw Error('expansion depth');
                  if (m[0] === ')') nesting--;
                }
                selectorRule(parsel.parse(branch), ctx, scope.root, keys.get(id));
                valid.push(branch);
              } catch (err) {
                if (err.message === 'depth' || err.message === 'expansion depth') count('depthCut');
                record('unresolved', err.message + ': ' + branch);
              }
            }
            selector = valid.join(',') || null;
          } catch (err) {
            record('unresolved', err.message + ': ' + (r.selectorText || 'declarations'));
          }
          if (r.cssRules?.length) walk(r.cssRules, ctx, selector, scope, key, depth + 1);
        } else if (r.cssRules) {
          let next;
          switch (type) {
          case 'CSSMediaRule':
            next = withMedia(ctx, r.conditionText);
            break;
          case 'CSSContainerRule': {
            const name = r.containerName || '*', query = r.containerQuery || r.conditionText;
            const dim = {id: 'container.' + name + '.' + query, kind: 'container', anchor: name, values: flags, value: 'on'};
            next = {at: ctx.at.concat('@container ' + r.conditionText), environments: ctx.environments.map(dims => dims.concat(dim))};
            break;
          }
          case 'CSSSupportsRule':
          case 'CSSLayerBlockRule':
          case 'CSSScopeRule':
            next = withAt(ctx, r.cssText.split('{', 1)[0].trim());
            break;
          default:
            record('atRulesSkipped', r.cssText.split('{', 1)[0].trim());
            continue;
          }
          walk(r.cssRules, next, parent, scope, key, depth + 1);
        }
      }
    }

    // A path-local URL set breaks cycles even when each import adds a
    // condition. The separate seen set allows diamonds under different media.
    function textSheet(href, scope, ctx, depth) {
      if (depthExceeded(depth) || scope.active.has(href)) return;
      const key = JSON.stringify([href, ctx.at]);
      if (scope.texts.has(key)) return;
      if (scope.texts.size >= 50000) return count('sheetsCut');
      scope.texts.add(key);
      const text = opts.texts?.[href];
      if (typeof text !== 'string') return unread(href);
      let rules;
      try {
        const copy = new CSSStyleSheet();
        copy.replaceSync(text);
        rules = copy.cssRules;
      } catch (_) { return unread(href); }
      sheets.viaText.push(href);
      scope.active.add(href);
      for (const child of imports(text)) {
        let url;
        try { url = new URL(child.url, href).href; } catch (_) { unread(child.url); continue; }
        textSheet(url, scope, importContext(ctx, child.layer, child.supports, child.media), depth + 1);
      }
      scope.active.delete(href);
      sheets.read++;
      walk(rules, ctx, '', scope, hash(href) + ':' + hash(text), depth + 1);
    }

    const identities = new WeakMap();
    let owner = 0;
    function sheet(s, scope, ctx, depth, imported = false) {
      if (depthExceeded(depth) || scope.sheets.has(s)) return;
      scope.sheets.add(s);
      const index = owner++;
      if (!imported) ctx = withMedia(ctx, s.media?.mediaText);
      let rules;
      try { rules = s.cssRules; }
      catch (e) {
        if (e.name === 'SecurityError' && s.href) textSheet(s.href, scope, ctx, depth);
        else unread(s.href || 'inline:' + (s.ownerNode?.localName || 'constructed') + '#' + index);
        return;
      }
      sheets.read++;
      // Use the live CSSOM serialization, including insertRule changes.
      const digest = hash(Array.from(rules, r => r.cssText).join('\n'));
      let id;
      if (s.href) id = hash(s.href) + ':' + digest;
      else {
        const occurrence = scope.occurrences.get(digest) || 0;
        scope.occurrences.set(digest, occurrence + 1);
        id = identities.get(s) || 'inline:' + digest + ':' + occurrence;
        identities.set(s, id);
      }
      walk(rules, ctx, '', scope, id, depth + 1);
    }
    function visit(root, depth) {
      if (depthExceeded(depth)) return;
      const scope = {root, sheets: new Set(), occurrences: new Map(), texts: new Set(), active: new Set()};
      for (const s of [...root.styleSheets, ...(root.adoptedStyleSheets || [])]) {
        sheet(s, scope, {at: [], environments: [[]]}, 0);
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
    }
    visit(document, 0);
    counts.rules = keys.size;
    const accounting = {counts, spent, ruleKeys: Array.from(keys.keys())};
    for (const v of variants) {
      delete v.els;
      delete v.observed;
      delete v.total;
    }
    const result = {...accounting, ...diagnostics, sheets, variants};
    const bytes = encoder.encode(JSON.stringify(result)).length + omittedBytes;
    return bytes > maxBytes ? {...accounting, oversize: bytes} : result;
  }
  window.__agnt_cssstates = {version: 1, extract};
})();
