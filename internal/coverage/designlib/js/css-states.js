(function () {
  'use strict';

  const pseudos = new Set(('hover focus focus-visible focus-within active disabled enabled checked ' +
    'indeterminate invalid valid user-valid user-invalid required optional in-range out-of-range ' +
    'placeholder-shown open popover-open target visited read-only read-write autofill fullscreen ' +
    'modal picture-in-picture playing paused target-within link buffering stalled').split(' '));
  const stablePseudos = new Set(['root', 'scope', 'lang', 'dir', 'any-link']);
  const structural = new Set(('has empty first-child last-child only-child first-of-type last-of-type ' +
    'only-of-type nth-child nth-last-child nth-of-type nth-last-of-type').split(' '));
  const logical = new Set(['is', 'where', 'not']);

  function unsupported(shape) {
    throw Error('unsupported: ' + shape);
  }
  const flags = ['off', 'on'];
  const parts = n => n.type === 'compound' ? n.list : [n];
  const unescapeCSS = s => s.replace(/\\([0-9a-f]{1,6}(?:\r\n|[ \t\n\r\f])?|\r\n|[\r\n\f]|.)/gi, (_, x) => {
    if (/^[\r\n\f]/.test(x)) return '';
    if (!/^[0-9a-f]/i.test(x)) return x;
    const code = parseInt(x, 16);
    return !code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code);
  });
  // Parsel's name stops at the first CSS escape (e.g. hover\:bg-blue).
  const className = n => unescapeCSS(n.content.slice(1));
  // StatesJS substitutes the same grammar used to validate wire templates.
  const attributeName = /__STATE_ATTRIBUTE__/u;
  const asciiLower = name => name.replace(/[A-Z]/g, c => c.toLowerCase());
  const stateAttribute = name => attributeName.test(name);
  const state = n => (n.type === 'pseudo-class' && pseudos.has(n.name)) ||
    (n.type === 'attribute' && stateAttribute(n.name));
  const contextClass = n => /^(dark|light|is-.+|has-.+|theme-.+)$/.test(className(n));
  const maxBytes = 1536 * 1024;

  class ParentListError extends Error {
    constructor(shape) { super('unsupported: ' + shape + ' with a parent list'); }
  }

  function nested(text, parent, multiple) {
    if (!parent) return text;
    // Ignore escaped characters, strings and commas inside functional selectors.
    const ref = ':is(' + parent + ')';
    let used = false, size = text.length, depth = 0, negativeDepth = 0;
    const result = text.replace(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:not\(|[()&]/gi, token => {
      if (token === '(' || token[0] === ':') {
        depth++;
        if (!negativeDepth && token.length > 1) negativeDepth = depth;
      }
      if (token === ')') {
        if (depth === negativeDepth) negativeDepth = 0;
        depth--;
      }
      if (token !== '&') return token;
      if (multiple && negativeDepth) throw new ParentListError('negated nesting reference');
      if (used && multiple) throw new ParentListError('multiple nesting references');
      used = true;
      size += ref.length - 1;
      if (size > 65536) throw Error('nesting');
      return ref;
    });
    return used ? result : ref + ' ' + result;
  }

  // Split before parsing so a parser error cannot discard another branch.
  function* selectorList(text) {
    let start = 0, depth = 0;
    for (const m of (text + ',').matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[(),]/g)) {
      if (m[0] === '(') depth++;
      if (m[0] === ')' && --depth < 0) throw Error('unbalanced parentheses');
      if (!depth && m[0] === ',') {
        yield text.slice(start, m.index).trim();
        start = m.index + 1;
      }
    }
    if (depth) throw Error('unbalanced parentheses');
  }

  // Split only positive disjunctions. A list inside :not is a single
  // constraint. Keep the wrapper around each choice for candidate matching.
  function choices(selector) {
    if (!selector.includes(',')) return [selector];
    const pending = [selector], result = [];
    let units = selector.length;
    while (pending.length) {
      const text = pending.pop(), stack = [];
      let split;
      for (const m of text.matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:(?:is|where|host|slotted)\(|[(),]/gi)) {
        const token = m[0];
        if (token === '(' || token[0] === ':') {
          stack.push({start: m.index + token.length, positive: token !== '(' && (!stack.length || stack.at(-1).positive)});
        } else if (token === ',' && stack.at(-1)?.positive) {
          stack.at(-1).list = true;
        } else if (token === ')') {
          const group = stack.pop();
          if (group?.list && (!split || group.start < split.start)) split = {...group, end: m.index};
        }
      }
      if (!split) {
        result.push(text);
        continue;
      }
      const {start, end} = split;
      for (const arg of selectorList(text.slice(start, end))) {
        units += start + arg.length + text.length - end;
        if (pending.length + result.length >= 256 || units > maxBytes) throw Error('expansion');
        pending.push(text.slice(0, start) + arg + text.slice(end));
      }
    }
    return result;
  }

  // Row 8 precedes even parser-specific shape errors. CSSOM has already
  // tokenized the rule. Ignore quoted text, escaped punctuation and ::parts.
  function hasStructural(text) {
    for (const token of text.matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|::|:([-\w\P{ASCII}]+)/gu)) {
      if (token[1] && structural.has(asciiLower(token[1]))) return true;
    }
    return false;
  }

  function inspect(node, info, depth = 0, hostArg = false) {
    if (depth > 64) throw Error('depth');
    if (node.type === 'class') {
      info.classes = true;
      if (contextClass(node)) info.contextClass = true;
      if (hostArg) node.hostState = true;
    }
    if (node.type === 'attribute') {
      node.name = asciiLower(unescapeCSS(node.name));
      if (/^(?:aria|data)-/.test(node.name) && !stateAttribute(node.name)) unsupported('state attribute name');
      if (state(node)) info.dynamic = true;
    }
    if (hostArg && node.type === 'complex') unsupported('complex host argument');
    if (node.left) inspect(node.left, info, depth + 1, hostArg);
    if (node.right) inspect(node.right, info, depth + 1, hostArg);
    if (node.list) for (const part of node.list) inspect(part, info, depth + 1, hostArg);
    if (node.type !== 'pseudo-class' && node.type !== 'pseudo-element') return;
    // Parsel only recursively parses lower-case functional names.
    node.name = asciiLower(node.name);
    if (node.argument && !node.subtree && logical.has(node.name)) {
      node.subtree = parsel.parse(node.argument);
    }
    if (node.type === 'pseudo-element' && node.name !== 'slotted') {
      if (node.argument != null || info.pseudoElement) info.unsupportedPart = node.content;
      info.pseudoElement = true;
    }
    if ((logical.has(node.name) || node.name === 'slotted') && !node.argument?.trim()) unsupported('empty ' + node.name);
    if (node.type === 'pseudo-class' && !pseudos.has(node.name) && !stablePseudos.has(node.name) &&
             !logical.has(node.name) && !['host', 'host-context'].includes(node.name)) {
      info.unknown = ':' + node.name;
    }
    if (state(node)) info.dynamic = true;
    if (['host', 'host-context', 'slotted'].includes(node.name)) {
      if ((node.name === 'slotted') !== (node.type === 'pseudo-element')) unsupported('shadow predicate');
      if (node.name === 'slotted' && node.argument && parsel.parse(node.argument)?.type === 'complex')
        unsupported('complex slot argument');
      if (info.shadow) info.multipleShadow = true;
      info.shadow = node;
      if (node.argument) node.subtree = parsel.parse(node.argument);
    }
    if (node.subtree) inspect(node.subtree, info, depth + 1, hostArg || node.name === 'host');
  }

  function condition(node, anchor = 'self') {
    const attr = node.type === 'attribute';
    const name = node.type === 'class' ? className(node) : node.name;
    const keyboard = !attr && node.type === 'pseudo-class' && name === 'focus-visible' && anchor === 'self';
    const kind = attr ? (node.operator ? 'attr-value' : 'attr-present') :
      keyboard ? 'keyboard-focus' : node.type === 'class' ? 'class' : 'pseudo';
    const id = keyboard ? 'self.keyboard-focus' :
      anchor + '.' + (attr ? 'attr' : kind) + '.' + name;
    const dim = {id, anchor, kind: anchor === 'self' ? kind : 'context', values: flags, value: node.negated ? 'off' : 'on'};
    if (attr) {
      if (node.caseSensitive || node.namespace != null) unsupported('attribute comparison');
      const value = node.operator ? node.operator + unescapeCSS(node.value.replace(/^(['"])(.*)\1$/s, '$2')) : 'present';
      dim.attrValue = !!node.operator;
      dim.values = ['absent', value];
      dim.value = node.negated ? 'absent' : value;
      if (node.operator && node.operator !== '=') dim.operatorValue = value;
    }
    return dim;
  }

  // A term is one conjunction. Stable fragments follow the AST, including
  // functional boundaries. In particular, :is(A B) never becomes A outside :is.
  const term = () => ({stable: '', classes: [], dims: [], local: []});
  // Compound and negation accumulators own their left-hand arrays.
  // Append in place for a single choice. Charge copies before forking.
  function conjoin(left, right, budget) {
    const size = t => Math.max(1, t.classes.length + t.local.length + t.dims.length);
    return product(left, right, (a, b) => {
      const fork = right.length > 1;
      budget.remaining -= size(b) + (fork ? size(a) : 0);
      if (budget.remaining < 0) throw Error('compound terms');
      const dst = fork ? {...a, classes: [...a.classes], local: [...a.local], dims: [...a.dims]} : a;
      // A context inside :is/:where ends at this compound. Constrain
      // that endpoint with the stable siblings outside the function.
      const qualify = (dims, stable) => !stable ? dims : dims.map(d => {
        if (!d.context) return d;
        const path = d.context.path + ':is(' + stable + ')';
        if (path.length > 65536) throw Error('compound terms');
        return {...d, context: {...d.context, path}};
      });
      dst.dims = qualify(dst.dims, b.stable);
      dst.dims.push(...qualify(b.dims, dst.stable));
      dst.stable += b.stable;
      dst.classes.push(...b.classes);
      dst.local.push(...b.local);
      dst.pseudoElement ||= b.pseudoElement;
      // Two type predicates must agree. Universal adds no constraint.
      if (dst.typeName && b.typeName && dst.typeName !== b.typeName) dst.constrained = true;
      dst.typeName ||= b.typeName;
      dst.typed ||= b.typed;
      dst.constrained ||= b.constrained;
      dst.contextual ||= b.contextual;
      dst.nonAncestor ||= b.nonAncestor;
      dst.subject ||= b.subject;
      return dst;
    });
  }
  function product(left, right, combine) {
    if (left.length * right.length > 256) throw Error('expansion');
    return left.flatMap(a => right.map(b => combine(a, b)));
  }

  const ancestorHop = op => op === ' ' || op === '>';
  const hop = op => op === ' ' ? ' ' : ' ' + op + ' ';

  // Keep the prefix qualifying the state-bearing element in the anchor.
  // The suffix is relative to that element and stays with each witness.
  function finish(t, op) {
    if (!op) return t.dims.concat(t.local.map(n => condition(n)));
    const siblingChain = t.nonAncestor || (t.contextual && !ancestorHop(op));
    if ((siblingChain && (t.local.length || t.dims.length)) || (t.dims.length && !ancestorHop(op))) {
      unsupported('multi-hop context');
    }
    const base = (t.compound ?? t.stable) || t.local.filter(n => n.type === 'class').map(n => n.content).join('') || '*';
    const target = (t.prefix || '') + base;
    const anchor = ancestorHop(op) ? 'ancestor(' + target + ')' :
      'sibling(' + target + ', ' + (op === '+' ? 'adjacent' : 'general') + ')';
    return t.dims.concat(t.local.map(n => {
      const d = condition(n, anchor);
      if (ancestorHop(op)) d.context = {combinator: op === '>' ? 'child' : 'descendant', path: ':scope'};
      return d;
    }));
  }

  function combineContext(a, b, op) {
    const dims = finish(a, op).map(d => {
      if (!d.context) {
        if (ancestorHop(op)) unsupported('multi-hop context');
        return d;
      }
      const path = d.context.path + hop(op) + (b.stable || '*');
      return {...d, context: {...d.context, path}};
    });
    // A state-only ancestor already has its own path to the subject.
    // Its matching wildcard is not part of the next ancestor's identity.
    const part = a.compound ?? a.stable;
    const prefix = !a.prefix && !part ? '' : (a.prefix || '') + (part || '*') + hop(op);
    return {...b, prefix, compound: b.stable, stable: (a.stable || '*') + hop(op) + (b.stable || '*'),
      contextual: true, nonAncestor: a.nonAncestor || b.nonAncestor || !ancestorHop(op),
      dims: dims.concat(b.dims)};
  }

  function negative(budget, node, op, depth) {
    // Inspect the argument before expansion strips subject classes.
    // Only a single class (or a list of single classes) denotes modifiers.
    const info = {};
    inspect(node.subtree, info);
    const args = (node.subtree.type === 'list' ? node.subtree.list : [node.subtree]).map(n => {
      while (n.type === 'pseudo-class' && ['is','where'].includes(n.name) && n.subtree) n = n.subtree;
      return n;
    });
    if (op && info.classes) unsupported('negated ancestor class');
    if (!info.dynamic && !args.every(n => n.type === 'class')) {
      return [{...term(), stable: node.content, subject: true, constrained: true}];
    }
    if (info.dynamic && info.classes && args.some(n => n.type !== 'class' && !state(n))) {
      unsupported('mixed negation');
    }
    const alternatives = expand(budget, node.subtree, op, depth + 1, true);
    // NOT(A OR B) = NOT(A) AND NOT(B). A compound in an argument
    // in turn contributes alternatives, one per negated conjunct.
    let result = [term()];
    for (const a of alternatives) {
      if (a.subject || a.contextual || a.pseudoElement) unsupported('mixed negation');
      // Local predicates still need the surrounding compound's anchor.
      const choices = a.local.map(n => {
        if (n.operator) unsupported('negated attribute comparison');
        return {...term(), local: [{...n, negated: !n.negated}]};
      });
      if (!choices.length) unsupported('mixed negation');
      result = conjoin(result, choices, budget);
    }
    return result;
  }

  function expand(budget, node, op, depth = 0, negated = false) {
    if (depth > 32) throw Error('expansion depth');
    if (node.type === 'list') {
      const out = [];
      for (const arg of node.list) {
        out.push(...expand(budget, arg, op, depth, negated));
        if (out.length > 256) throw Error('expansion');
      }
      return out;
    }
    if (node.type === 'complex') {
      const left = expand(budget, node.left, node.combinator, depth);
      const right = expand(budget, node.right, op, depth, negated);
      return product(left, right, (a, b) => combineContext(a, b, node.combinator));
    }
    if (node.type === 'compound') {
      let result = [term()];
      for (const n of node.list) result = conjoin(result, expand(budget, n, op, depth, negated), budget);
      return result;
    }
    if (node.subtree && ['is', 'where'].includes(node.name)) {
      return expand(budget, node.subtree, op, depth + 1, negated).map(a => ({
        // The prefix inside this function qualifies its own argument.
        // The enclosing compound must build its anchor from the whole wrapper.
        ...a, prefix: undefined, compound: undefined, stable: op && (!a.stable || parsel.parse(a.stable)?.type === 'class') ? a.stable :
          ':' + node.name + '(' + (a.stable || '*') + ')'
      }));
    }
    if (node.subtree && node.name === 'not') return negative(budget, node, op, depth);
    const a = term();
    if (node.type === 'pseudo-element') a.pseudoElement = node.name;
    else if (state(node) || node.hostState || (node.type === 'class' && (negated || (op && contextClass(node))))) a.local.push(node);
    else if (node.type === 'class' && !op) a.classes.push(className(node));
    else {
      a.stable = node.content;
      a.subject = true;
      a.typed = node.type === 'type' || node.type === 'universal';
      if (node.type === 'type') a.typeName = node.content;
      a.constrained = !a.typed;
    }
    return [a];
  }

  // Only a single alternative can be unwrapped without changing which
  // element the selector targets. Keep mixed host lists shadow-scoped.
  function hostCompound(node, host) {
    const list = [];
    let found = false;
    for (const n of parts(node)) {
      if (n === host) {
        found = true;
        if (host.subtree) list.push(host.subtree);
      } else if (['is', 'where'].includes(n.name) && n.subtree) {
        const inner = hostCompound(n.subtree, host);
        if (!inner) return null;
        found = true;
        list.push(...inner.list);
      } else if (state(n) || n.type === 'pseudo-element') {
        list.push(n);
      } else return null;
    }
    return found ? {type: 'compound', list} : null;
  }

  function supportedScope(start, end) {
    if (!start || /:scope\b|&/i.test(start + ' ' + end) || /^\s*[>+~]/.test(end)) return false;
    // CSS scope limits can use relative selectors which closest cannot.
    try {
      for (const selector of [start, end].filter(Boolean)) {
        const info = {};
        inspect(parsel.parse(selector), info);
        if (info.unknown || info.dynamic || info.contextClass || info.shadow) return false;
        document.documentElement.matches(selector);
      }
      return true;
    } catch (_) { return false; }
  }

  function matchesCandidate(el, candidate, scopes) {
    if (!scopes.length) {
      if (!/:scope\b/i.test(candidate)) return el.matches(candidate);
      return Array.prototype.includes.call(el.getRootNode().querySelectorAll(candidate), el);
    }
    // Choose the roots inside out. The outer root must contain the
    // inner root, and each limit excludes its entire subtree.
    const inner = scopes.at(-1);
    bases: for (let base = el.closest(inner.start); base; base = base.parentElement?.closest(inner.start)) {
      let root = base;
      for (let i = scopes.length - 1; i >= 0; i--) {
        const {start, end} = scopes[i];
        if (i !== scopes.length - 1) root = root.closest(start);
        if (!root) continue bases;
        const limit = end && el.closest(end);
        if (limit && limit !== root && root.contains(limit)) continue bases;
      }
      if (!/:scope\b/i.test(candidate)) return el.matches(candidate);
      if (base === el ? el.matches(candidate) : Array.prototype.includes.call(base.querySelectorAll(candidate), el)) return true;
    }
    return false;
  }

  const mediaValues = new Map([
    ['prefers-color-scheme', ['absent','dark','light']],
    ['prefers-reduced-motion', ['no-preference','reduce']],
    ['prefers-contrast', ['custom','less','more','no-preference']],
    ['forced-colors', ['active','none']],
    ['hover', ['hover','none']],
    ['pointer', ['coarse','fine','none']]
  ]);

  function mediaCondition(query) {
    let alternatives = [[]];
    let tests = 0;
    if (query.length > 65536) return null;
    for (const test of query.toLowerCase().split(/(?:\s+|(?<=\)))and(?:\s+|(?=\())/)) {
      if (++tests > 256) return null;
      if (/^(?:only\s+)?(?:all|screen)$/.test(test.trim())) continue;
      const match = /^\(([^()]+)\)$/.exec(test.trim());
      if (!match) return null;
      let body = match[1].trim().replace(/\s*([:<>]=?|=)\s*/g, '$1').replace(/\s+/g, ' ');
      if (body === 'width') body = 'width>0';
      const [feature, value] = body.split(':');
      const values = mediaValues.get(feature);
      if (values && body === feature) {
        const active = values.filter(v => !['none', 'no-preference', 'absent'].includes(v));
        if (alternatives.length * active.length > 256) return null;
        alternatives = product(alternatives, active, (a, value) =>
          a.concat({id: 'media.' + feature, kind: 'media', anchor: 'media', values, value}));
      } else if (values && value !== 'absent' && values.includes(value) && body === feature + ':' + value) {
        for (const dims of alternatives) dims.push({id: 'media.' + feature, kind: 'media', anchor: 'media', values, value});
      } else if (/^(?:(?:min-|max-)?width:|width(?:[<>]=?|=))(?:\d*\.?\d+(?:px|em|rem)|0)$/.test(body) ||
                 /^(?:\d*\.?\d+(?:px|em|rem)|0)(?:[<>]=?|=)width(?:[<>]=?(?:\d*\.?\d+(?:px|em|rem)|0))?$/.test(body)) {
        const range = /([<>=])=?width([<>=])/.exec(body);
        if (range && (range[1] !== range[2] || range[1] === '=')) return null;
        for (const dims of alternatives) dims.push({id: 'media.width', kind: 'media', anchor: 'media', values: [body], value: body});
      } else return null;
    }
    return alternatives;
  }

  // replaceSync drops imports. Consume strings as whole tokens, both when
  // stripping comments and when scanning for imports (also see sheetReference).
  function* imports(text) {
    text = text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gs,
      token => token.startsWith('/*') ? ' ' : token);
    // Imports are allowed only in the prelude, interleaved with layer statements.
    const pattern = /\s*(?:@charset\s+"[^"]*"\s*;|@layer\s+[\w.,\s\x80-\uffff-]+;|@import\b\s*(?:url\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\(?:[0-9a-f]{1,6}(?:\r\n|\s)?|[^0-9a-f])|[^\s()"'\\])+)\s*\)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;"'{}])*)(?:;|$))/isy;
    for (;;) {
      const offset = pattern.lastIndex;
      const m = pattern.exec(text);
      if (!m) {
        // A layer block ends the prelude. Unknown spellings of prelude
        // tokens (including escaped at-keywords) may still hide imports.
        const tail = text.slice(offset).trimStart();
        if (/^@layer\b[^;{\\]*\{/i.test(tail)) return;
        if (/^(?:@(?:charset\b|layer\b|import\b|[\w-]*\\)|<!--|-->)/i.test(tail)) {
          throw Error('unparsed prelude');
        }
        return;
      }
      if (!m[1] && !m[2]) continue;
      const url = unescapeCSS((m[1] || m[2]).replace(/^(['"])(.*)\1$/s, '$2'));
      let rest = m[3].trim();
      if (rest.includes('\\')) throw Error('unparsed prelude');
      for (const _ of selectorList(rest)) {} // Reject incomplete groups even if gobbleParens returns a partial token.
      const layer = /^layer\b(?:\(([^)]*)\))?/i.exec(rest);
      if (layer && layer[1] !== undefined && !layer[1].trim()) {
        yield {invalid: 'empty layer()'};
        continue;
      }
      if (layer?.[1]) {
        // Delegate dotted identifiers (including non-ASCII) to the CSS parser.
        const probe = new CSSStyleSheet();
        probe.replaceSync('@layer ' + layer[1] + '{}');
        if (probe.cssRules.length !== 1 || probe.cssRules[0].constructor.name !== 'CSSLayerBlockRule') {
          yield {invalid: 'invalid layer()'};
          continue;
        }
      }
      if (layer) rest = rest.slice(layer[0].length).trim();
      let supports;
      if (/^supports\(/i.test(rest)) {
        let depth=0, end=0;
        for (const m of rest.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()]/g)) {
          if (m[0]==='(') depth++;
          if (m[0]===')' && --depth===0) { end=m.index+1; break; }
        }
        if (!end) throw Error('unparsed prelude');
        const group = rest.slice(8,end);
        supports = group.slice(1, -1);
        if (!supports.trim()) {
          yield {invalid: 'empty supports()'};
          continue;
        }
        const probe = new CSSStyleSheet();
        const condition = /^[-\w]+\s*:/.test(supports.trim()) ? '(' + supports + ')' : supports;
        probe.replaceSync('@supports ' + condition + ' {}');
        if (!probe.cssRules.length || !/^(?:(?:not\s+)?(?:selector|font-tech|font-format)?\(|[-\w]+\s*:)/i.test(supports.trim())) {
          yield {invalid: 'invalid supports()'};
          continue;
        }
        rest = rest.slice(8 + group.length).trim();
      }
      if (/^(?:layer|supports)\b/i.test(rest)) {
        yield {invalid: 'invalid import qualifiers'};
        continue;
      }
      yield {url, layer: layer && (layer[1] || ''), supports, media: rest};
    }
  }

  // Fixed-size keys keep even the full 50k accounting table below 1.5 MiB.
  function fingerprint() {
    let a = 2166136261, b = 5381;
    return {
      add(text) {
        for (let i = 0; i < text.length; i++) {
          a = Math.imul(a ^ text.charCodeAt(i), 16777619);
          b = Math.imul(b, 33) ^ text.charCodeAt(i);
        }
      },
      key: () => (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
    };
  }

  function hash(text) {
    const fp = fingerprint();
    fp.add(text);
    return fp.key();
  }

  // The ceiling is the crawl-wide budget, independent of remaining
  // allowance: even a zero-budget revisit must recognize known keys.
  function sheetDigest(rules) {
    const fp = fingerprint();
    for (let i = 0; i < Math.min(50000, rules.length); i++) {
      if (i) fp.add('\n');
      fp.add(rules[i].cssText);
    }
    return fp.key();
  }

  // Shared with the renderer. CDP stylesheet IDs are session-local.
  function sheetIdentity() {
    const identities = new WeakMap(), occurrences = new Map();
    return s => {
      if (!identities.has(s)) {
        const digest = sheetDigest(s.cssRules);
        if (s.href) identities.set(s, hash(s.href) + ':' + digest);
        else {
          const occurrence = occurrences.get(digest) || 0;
          occurrences.set(digest, occurrence + 1);
          identities.set(s, 'inline:' + digest + ':' + occurrence);
        }
      }
      return identities.get(s);
    };
  }

  function extract(opts = {}) {
    const sheets = {read: 0, unread: [], viaText: []};
    const counts = {rules: 0, notIndexed: 0, unresolved: 0, structural: 0, unmatchedStatic: 0,
      unresolvable: 0, shadowScoped: 0, shadowLocal: 0, global: 0};
    const diagnostics = {global: [], structural: [], unmatchedStatic: [], unresolvable: [], pseudoElements: [],
      unsupported: [], atRules: [], atRulesSkipped: [], shadowScoped: [], shadowLocal: [], unresolved: [], 'media.unparsed': []};
    function count(name, n = 1) {
      counts[name] = (counts[name] || 0) + n;
    }
    function record(name, item) {
      count(name);
      // Global conjunctions are inputs to Go's validation, not display
      // entries. Apply the 200-selector limit only after normalization.
      if (name === 'global') {
        if (diagnostics.global.length >= 8192) return count('globalCandidatesCut');
      } else if (diagnostics[name].length >= 200) return count(name + 'Cut');
      retain(diagnostics[name], item);
    }
    const limit = Math.min(50000, opts.maxRules ?? 50000);
    const known = new Set(opts.knownRules || []), keys = new Map();
    const encoder = new TextEncoder();
    let spent = 0, retainedBytes = 0, omittedBytes = 0;
    // Keep walking for accurate counts after the wire budget is exhausted.
    function retain(list, item) {
      const size = encoder.encode(JSON.stringify(item)).length + (list.length ? 1 : 0);
      if (retainedBytes + size > maxBytes) omittedBytes += size;
      else {
        retainedBytes += size;
        list.push(item);
      }
    }
    const variants = [];
    // Bound observations before materializing the wire maps. Retained keys
    // keep accumulating exact counts even after the last slot is used.
    let observationSlots = 50000;
    function observe(map, name) {
      if (!map.has(name)) {
        if (!observationSlots || name.length > 200 || encoder.encode(name).length > 200) {
          count('observationEntriesCut');
          return false;
        }
        observationSlots--;
      }
      map.set(name, (map.get(name) || 0) + 1);
      return true;
    }
    count('variantsCut', Math.max(0, (opts.variants || []).length - 80));
    for (const v of (opts.variants || []).slice(0, 80)) {
      const elements = new Set(), selectors = new Map();
      let unresolvedExamples = 0;
      for (const selector of v.examples || []) {
        let el;
        try {
          if (typeof selector === 'string') el = document.querySelector(selector);
          else if (selector?.host && selector.selector) {
            el = document.querySelector(selector.host)?.shadowRoot?.querySelector(selector.selector);
          }
        } catch (_) { /* counted below */ }
        if (el) { elements.add(el); selectors.set(el, selector); }
        else unresolvedExamples++;
      }
      count('unresolvedExamples', unresolvedExamples);
      const classCounts = new Map(), attrCounts = new Map();
      let classCountsCut = 0, attrCountsCut = 0;
      for (const el of elements) {
        for (const name of el.classList) if (!observe(classCounts, name)) classCountsCut++;
        for (const attr of el.attributes) {
          const name = asciiLower(attr.name);
          if (stateAttribute(name) && !observe(attrCounts, name)) attrCountsCut++;
        }
      }
      variants.push({family: v.family, fp: v.fp, els: Array.from(elements), selectors, observed: classCounts, examples: elements.size,
        unresolvedExamples, classCountsCut, attrCountsCut,
        attrCounts: Object.fromEntries(attrCounts), records: [], candidates: 0, anchors: 0});
    }

    // Bound repeated at-rule descriptions before wire serialization. Keep
    // the full conditions for parsing and for the import traversal key.
    const atEntries = new WeakMap(), atBuffer = new Uint8Array(200);
    function atFingerprint(at) {
      // Length prefixes disambiguate boundaries without serializing a
      // potentially large accumulated context for every child import.
      const fp = fingerprint();
      for (const entry of at) {
        fp.add(entry.length + ':');
        fp.add(entry);
      }
      return fp.key();
    }
    function witnessAt({at, media}) {
      if (!at.length) return undefined;
      if (!atEntries.has(at)) {
        const atHash = atFingerprint(at);
        let atTruncated;
        const display = at.map(entry => {
          const {read} = encoder.encodeInto(entry, atBuffer);
          if (read < entry.length) {
            count('atCut');
            atTruncated = true;
          }
          return entry.slice(0, read);
        });
        // A display prefix cannot prove a matched rule. Keep S1's hash
        // and bounds, and only send complete media for renderable paths.
        atEntries.set(at, {at: display, atHash, atTruncated, media: atTruncated ? undefined : media});
      }
      return atEntries.get(at);
    }

    const tooLong = text => text && (text.length > 200 || encoder.encode(text).length > 200 || /[\p{Cc}\p{Cf}]/u.test(text));
    const oversizedCondition = d => [d.id, d.anchor, d.value, d.operatorValue, d.context?.path, ...d.values].some(tooLong);

    function classify(t, dims, selector, ctx, root, rule, shadow, slotSelector) {
      const names = Array.from(new Set(t.classes));
      if (!shadow && !names.length && !t.subject) return dims.length ? 'unresolvable' : 'unmatchedStatic';
      const candidate = t.stable || '*';
      const block = names.length === 1 && names[0].match(/^(.+?)--.+$/);
      // A stable relation has no mutable dimension. Retain its prerequisite
      // for a locally owned state even when the relation is absent here.
      // Only drop a relation for a class-only subject. A stable subject
      // constraint (including :is() with its own chain) must still match.
      const relation = opts.probePrerequisites && root === document && !shadow && !ctx.scopes.length && dims.length && names.length &&
        !t.compound && t.prefix?.match(/^(.+?)(?: ([>+~]))? $/);
      const fallback = relation && !tooLong(candidate) && encoder.encode(relation[1]).length <= 150;
      const requires = fallback && !dims.some(d => d.kind === 'context') ?
        'needs ' + (['+','~'].includes(relation[2]) ? 'sibling ' : 'ancestor ') + relation[1] : undefined;
      const matches = [], missing = [];
      try {
        if (!parsel.parse(candidate)) throw Error('candidate');
        for (const v of variants) {
          // Most utility selectors have no class in this sample.
          if (names.length && !names.some(name => v.observed.has(name)) && !(block && v.observed.has(block[1]))) continue;
          const carried = Object.create(null);
          let matched = 0, prefix = 0, absent = 0;
          const local = Object.create(null), eligible = [];
          for (const el of v.els) {
            if (shadow?.name === 'slotted') {
              const slot = el.assignedSlot;
              if (slot?.getRootNode() !== root || (slotSelector && !slot.matches(slotSelector))) continue;
            } else if (shadow?.name === 'host' ? el !== root.host : el.getRootNode() !== root) continue;
            if (t.hostChild && el.parentNode !== root) continue;
            if (!matchesCandidate(el, candidate, ctx.scopes)) {
              if (fallback && names.some(name => el.classList.contains(name))) {
                absent++;
                for (const name of names) if (el.classList.contains(name)) local[name] = (local[name] || 0) + 1;
              }
              continue;
            }
            if (requires && names.every(name => el.classList.contains(name)) &&
                typeof v.selectors.get(el) === 'string') eligible.push(v.selectors.get(el));
            matched++;
            for (const name of names) if (el.classList.contains(name)) carried[name] = (carried[name] || 0) + 1;
            if (block && el.classList.contains(block[1])) prefix++;
          }
          if (absent) missing.push({v, carried:local, matched:absent});
          if (!matched || (names.length && !Object.keys(carried).length && !prefix)) continue;
          matches.push({v, carried, matched, prefix, eligible});
        }
      } catch (_) {
        count('candidateErrors');
        throw Error('candidate');
      }
      // An existing candidate always owns the rule. Do not promote a decoy
      // variant just because it has a similarly named subject.
      if (missing.length && !matches.some(m => Object.keys(m.carried).length)) {
        for (const m of missing) if (!matches.some(other => other.v === m.v)) matches.push(m);
      }
      for (const {v, carried, matched, prefix, eligible} of matches) {
        for (const environment of ctx.environments) {
          const templates = dims.concat(environment);
          if (!templates.length && !names.length) {
            count('static');
            continue;
          }
          // Bound raw inputs separately from Go's distinct witness caps.
          const bucket = !templates.length && names.length === 1 ? 'anchors' : 'candidates';
          if (v[bucket]++ >= 8192) {
            count(bucket + 'Cut');
            continue;
          }
          // Only the merge knows the final assignment (promotion,
          // focus folding and class ownership depend on other pages).
          const record = {rule, rulePath:ctx.rulePath, selector, requires,
            eligible: eligible?.length ? eligible : undefined,
            subjectClasses: requires ? names : undefined,
            declaration: requires ? ctx.authored.style?.cssText.slice(0, 512) : undefined,
            source: requires ? ctx.authored.parentStyleSheet?.href?.slice(0, 512) : undefined,
            candidate: requires ? candidate : undefined, classes: names, carried, matched, prefix: prefix || undefined,
            shadow: shadow?.name, pseudoElement: t.pseudoElement,
            selectorIndex: ctx.selectorIndex || undefined, ...witnessAt(ctx), templates: templates.length ? templates : undefined};
          retain(v.records, record);
        }
      }
      if (matches.length) return true;
      if (shadow) return 'shadowScoped';
      if (names.length === 1 && /^(is-|has-)/.test(names[0])) return t.subject ? 'unmatched' : 'unresolvable';
      return dims.length ? 'unmatched' : 'unmatchedStatic';
    }

    // Resolve shadow ownership before classification. Host conditions target
    // self for host examples and the root's host for examples inside it.
    function shadowSubject(budget, ast, info, root, localExample) {
      const shadow = info.shadow;
      if (!shadow) return {terms: expand(budget, ast)};
      if (root === document) return 'shadowScoped';
      if (shadow.name === 'host-context') unsupported('host-context');
      if (info.multipleShadow) unsupported('multiple shadow predicates');
      if (shadow.name === 'host') {
        // Parsel associates to the left. Peel off each hop, then rebuild
        // just the part that can be matched inside the shadow root.
        const chain = [];
        let left = ast;
        while (left.left) {
          if (!ancestorHop(left.combinator)) unsupported('host sibling');
          chain.unshift(left);
          left = left.left;
        }
        const host = hostCompound(left, shadow);
        if (!host) unsupported('host compound');
        if (!chain.length) return {terms: expand(budget, host), shadow};
        const first = chain.shift();
        const hostChild = first.combinator === '>';
        if (hostChild && chain.length) unsupported('multi-hop direct host child');
        const suffix = chain.reduce((left, step) => ({...step, left}), first.right);
        const hosts = expand(budget, host).filter(t => !t.stable || root.host.matches(t.stable));
        if (!hosts.length) return 'shadowScoped';
        if (!localExample) return 'shadowLocal';
        const terms = product(hosts, expand(budget, suffix), (h, t) => {
          if (t.nonAncestor && h.local.length) unsupported('multi-hop context');
          const dims = h.local.map(n => {
            const d = condition(n, 'host');
            d.context = {combinator: hostChild ? 'child' : 'descendant',
              path: ':scope' + hop(first.combinator) + (t.stable || '*')};
            return d;
          });
          return {...t, hostChild, contextual: true, dims: t.dims.concat(dims)};
        });
        return {terms};
      }
      const subject = parts(ast.right || ast);
      if (shadow.name !== 'slotted' || !subject.includes(shadow)) unsupported('shadow subject');
      const trailing = subject.slice(subject.indexOf(shadow) + 1);
      if (trailing.some(n => n.type !== 'pseudo-element')) unsupported('slotted suffix');
      const slot = {type: 'compound', list: subject.slice(0, subject.indexOf(shadow))};
      const slotSelector = ast.left ? parsel.stringify({...ast, right: slot.list.length ? slot : {content: 'slot'}}) : parsel.stringify(slot);
      if (slotSelector) {
        const prefix = parsel.parse(slotSelector);
        const predicates = {};
        inspect(prefix, predicates);
        if (predicates.dynamic || predicates.contextClass) {
          unsupported('dynamic slot predicate');
        }
      }
      const terms = expand(budget, {type: 'compound', list: [shadow.subtree, ...trailing]});
      return {terms, shadow, slotSelector};
    }

    function selectorRule(branch, ctx, root, rule) {
      if (hasStructural(branch)) return record('structural', branch);
      // Structural predicates are intentionally excluded even beyond
      // the recursive parser's safe depth.
      let nesting = 0;
      for (const m of branch.matchAll(/\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()]/g)) {
        if (m[0] === '(' && ++nesting > 32) throw Error('expansion depth');
        if (m[0] === ')') nesting--;
      }
      const alternatives = choices(branch), staged = [];
      let terms = 0;
      // Exhaust expansion before committing. Invalid choices consume no
      // witness slots. Canonical order also makes the per-rule cap stable.
      for (const text of alternatives.sort()) {
        try {
          const ast = parsel.parse(text);
          const selector = alternatives.length === 1 ? parsel.stringify(ast) : branch;
          const subject = prepareAlternative(ast, ctx, root, selector, {remaining: 4096});
          if (subject) {
            terms += subject.prepared.length;
            staged.push(subject);
          }
        } catch (err) {
          if (err.message.startsWith('Unable to parse content for attribute:')) {
            err = Error('unsupported: attribute syntax');
          }
          if (alternatives.length === 1) throw err;
          reportSelectorError(err, text);
        }
        if (terms > 256) throw Error('expansion');
      }
      for (const subject of staged) {
        try {
          classifyAlternative(subject, ctx, root, rule);
        } catch (err) {
          if (alternatives.length === 1) throw err;
          reportSelectorError(err, subject.selector);
        }
      }
    }

    function reportSelectorError(err, selector) {
      if (err.message === 'compound terms') count('compoundTermsCut');
      if (err.message === 'depth' || err.message === 'expansion depth') count('depthCut');
      const category = err.message.startsWith('unsupported:') ? 'unsupported' : 'unresolved';
      record(category, err.message + ': ' + selector);
    }

    function prepareAlternative(ast, ctx, root, selector, budget) {
      const info = {};
      inspect(ast, info);
      const localExample = root !== document && variants.some(v => v.els.some(e => e.getRootNode() === root));
      if (!info.shadow && root !== document && !localExample) return record('shadowLocal', selector);
      try {
        if (info.unknown) unsupported('pseudo-class ' + info.unknown);
        if (info.unsupportedPart) unsupported('pseudo-element ' + info.unsupportedPart);
        if (info.shadow && ctx.scopes.length) unsupported('scoped shadow subject');
        const subject = shadowSubject(budget, ast, info, root, localExample);
        if (typeof subject === 'string') return record(subject, selector);
        const prepared = subject.terms.map(t => ({t, dims: finish(t)}));
        return {selector, prepared, shadow: subject.shadow, slotSelector: subject.slotSelector, scoped: !!info.shadow};
      } catch (err) {
        if (info.shadow) record('shadowScoped', selector);
        throw err;
      }
    }

    function classifyAlternative({selector, prepared, shadow, slotSelector, scoped}, ctx, root, rule) {
      const pseudo = prepared.find(({t}) => t.pseudoElement)?.t.pseudoElement;
      if (pseudo) record('pseudoElements', {selector, part: pseudo});
      let reason = 'unmatchedStatic', owned = false;
      for (const {t, dims} of prepared) {
        if (dims.some(oversizedCondition) || t.classes.some(n => tooLong('self.class.' + n)) || tooLong(t.pseudoElement)) {
          record('unresolved', 'condition too long: ' + selector);
          owned = true;
          continue;
        }
        if (root === document && !shadow && !t.classes.length && !t.local.some(n => n.type === 'class') && t.typed && !t.constrained && !t.contextual &&
            (t.local.length || ctx.environments.some(env => env.length))) {
          if (!ctx.scopes.length || variants.some(v => v.els.some(el =>
              el.getRootNode() === root && matchesCandidate(el, t.stable || '*', ctx.scopes)))) {
            const part = t.local.map(n => n.negated ? ':not(' + n.content + ')' : n.content).join('');
            for (const env of ctx.environments) {
              if (!dims.length && !env.length) continue;
              record('global', {selector, part, rule, rulePath:ctx.rulePath, matched: 1, templates: dims.concat(env),
                pseudoElement: t.pseudoElement, selectorIndex: ctx.selectorIndex || undefined, ...witnessAt(ctx)});
            }
            owned = true;
          } else {
            // A scoped global needs a proven owner to enter the global
            // list. Ordinary route-local misses can match on another page.
            count('unmatchedScopedGlobal');
            reason = 'unmatched';
          }
          continue;
        }
        const result = classify(t, dims, selector, ctx, root, rule, shadow, slotSelector);
        if (result === true) owned = true;
        else if (result === 'unresolvable') {
          record(result, selector);
          owned = true;
        } else reason = result;
      }
      if (owned) return;
      if (root !== document && !scoped && prepared.some(({t,dims}) =>
          t.typed && !t.classes.length && !t.constrained && !t.contextual &&
          (dims.length || ctx.environments.some(env => env.length)))) count('unmatchedShadowType');
      if (scoped) record('shadowScoped', selector);
      else if (reason === 'unmatched') count(reason);
      else record(reason, selector);
    }

    function withMedia(ctx, query) {
      if (!query) return ctx;
      const at = ctx.at.concat('@media ' + query);
      const alternatives = [];
      const condition = {query};
      try {
        for (const branch of selectorList(query)) {
          const dims = mediaCondition(branch);
          if (!dims) {
            condition.unsupported = true;
            record('media.unparsed', branch);
            continue;
          }
          for (const env of dims) {
            if (env.some(oversizedCondition)) {
              condition.unsupported = true;
              record('unresolved', 'condition too long: ' + branch);
            } else {
              if ((alternatives.length + 1) * Math.max(1, ctx.environments.length) > 256) throw Error('expansion');
              alternatives.push(env);
            }
          }
        }
      } catch (_) {
        record('media.unparsed', query);
        return {...ctx, at, environments: []};
      }
      const environments = product(ctx.environments, alternatives, (a, b) => a.concat(b));
      return {...ctx, at, environments, media: (ctx.media || []).concat(condition)};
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
    function unread(name, reason = opts.unreadReasons?.[name]) {
      retain(sheets.unread, reason ? reason + ': ' + name : name);
      count('unread');
    }
    function depthExceeded(depth) {
      if (depth <= 64) return false;
      count('depthCut');
      return true;
    }
    const styleTypes = new Set(['CSSStyleRule', 'CSSNestedDeclarationsRule', 'CSSNestedDeclarations']);
    // These rules may expose cssRules (notably keyframes and page),
    // but their children cannot be style selectors.
    const nonStyleRules = new Set(['CSSKeyframesRule', 'CSSFontFaceRule', 'CSSPageRule', 'CSSPropertyRule',
      'CSSCounterStyleRule', 'CSSFontFeatureValuesRule', 'CSSFontPaletteValuesRule', 'CSSViewTransitionRule',
      'CSSNamespaceRule', 'CSSCharsetRule']);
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
        if (nonStyleRules.has(type)) continue;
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
          if (!ctx.environments.length) {
            count('mediaSkipped');
            if (r.cssRules?.length) walk(r.cssRules, ctx, parent, scope, key, depth + 1);
            continue;
          }
          // A rejected parent is still part of the authored union, even
          // when only one branch survives for positive descendant rules.
          const valid = {branches: [], omitted: 0, multiple: !!parent?.multiple};
          let branches = 0;
          try {
            const style = type === 'CSSStyleRule';
            if (!style && !parent) throw Error('unresolved parent');
            if (!style && parent.omitted) count('nestingCut', parent.omitted);
            // Visit each rule once for accounting. Resolve its branches
            // separately so structural and shadow parents cannot mask peers.
            for (const raw of style ? selectorList(r.selectorText) : parent.branches) {
              if (++branches > 1) valid.multiple = true;
              if (parent === null) {
                record('unresolved', 'unresolved parent: ' + raw);
                continue;
              }
              if (style && parent?.omitted) count('nestingCut', parent.omitted);
              const bases = style && parent ? parent.branches : [''];
              let units = 0;
              for (const [index, base] of bases.entries()) {
                let branch = raw;
                try {
                  if (raw.length > 65536) throw Error('nesting');
                  if (style) branch = nested(raw, base, parent?.multiple);
                  if (!branch || branch.length > 65536) throw Error('nesting');
                  // Charge parent products to this authored alternative only.
                  units += branch.length;
                  if (units > maxBytes) {
                    count('nestingCut', bases.length - index);
                    break;
                  }
                  selectorRule(branch, {...ctx, authored: r, rulePath:key, selectorIndex: branches - 1}, scope.root, keys.get(id));
                  // Only descendants consume the parent table. Classify
                  // every branch above, even after this table is full.
                  if (r.cssRules?.length) {
                    if (valid.branches.length < 256) valid.branches.push(branch);
                    else valid.omitted++;
                  }
                } catch (err) {
                  reportSelectorError(err, branch);
                  if (err instanceof ParentListError) break;
                }
              }
            }
          } catch (err) {
            record('unresolved', err.message + ': ' + (r.selectorText || 'declarations'));
          }
          if (r.cssRules?.length) walk(r.cssRules, ctx, valid.branches.length ? valid : null, scope, key, depth + 1);
        } else if (r.cssRules) {
          let next;
          switch (type) {
          case 'CSSMediaRule':
            next = withMedia(ctx, r.conditionText);
            break;
          case 'CSSContainerRule': {
            const name = r.containerName || '*', query = r.containerQuery || r.conditionText;
            if (!query || !query.includes('(') || !query.endsWith(')') || query.trim() !== query || /^\(\s*\)$/.test(query)) {
              record('unsupported', 'unsupported: container query: ' + r.conditionText);
              continue;
            }
            const dim = {id: 'container.' + name + '.' + query, kind: 'container', anchor: name, values: flags, value: 'on'};
            if (oversizedCondition(dim)) {
              record('unresolved', 'condition too long: @container ' + r.conditionText);
              continue;
            }
            next = {...ctx, at: ctx.at.concat('@container ' + r.conditionText), environments: ctx.environments.map(dims => dims.concat(dim))};
            break;
          }
          case 'CSSSupportsRule':
          case 'CSSLayerBlockRule':
          case 'CSSScopeRule':
            next = withAt(ctx, type === 'CSSSupportsRule' ? '@supports ' + r.conditionText :
              type === 'CSSLayerBlockRule' ? ('@layer ' + r.name).trim() :
              '@scope' + (r.start ? ' (' + r.start + ')' : '') + (r.end ? ' to (' + r.end + ')' : ''));
            if (type === 'CSSScopeRule') {
              if (!supportedScope(r.start, r.end)) {
                record('unsupported', 'unsupported: scope: ' + next.at.at(-1));
                continue;
              }
              next.scopes = ctx.scopes.concat({start: r.start, end: r.end});
            }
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
      const key = hash(href) + ':' + atFingerprint(ctx.at);
      if (scope.texts.has(key)) return;
      if (textVisits >= 50000) return count('sheetsCut');
      textVisits++;
      scope.texts.add(key);
      const text = opts.texts?.[href];
      if (typeof text !== 'string') return unread(href);
      // Repeated visits under distinct conditions must not multiply the
      // parser workload without limit, even for sheets with no style rules.
      if (text.length > parseUnits) return count('sheetsCut');
      parseUnits -= text.length;
      let rules;
      try {
        const copy = new CSSStyleSheet();
        copy.replaceSync(text);
        rules = copy.cssRules;
      } catch (_) { return unread(href); }
      retain(sheets.viaText, href);
      scope.active.add(href);
      try {
        for (const child of imports(text)) {
          if (child.invalid) {
            unread(href, child.invalid);
            continue;
          }
          let url;
          try { url = new URL(child.url, href).href; } catch (_) { unread(child.url, 'invalid import URL'); continue; }
          // One supplied text represents one sheet, even in a diamond.
          if (!scope.active.has(url) && !scope.importedTexts.has(url) && remaining.get(url)) {
            scope.importedTexts.add(url);
            reach(url);
          }
          textSheet(url, scope, importContext(ctx, child.layer, child.supports, child.media), depth + 1);
        }
      } catch (err) {
        unread(href, err.message === 'unparsed prelude' ? err.message : 'import parse error');
      } finally {
        scope.active.delete(href);
      }
      sheets.read++;
      walk(rules, ctx, '', scope, hash(href) + ':' + hash(text), depth + 1);
    }

    // Count objects once across roots. CDP reports each header once,
    // including sheets hidden behind closed shadow roots.
    let textVisits = 0, parseUnits = 16 * 1024 * 1024;
    const reached = new WeakSet(), remaining = new Map();
    for (const key of opts.headerKeys || []) remaining.set(key, (remaining.get(key) || 0) + 1);
    function reach(key) {
      if (remaining.get(key)) remaining.set(key, remaining.get(key) - 1);
    }
    const identify = sheetIdentity();
    let owner = 0;
    function sheet(s, scope, ctx, depth, imported = false) {
      if (depthExceeded(depth) || scope.sheets.has(s)) return;
      scope.sheets.add(s);
      if (!reached.has(s)) {
        reached.add(s);
        reach(s.href || (s.ownerNode ? 'inline:style' : 'inline:constructed'));
      }
      if (s.disabled) return count('disabledSheets');
      const index = owner++;
      if (!imported) ctx = withMedia(ctx, s.media?.mediaText);
      let rules;
      try { rules = s.cssRules; }
      catch (e) {
        if (e.name === 'SecurityError' && s.href) {
          textSheet(s.href, scope, ctx, depth);
        } else unread(s.href || 'inline:' + (s.ownerNode?.localName || 'constructed') + '#' + index);
        return;
      }
      sheets.read++;
      // Use the live CSSOM serialization, including insertRule changes.
      const id = identify(s);
      walk(rules, ctx, '', scope, id, depth + 1);
    }
    function visit(root, depth) {
      if (depthExceeded(depth)) return;
      const scope = {root, importedTexts: new Set(), sheets: new Set(), texts: new Set(), active: new Set()};
      for (const s of [...root.styleSheets, ...(root.adoptedStyleSheets || [])]) {
        sheet(s, scope, {at: [], environments: [[]], scopes: []}, 0);
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
    }
    visit(document, 0);
    for (const [key, n] of remaining) {
      for (let i = 0; i < n; i++) unread(key.startsWith('inline:') ? key + '#' + owner++ : key, 'not reachable');
    }
    counts.rules = keys.size;
    const accounting = {counts, spent, ruleKeys: Array.from(keys.keys())};
    for (const v of variants) {
      // Stream references directly into the bounded output map. Missing
      // names are zero only if all observations fit on this variant.
      const counts = new Map();
      let cut = v.classCountsCut;
      function requireClass(name) {
        if (counts.has(name)) return;
        if (v.observed.has(name)) counts.set(name, v.observed.get(name));
        else if (!v.classCountsCut) {
          if (observationSlots) {
            observationSlots--;
            counts.set(name, 0);
          } else {
            count('observationEntriesCut');
            cut++;
          }
        }
      }
      for (const r of v.records) {
        for (const name of r.classes) requireClass(name);
        if (r.prefix) requireClass(r.classes[0].split('--', 1)[0]);
        for (const t of r.templates || []) if (t.kind === 'class') requireClass(t.id.slice('self.class.'.length));
      }
      const keep = counts.size + 64;
      for (const [name, n] of v.observed) {
        if (counts.has(name)) continue;
        if (counts.size < keep) counts.set(name, n);
        else cut++;
      }
      v.classCounts = Object.fromEntries(counts);
      v.classCountsCut = cut;
      count('classCountsCut', cut);
      count('attrCountsCut', v.attrCountsCut);
      delete v.els;
      delete v.selectors;
      delete v.observed;
      delete v.candidates;
      delete v.anchors;
    }
    const result = {...accounting, ...diagnostics, sheets, variants};
    const bytes = encoder.encode(JSON.stringify(result)).length + omittedBytes;
    return bytes > maxBytes ? {...accounting, oversize: bytes} : result;
  }
  const livePseudos=[...pseudos,'default','defined'].map(p=>':'+p).filter(p=>globalThis.CSS?.supports?.('selector('+p+')'));
  window.__agnt_cssstates = {version: 1, extract, sheetIdentity, hash, selectorList, nested, livePseudos};
})();
