// Page evidence stays in the content frame. Only the daemon knows project files.
(function() {
  'use strict';

  const core = window.__devtool_core;
  const timeout = 'provenance did not finish within 5s';
  const pending = new Map();
  let sequence = 0;

  if (core && core.onMessage) core.onMessage(message => {
    if (message && message.type === 'provenance_response') {
      const finish = pending.get(message.request_id);
      if (finish) finish(message);
    }
  });

  function request(action, params = {}) {
    return new Promise((resolve, reject) => {
      const request_id = 'provenance_' + ++sequence;
      const timer = setTimeout(() => finish({error: timeout}), 5000);
      function finish({result, error}) {
        clearTimeout(timer);
        pending.delete(request_id);
        if (error) reject(new Error(error));
        else resolve(result);
      }
      pending.set(request_id, finish);
      try {
        if (!core || (core.isConnected && !core.isConnected()) ||
            core.send('provenance_request', {request_id, action, params}) === false) {
          finish({error: 'agnt is not connected'});
        }
      } catch (e) { finish({error: e.message}); }
    });
  }

  function bounded(work) {
    let timer;
    return Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeout)), 5000);
    })]).finally(() => clearTimeout(timer));
  }

  let current;
  function reset() { current = null; }
  window.addEventListener('popstate', reset);
  new MutationObserver(() => {
    if (current && current.body !== document.body) reset();
  }).observe(document.documentElement, {childList: true});

  function revision() {
    if (!current || current.url !== location.href || current.body !== document.body) {
      current = {
        url: location.href, body: document.body,
        matches: new Map(), annotations: new Map(), tokens: new Map()
      };
      current.context = cached(current, 'context');
    }
    return current;
  }

  // A dropped socket must not poison the cache until the next navigation.
  function cached(page, action, params) {
    return request(action, params).catch(error => {
      if (current === page) reset();
      throw error;
    });
  }

  function theme(page) {
    if (!page.theme) page.theme = page.context.then(({themes}) => cached(page, 'theme', themeAssets(themes)));
    return page.theme;
  }

  function discovery() {
    return document.querySelector('link[rel="https://api.w.org/"][href]')?.href;
  }

  function themeAssets(themes = []) {
    const known = new Set(themes.flatMap(({dir, slugs}) => slugs ?? [dir.split('/').pop()]));
    const assets = new Set(), bases = new Set();
    for (const el of document.querySelectorAll('link[rel~="stylesheet" i][href],script[src],img[src]')) {
      let url;
      try { url = new URL(el.href || el.currentSrc || el.src); } catch (_) { continue; }
      if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) continue;
      const match = url.pathname.match(/^(.*?)\/themes\/([^/]+)\/.+/);
      if (!match || /\/plugins(?:\/|$)/.test(match[1])) continue;
      assets.add(url.origin + url.pathname);
      // The daemon can also resolve aliases and a standalone theme (dir '.').
      if (known.has(match[2])) bases.add(match[1]);
    }
    const params = {asset_urls: [...assets]};
    const [base] = bases;
    if (bases.size === 1 && validBase(base)) params.content_base = base;
    return params;
  }

  function validBase(path) {
    return path && /^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) && !/\/\.{1,2}(?:\/|$)/.test(path);
  }

  // Discovery can point to a subdirectory or a plain ?rest_route=/ root.
  async function rest(root, route, signal, fields) {
    const url = new URL(root);
    if (url.searchParams.has('rest_route')) url.searchParams.set('rest_route', '/' + route);
    else if (route) url.pathname = url.pathname.replace(/\/?$/, '/') + route;
    if (fields) url.searchParams.set('_fields', fields);
    if (url.origin !== location.origin) throw new Error('foreign WordPress REST origin');
    const response = await fetch(url.href, {credentials: 'omit', redirect: 'error', signal});
    if (!response.ok || response.redirected || (response.url && new URL(response.url).origin !== location.origin) ||
        !/^application\/json\s*(?:;|$)/i.test(response.headers.get('Content-Type'))) {
      throw new Error('invalid WordPress REST response');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', {fatal: true});
    let bytes = 0, json = '';
    while (true) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      bytes += value.byteLength;
      if (bytes > 256 * 1024) throw new Error('WordPress REST response too large');
      json += decoder.decode(value, {stream: true});
    }
  }

  function validRoute(value) {
    return typeof value === 'string' && /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(value);
  }

  async function hierarchyInput(classes, id) {
    const single = classes.find(c => c.startsWith('single-') && !c.startsWith('single-format-'));
    const type = classes.includes('attachment') ? 'attachment' : classes.includes('page') || classes.some(c => /^page-id-\d+$/.test(c))
      ? 'page' : single ? single.slice(7) : '';
    const input = {
      body_classes: classes, post_type: type, slug: '', slug_inferred: false,
      template: '', template_known: false,
      is_front_page: classes.includes('home'), is_posts_page: classes.includes('blog')
    };
    if (!id || !type) return input;
    const root = discovery();
    if (root && validRoute(type)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        if (type === 'attachment') {
          try {
            const media = await rest(root, 'wp/v2/media/' + id, controller.signal, 'mime_type');
            if (typeof media.mime_type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(media.mime_type)) {
              input.mime_type = media.mime_type;
            }
          } catch (_) { /* Slug and template discovery can still succeed. */ }
        }
        const info = await rest(root, 'wp/v2/types/' + encodeURIComponent(type), controller.signal);
        if (validRoute(info.rest_namespace) && validRoute(info.rest_base)) {
          const item = await rest(root, [info.rest_namespace, info.rest_base, id].join('/'),
            controller.signal, 'slug,template');
          if (typeof item.template === 'string') {
            input.template_known = true;
            input.template = item.template === 'default' ? '' : item.template;
          }
          if (typeof item.slug === 'string' && item.slug) {
            input.slug = item.slug;
            return input;
          }
        }
      } catch (_) { /* Public REST is optional. Keep missing inputs unknown. */ }
      finally { controller.abort(); clearTimeout(timer); }
    }
    const canonical = document.querySelector('link[rel~="canonical"][href]');
    if (canonical) {
      let url;
      try { url = new URL(canonical.href); } catch (_) { return input; }
      if (!['p', 'page_id', 'attachment_id'].some(key => url.searchParams.has(key))) {
        input.slug = url.pathname.split('/').filter(Boolean).pop() || '';
        input.slug_inferred = !!input.slug;
      }
    }
    return input;
  }

  function miss(method, reason) { return {status: 'not_found', method, reason}; }

  async function hierarchy(page, classes) {
    const [identity, input] = await Promise.all([theme(page), hierarchyInput(classes, page.id)]);
    if (identity.path) return cached(page, 'hierarchy', {theme_dir: identity.path, input});
  }

  function contentClaim(page, el) {
    const block = el.closest('.wp-block-post-content');
    if (!block) return miss('wp-post-content', 'no post-content block around this element');
    const query = block.closest('.wp-block-query,.wp-block-post-template');
    const source = {kind: 'wp-post'};
    let reason = query ? 'inside a post-content block in a query loop' : 'inside a post-content block';
    if (!query && page.id && document.querySelectorAll('.wp-block-post-content').length === 1) {
      source.id = page.id;
      reason = 'inside the single post-content block; body class identifies the post';
    }
    return {status: 'inferred', method: 'wp-post-content', source, reason};
  }

  function frequentClasses() {
    const elements = document.querySelectorAll('*');
    const counts = new Map();
    for (const el of elements) {
      for (const name of el.classList) counts.set(name, (counts.get(name) || 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n >= 10 && n > elements.length * 0.05)
      .sort((a, b) => b[1] - a[1]).slice(0, 200).map(([name]) => name));
  }

  function textMatch(page, el) {
    if (!page.frequent) page.frequent = frequentClasses();
    const classes = Array.from(el.classList).filter(c => !page.frequent.has(c));
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType !== 3) continue;
      const own = node.data.replace(/\s+/g, ' ').trim();
      if (own) text += (text ? ' ' : '') + own;
      if (text.length >= 80) break;
    }
    const parts = text.slice(0, 80).toLowerCase().match(/\p{L}+/gu) || [];
    const phrases = [];
    for (let i = 2; i < parts.length; ++i) phrases.push(parts.slice(i - 2, i + 1).join(' '));
    const words = parts.filter(w => [...w].length >= 6);
    const tokens = {id: el.id, classes, phrases, words, tag: el.localName};
    const key = JSON.stringify(tokens);
    if (!page.matches.has(key)) page.matches.set(key, cached(page, 'text_match', {tokens}));
    return page.matches.get(key);
  }

  // Page records describe the include, never an open span. For block
  // themes the canvas is core plumbing, so keep the native HTML hierarchy.
  async function annotation(page, walk, deadline) {
    const method = 'agnt-annotation';
    const span = walk.chain.length > 0;
    const paths = span ? walk.chain : [walk.page];
    const files = paths.filter(p => !/^db:(?:post|wp_template_part)\/[1-9]\d*$/.test(p));
    const resolved = new Map();
    if (files.length) {
      const identity = await Promise.race([theme(page), deadline]);
      const params = {theme_dir: identity.path || '', paths: files.map(p => decodeURIComponent(p))};
      const key = JSON.stringify(params);
      if (!page.annotations.has(key)) page.annotations.set(key, cached(page, 'annotation', params));
      const results = await Promise.race([page.annotations.get(key), deadline]);
      for (const [i, path] of files.entries()) {
        const result = results[i];
        if (result.status !== 'ok') {
          const reason = result.status === 'outside_project' ? 'outside project' : 'not found';
          const failure = miss(method, path + ': ' + reason);
          return span ? {file: failure, enclosing: failure} : {enclosing: failure};
        }
        resolved.set(path, result.path);
      }
    }
    const chain = paths.map(p => resolved.get(p) || p);
    const enclosing = {status:'mapped', method, chain};
    if (!span) {
      if (walk.inferred) {
        enclosing.status = 'inferred';
        enclosing.reason = "value at agnt's template_include filter; a later filter at the same priority can change it";
      }
      return {enclosing};
    }
    return {enclosing, file:{status:'mapped', method, path:chain.at(-1)}};
  }

  // Lookup results can be cached across picks. Copy claims with notes so
  // consuming them for one record never strips evidence from another.
  function normalizeClaims(claims, extraNotes) {
    const notes = new Set();
    const markup = {};
    for (const [slot, claim] of Object.entries(claims)) {
      if (!claim) continue;
      const {notes: evidence = [], ...fields} = claim;
      markup[slot] = fields;
      for (const note of evidence) notes.add(note);
    }
    for (const note of extraNotes) notes.add(note);
    if (notes.size) markup.notes = [...notes];
    return markup;
  }

  async function assemble(el, deadline) {
    const page = revision();
    const context = await Promise.race([page.context, deadline]);
    const walk = window.__devtool_markupWalk(el);
    if (walk.reason) {
      const failure = miss(context.stack === 'wordpress' ? 'agnt-annotation' : 'rails-annotation', walk.reason);
      return {file:failure, enclosing:failure};
    }
    if (context.stack !== 'wordpress') {
      const markup = context.hint ? {hint:context.hint} : {};
      if (walk.notes.length) markup.notes = walk.notes;
      return markup;
    }
    const classes = Array.from(page.body.classList);
    const idClass = classes.find(c => /^(postid|page-id|attachmentid|attachment-id)-\d+$/.test(c));
    const id = idClass && Number(idClass.split('-').pop());
    page.id = Number.isSafeInteger(id) && id > 0 ? id : undefined;
    const post = walk.chain.findLast(p => /^db:post\/[1-9]\d*$/.test(p));
    const content = post && Number.isSafeInteger(Number(post.slice(8))) ?
      {status:'mapped', method:'agnt-annotation', source:{kind:'wp-post', id:Number(post.slice(8))}} : contentClaim(page, el);
    const span = walk.chain.length > 0;
    const annotated = span || (walk.page && walk.page !== 'core:wp-includes/template-canvas.php');
    if (!annotated && !page.hierarchy) page.hierarchy = hierarchy(page, classes);
    const [identity, enclosing, file] = await Promise.allSettled([
      theme(page), annotated ? annotation(page, walk, deadline) : page.hierarchy,
      span ? undefined : Promise.resolve().then(() => textMatch(page, el))
    ].map(work => Promise.race([work, deadline])));
    function claim(result, method) {
      return result.status === 'fulfilled' ? result.value : miss(method, result.reason?.message || 'lookup failed');
    }
    const claims = {theme: claim(identity, 'wp-theme-assets'), file: claim(file, 'text-match'), content};
    if (annotated) {
      if (enclosing.status === 'fulfilled') Object.assign(claims, enclosing.value);
      else {
        claims.enclosing = claim(enclosing, 'agnt-annotation');
        if (span) claims.file = claims.enclosing;
      }
    } else if (identity.status === 'rejected' || claims.theme.path) {
      claims.enclosing = claim(enclosing, 'wp-hierarchy');
    }
    const notes = [...(walk.notes || [])];
    if (content.source) notes.push('post-content output can include dynamic blocks and plugin filters');
    const markup = normalizeClaims(claims, notes);
    if (context.hint && !walk.page) markup.hint = context.hint;
    return markup;
  }

  function forElement(el) {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeout)), 5000);
    });
    return assemble(el, deadline).catch(e => ({file: miss('provenance', e.message || timeout)}))
      .finally(() => clearTimeout(timer));
  }

  function references(el) {
    const names = new Map();
    function inactive(media) {
      return media?.mediaText && !window.matchMedia?.(media.mediaText).matches;
    }
    function selector(rule) {
      let text = rule.selectorText;
      for (let parent = rule.parentRule; parent; parent = parent.parentRule) {
        if (!parent.selectorText) continue;
        const scope = ':is(' + parent.selectorText + ')';
        text = text.includes('&') ? text.replaceAll('&', () => scope) : scope + ' ' + text;
      }
      return text;
    }
    function scan(rules) {
      for (const rule of rules) {
        if (names.size >= 20) return;
        if (inactive(rule.media)) continue;
        if (rule.cssRules) {
          // Only descend into groups with known applicability. In particular,
          // container queries and scoped rules need more than el.matches().
          if (rule.type === CSSRule.SUPPORTS_RULE) {
            if (!window.CSS?.supports?.(rule.conditionText)) continue;
          } else if (!rule.selectorText && !rule.media && rule.constructor.name !== 'CSSLayerBlockRule') continue;
          scan(rule.cssRules);
        }
        if (!rule.selectorText || !rule.style) continue;
        try { if (!el.matches(selector(rule))) continue; }
        catch (_) { continue; }
        scanStyle(rule.style);
      }
    }
    function scanStyle(style) {
      for (let i = 0; i < style.length && names.size < 20; ++i) {
        const property = style[i];
        const value = style.getPropertyValue(property);
        for (const match of value.matchAll(/var\(\s*(--wp--(?:preset|custom)--[\w-]+)/g)) {
          if (!names.has(match[1])) names.set(match[1], {property, value});
          if (names.size >= 20) return;
        }
      }
    }
    if (el.style) scanStyle(el.style);
    for (const sheet of document.styleSheets) {
      if (sheet.disabled || inactive(sheet.media) || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
      try { scan(sheet.cssRules); } catch (e) { if (e.name !== 'SecurityError') throw e; }
    }
    return names;
  }

  // Resolve both values as the consuming property, so #abc and rgb(...) agree.
  function compare(el, {property, value}, name, declared) {
    const root = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
    const style = getComputedStyle(el);
    const active = style.getPropertyValue(name).trim();
    if (!root || !declared || !active || property.startsWith('--')) return null;
    const values = [value, active, declared].join(' ');
    const parentRelative = (property === 'font-size' && /[\d.](?:%|(?:em|ex|ch|cap|ic)\b)/i.test(values)) ||
      (property === 'line-height' && /[\d.]lh\b/i.test(values));
    if (parentRelative && !el.parentElement) return null;
    const parentStyle = parentRelative && getComputedStyle(el.parentElement);
    if (property !== 'font-size' && /[\d.]%/.test(values)) return null;
    if (/[\d.]cq(?:w|h|i|b|min|max)\b/i.test(values)) return null;
    const relative = /[\d.](?:em|ex|ch|cap|ic|lh|rlh)\b/i.test(values);
    if (root.ownerDocument !== el.ownerDocument && /[\d.]r(?:em|lh)\b/i.test(values)) return null;
    // Leave comparisons requiring another custom property or layout context unknown.
    function copyMetrics(target, source, omit) {
      for (const key of ['font-size', 'line-height', 'font-family', 'font-weight', 'font-style', 'font-stretch', 'writing-mode']) {
        if (key !== omit) target.style.setProperty(key, source.getPropertyValue(key));
      }
    }
    function resolve(token) {
      const substituted = value.replace(/var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g,
        (ref, key) => key === name ? token : ref);
      if (/\b(?:var|env|attr|url)\(|\b(?:inherit|currentcolor|revert)\b/i.test(substituted)) return '';
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
      if (relative && (!parentStyle || property !== 'font-size')) copyMetrics(probe, style, property);
      probe.style.setProperty(property, substituted);
      if (!probe.style.getPropertyValue(property)) return '';
      let mount = probe;
      if (parentStyle) {
        mount = document.createElement('span');
        copyMetrics(mount, parentStyle);
        mount.appendChild(probe);
      }
      root.appendChild(mount);
      try { return getComputedStyle(probe).getPropertyValue(property); }
      finally { mount.remove(); }
    }
    const a = resolve(active), b = resolve(declared);
    return a && b ? a === b : null;
  }

  async function lookupTokens(el) {
    const page = revision();
    if ((await page.context).stack !== 'wordpress') return [];
    const identity = await theme(page);
    if (!identity.path) return [];
    const refs = [...references(el)];
    const results = await Promise.allSettled(refs.map(async ([name, declaration]) => {
      if (!page.tokens.has(name)) page.tokens.set(name, cached(page, 'token', {name, theme_dir: identity.path}));
      const {claim, declared} = await page.tokens.get(name);
      return {name, claim, declared, computedMatches: compare(el, declaration, name, declared)};
    }));
    return results.map((result, i) => result.status === 'fulfilled' ? result.value : {
      name: refs[i][0], claim: miss('wp-theme-json', result.reason?.message || 'token lookup failed'),
      declared: '', computedMatches: null
    });
  }

  function tokensFor(el) { return bounded(lookupTokens(el)); }

  // Keep wording in sync with internal/agentmsg/format.go and testdata/style-edit/markup-*.
  function locations(claim) {
    return claim.items.map(item => item.path + (item.line ? ':' + item.line : '')).join(', ');
  }

  function partialSearch(claim, reason) {
    const {searched, total} = claim.search;
    const files = (total == null ? 'the ' + searched : searched + ' of ' + total) +
      ((total ?? searched) === 1 ? ' file' : ' files');
    const hits = claim.count === 1 ? 'one candidate' : claim.count ? claim.count + ' candidates' : 'no matches';
    return hits + ' in ' + files + ' searched (search incomplete' + (reason ? ', stopped: ' + reason : '') + ')' +
      (claim.items?.length ? ': ' + locations(claim) : '');
  }

  function formatMarkupLine(markup) {
    if (!markup) return '';
    const {file, enclosing, content, line, theme, hint} = markup;
    const parts = [];
    const seen = new Set();
    function reasonOnce(reason) {
      if (seen.has(reason)) return '';
      seen.add(reason);
      return reason;
    }
    function addReason(reason, prefix = '') {
      if (reason !== 'proxy has no project directory' && reasonOnce(reason)) parts.push(prefix + reason);
    }
    function candidates(label, claim) {
      const reason = reasonOnce(claim.reason);
      return label + ' candidates (' + claim.count + '): ' + locations(claim) + (reason ? ' (' + reason + ')' : '');
    }
    if (theme?.path && theme.reason?.includes("assumed this repository's theme")) addReason(theme.reason);
    if (content && content.source) {
      const post = content.source.id ? 'post ' + content.source.id :
        content.reason && content.reason.includes('query') ? 'a post in a query loop' : 'a post';
      parts.push('inside the post-content output of ' + post + ' (database); edit it in the block editor, or in the block or plugin that renders it');
    }
    if (enclosing?.search?.complete === false) {
      parts.push('Template search: ' + partialSearch(enclosing, reasonOnce(enclosing.reason)));
    } else if (enclosing && enclosing.method === 'wp-hierarchy' && enclosing.chain) {
      parts.push('template ' + enclosing.chain[0] + ', inferred from the template hierarchy; a plugin can change it through template_include');
    } else if (enclosing?.method === 'agnt-annotation' && enclosing.chain && file?.method !== 'agnt-annotation') {
      parts.push('template ' + enclosing.chain[0] + (enclosing.reason ? ', inferred: ' + enclosing.reason : ' (agnt annotation)'));
    } else if (enclosing && enclosing.items) {
      parts.push(candidates('template', enclosing));
    } else if (enclosing && enclosing.status === 'not_found') {
      addReason(enclosing.reason);
    } else if (theme && !theme.path) {
      if (theme.search?.complete === false) parts.push('Theme search: ' + partialSearch(theme, reasonOnce(theme.reason)));
      else if (theme.items) parts.push(candidates('theme', theme));
      else addReason(theme.reason);
    }
    if (hint) parts.push('to add template mapping, put ' + hint.setting + ' in ' + hint.file + (hint.why ? '. ' + hint.why : ''));
    if (file && file.path) {
      const how = file.method === 'rails-annotation' ? "Rails view annotation: the element is in this file's output" :
        file.method === 'agnt-annotation' ? "agnt annotation: the element is in this output" :
        file.status === 'inferred' && reasonOnce(file.reason) ? 'inferred: ' + file.reason : file.method;
      let description = file.path + ' (' + how + ')';
      if (line && line.search?.complete !== false && line.count === 1 && line.items[0].line) description += ', likely line ' + line.items[0].line + ' (text match, 1 match)';
      else if (line && line.search?.complete !== false && line.status === 'not_found') description += '; no line found by text match';
      if (enclosing && enclosing.chain && enclosing.chain.length > 1) {
        description += '; inside ' + enclosing.chain.slice(0, -1).reverse().join(' ← ');
      }
      parts.push(description);
    } else if (file?.search?.complete === false) {
      parts.push('Text search: ' + partialSearch(file, reasonOnce(file.reason)));
    } else if (file && file.items) {
      if (file.count === 1) parts.push('Element likely in ' + locations(file) + ' (text match, 1 of 1)');
      else parts.push('Text search found ' + file.count + ' candidates: ' + locations(file));
    } else if (file && !(content && content.source)) addReason(file.reason, 'not found — ');
    if (line?.search?.complete === false) parts.push('Line search: ' + partialSearch(line, reasonOnce(line.reason)));
    for (const note of markup.notes || []) {
      addReason(note);
    }
    return parts.length ? 'markup: ' + parts.join('. ') : '';
  }

  function formatTokenLines(tokens) {
    return (tokens || []).map(({name, claim, declared, computedMatches}) => {
      let value = claim.path ? claim.path + (claim.line ? ':' + claim.line : '') +
        (claim.pointer ? ' ' + claim.pointer : '') + ' = ' + declared + ' (inferred, origin unknown)' : claim.reason;
      if (claim.search?.complete === false) value = partialSearch(claim, claim.reason);
      else if (claim.items?.length) value += '; candidates: ' + locations(claim);
      const variations = (claim.variations || []).filter(v => v.path !== claim.path || v.line !== claim.line);
      if (variations.length) {
        value += '; variations: ' + variations.slice(0, 3).map(v => v.path + ':' + v.line + ' = ' + v.declared).join(', ');
        if (variations.length > 3) value += ', +' + (variations.length - 3) + ' more';
      }
      if (computedMatches === false) value += '; the active value differs from this file; a child theme, style variation or Site Editor change may override it';
      return 'tokens: ' + name + ' — ' + value;
    });
  }

  function hintRow(markup, draft, ui) {
    if (!markup || !markup.hint) return null;
    const {setting, file} = markup.hint;
    const key = 'agnt:provenance-hint-dismissed:' + location.origin + ':' + setting;
    try { if (localStorage.getItem(key)) return null; } catch (_) { /* storage disabled */ }
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding:8px;font-size:12px;overflow-wrap:anywhere';
    if (ui) row.style.color = ui.TOKENS.colors.textMuted;
    row.textContent = 'Map elements to templates: ' + setting + ' in ' + file + (markup.hint.why ? '. ' + markup.hint.why : '');
    function action(label, click) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      if (ui) button.style.cssText = ui.STYLES.toolBtn + ';width:auto';
      button.onclick = click;
      row.appendChild(button);
    }
    let clipboardError = false;
    action('Copy', async () => {
      try { await navigator.clipboard.writeText(setting); }
      catch (_) {
        if (!clipboardError) row.append(' Clipboard unavailable. Select the setting to copy it.');
        clipboardError = true;
      }
    });
    action('Dismiss', () => {
      try { localStorage.setItem(key, '1'); } catch (_) { /* dismiss for this view */ }
      row.remove();
    });
    action('Ask AI to add it', () => {
      const text = setting.startsWith('agnt wordpress plugin > ') ?
        'Please install the development-only agnt mu-plugin in ' + file + ' using `' + setting + '`. ' + (markup.hint.why || '') :
        'Please add `' + setting + '` to `' + file + '`. It is a development-only setting that lets agnt map page elements to templates. Change nothing else.';
      if (draft) draft(text);
      else {
        const indicator = window.__devtool_indicator;
        indicator.setMessage(text);
        indicator.togglePanel(true);
        indicator.switchTab('compose');
      }
    });
    return row;
  }

  window.__devtool_provenance = {forElement, tokensFor, formatMarkupLine, formatTokenLines, hintRow};
})();
