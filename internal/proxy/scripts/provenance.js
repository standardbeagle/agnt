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
        matches: new Map(), tokens: new Map()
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
    if (!page.theme) {
      const urls = Array.from(document.querySelectorAll('link[href],script[src],img[src]'),
        el => el.href || el.currentSrc || el.src);
      const assets = urls.map(url => url.split(/[?#]/)[0]).filter(url => /\/themes\/[^/]+\//.test(url));
      page.theme = cached(page, 'theme', {asset_urls: [...new Set(assets)]});
    }
    return page.theme;
  }

  // Discovery can point to a subdirectory or a plain ?rest_route=/ root.
  async function rest(root, route, signal, fields) {
    const url = new URL(root);
    if (url.searchParams.has('rest_route')) url.searchParams.set('rest_route', '/' + route);
    else url.pathname = url.pathname.replace(/\/?$/, '/') + route;
    if (fields) url.searchParams.set('_fields', fields);
    const response = await fetch(url.href, {credentials: 'omit', signal});
    if (!response.ok) throw new Error('WordPress REST ' + response.status);
    return response.json();
  }

  async function hierarchyInput(classes, id) {
    const single = classes.find(c => c.startsWith('single-') && !c.startsWith('single-format-'));
    const type = classes.includes('page') || classes.some(c => /^page-id-\d+$/.test(c))
      ? 'page' : single ? single.slice(7) : classes.includes('attachment') ? 'attachment' : '';
    const input = {
      body_classes: classes, post_type: type, slug: '', slug_inferred: false,
      template: '', template_known: false,
      is_front_page: classes.includes('home'), is_posts_page: classes.includes('blog')
    };
    if (!id || !type) return input;
    const link = document.querySelector('link[rel="https://api.w.org/"][href]');
    if (link) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const info = await rest(link.href, 'wp/v2/types/' + encodeURIComponent(type), controller.signal);
        if (info.rest_namespace && info.rest_base) {
          const item = await rest(link.href, [info.rest_namespace, info.rest_base, id].join('/'),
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
      finally { clearTimeout(timer); }
    }
    const canonical = document.querySelector('link[rel~="canonical"][href]');
    if (canonical) {
      const url = new URL(canonical.href);
      if (!['p', 'page_id', 'attachment_id'].some(key => url.searchParams.has(key))) {
        input.slug = url.pathname.split('/').filter(Boolean).pop() || '';
        input.slug_inferred = !!input.slug;
      }
    }
    return input;
  }

  function miss(method, reason) { return {status: 'not_found', method, reason}; }

  async function pageClaims(page) {
    const classes = Array.from(page.body.classList);
    const idClass = classes.find(c => /^(postid|page-id)-\d+$/.test(c));
    const id = idClass && Number(idClass.split('-').pop());
    page.id = Number.isSafeInteger(id) && id > 0 ? id : undefined;
    const identity = await theme(page);
    const markup = {theme: identity};
    if (identity.path) {
      const input = await hierarchyInput(classes, page.id);
      const {notes, ...claim} = await cached(page, 'hierarchy', {theme_dir: identity.path, input});
      markup.enclosing = claim;
      if (notes) markup.notes = notes;
    }
    return markup;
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
      if (node.nodeType === 3) text += node.data.slice(0, 80) + ' ';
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

  async function assemble(el) {
    const page = revision();
    const context = await page.context;
    if (context.stack !== 'wordpress') return context.hint ? {hint: context.hint} : {};
    if (!page.claims) page.claims = pageClaims(page);
    const [claims, file] = await Promise.all([page.claims, textMatch(page, el)]);
    const content = contentClaim(page, el);
    const markup = {...claims, file, content};
    if (context.hint) markup.hint = context.hint;
    if (content.source) markup.notes = [...(claims.notes || []), 'post-content output can include dynamic blocks and plugin filters'];
    return markup;
  }

  function forElement(el) {
    return bounded(assemble(el)).catch(e => ({file: miss('provenance', e.message || timeout)}));
  }

  function references(el) {
    const names = new Map();
    function inactive(media) {
      return media && media.mediaText && window.matchMedia && !matchMedia(media.mediaText).matches;
    }
    function scan(rules) {
      for (const rule of rules) {
        if (names.size >= 20) return;
        if (inactive(rule.media)) continue;
        if (rule.cssRules) scan(rule.cssRules);
        if (!rule.selectorText || !rule.style) continue;
        try { if (!el.matches(rule.selectorText)) continue; }
        catch (_) { continue; }
        for (let i = 0; i < rule.style.length; ++i) {
          const property = rule.style[i];
          const value = rule.style.getPropertyValue(property);
          for (const match of value.matchAll(/var\(\s*(--wp--(?:preset|custom)--[\w-]+)/g)) {
            if (!names.has(match[1])) names.set(match[1], property);
            if (names.size >= 20) return;
          }
        }
      }
    }
    for (const sheet of document.styleSheets) {
      if (sheet.disabled || inactive(sheet.media) || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
      try { scan(sheet.cssRules); } catch (e) { if (e.name !== 'SecurityError') throw e; }
    }
    return names;
  }

  // Resolve both values as the consuming property, so #abc and rgb(...) agree.
  function compare(el, property, name, declared) {
    const root = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
    const active = getComputedStyle(el).getPropertyValue(name).trim();
    if (!root || !declared || !active || property.startsWith('--')) return null;
    function resolve(value) {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
      probe.style.setProperty(property, value);
      if (!probe.style.getPropertyValue(property)) return '';
      root.appendChild(probe);
      try { return getComputedStyle(probe).getPropertyValue(property); }
      finally { probe.remove(); }
    }
    const a = resolve(active), b = resolve(declared);
    return a && b ? a === b : null;
  }

  async function lookupTokens(el) {
    const page = revision();
    if ((await page.context).stack !== 'wordpress') return [];
    const identity = await theme(page);
    if (!identity.path) return [];
    return Promise.all([...references(el)].map(async ([name, property]) => {
      if (!page.tokens.has(name)) page.tokens.set(name, cached(page, 'token', {name, theme_dir: identity.path}));
      const {claim, declared} = await page.tokens.get(name);
      return {name, claim, declared, computedMatches: compare(el, property, name, declared)};
    }));
  }

  function tokensFor(el) { return bounded(lookupTokens(el)); }

  // Keep wording in sync with overlay_format.go and testdata/style-edit/markup-*.
  function locations(claim) {
    return claim.items.map(item => item.path + (item.line ? ':' + item.line : '')).join(', ');
  }

  function formatMarkupLine(markup) {
    if (!markup) return '';
    const {file, enclosing, content, line, theme, hint} = markup;
    const parts = [];
    if (content && content.source) {
      const post = content.source.id ? 'post ' + content.source.id :
        content.reason && content.reason.includes('query') ? 'a post in a query loop' : 'a post';
      parts.push('inside the post-content output of ' + post + ' (database); edit it in the block editor, or in the block or plugin that renders it');
    } else if (enclosing && enclosing.method === 'wp-hierarchy' && enclosing.chain) {
      parts.push('template ' + enclosing.chain[0] + ', inferred from the template hierarchy; a plugin can change it through template_include');
    } else if (enclosing && enclosing.items) {
      parts.push('template candidates (' + enclosing.count + '): ' + locations(enclosing) + ' (' + enclosing.reason + ')');
    } else if (enclosing && enclosing.status === 'not_found') {
      parts.push(enclosing.reason);
    } else if (theme && !theme.path) {
      parts.push(theme.items ? 'theme candidates (' + theme.count + '): ' + locations(theme) + ' (' + theme.reason + ')' : theme.reason);
    }
    if (hint) parts.push('to add template mapping, put ' + hint.setting + ' in ' + hint.file);
    if (file && file.path) {
      const how = file.method === 'rails-annotation' ? "Rails view annotation: the element is in this file's output" :
        file.status === 'inferred' ? 'inferred: ' + file.reason : file.method;
      let description = file.path + ' (' + how + ')';
      if (line && line.count === 1 && line.items[0].line) description += ', likely line ' + line.items[0].line + ' (text match, 1 match)';
      else if (line && line.status === 'not_found') description += '; no line found by text match';
      if (enclosing && enclosing.chain && enclosing.chain.length > 1) {
        description += '; inside ' + enclosing.chain.slice(0, -1).reverse().join(' ← ');
      }
      parts.push(description);
    } else if (file && file.items) {
      if (file.count === 1) parts.push('Element likely in ' + locations(file) + ' (text match, 1 of 1)');
      else parts.push('Text search found ' + file.count + ' candidates: ' + locations(file));
    } else if (file && !(content && content.source)) parts.push('not found — ' + file.reason);
    for (const claim of [theme, enclosing, file, line]) {
      if (claim && claim.search && !claim.search.complete) parts.push('Partial search: ' + claim.reason);
    }
    parts.push(...(markup.notes || []));
    return parts.length ? 'markup: ' + parts.join('. ') : '';
  }

  function formatTokenLines(tokens) {
    return (tokens || []).map(({name, claim, declared, computedMatches}) => {
      let value = claim.path ? claim.path + (claim.line ? ':' + claim.line : '') +
        (claim.pointer ? ' ' + claim.pointer : '') + ' = ' + declared + ' (inferred, origin unknown)' : claim.reason;
      if (computedMatches === false) value += '; the active value differs from this file: a child theme, style variation or Site Editor change overrides it';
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
    row.textContent = 'Map elements to templates: ' + setting + ' in ' + file;
    function action(label, click) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      if (ui) button.style.cssText = ui.STYLES.toolBtn + ';width:auto';
      button.onclick = click;
      row.appendChild(button);
    }
    action('Copy', async () => {
      try { await navigator.clipboard.writeText(setting); }
      catch (_) { row.append(' Clipboard unavailable. Select the setting to copy it.'); }
    });
    action('Dismiss', () => {
      try { localStorage.setItem(key, '1'); } catch (_) { /* dismiss for this view */ }
      row.remove();
    });
    action('Ask AI to add it', () => {
      const text = 'Please add `' + setting + '` to `' + file + '`. It is a development-only setting that lets agnt map page elements to templates. Change nothing else.';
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
