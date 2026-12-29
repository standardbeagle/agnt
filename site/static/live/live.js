// The workbench every live demo shares: a guide, the sample app behind agnt,
// and a side panel. A demo module supplies the app's name, the engine's features
// it uses (engine/main.go), the steps, and any side panel only it has.
import { start, call, onEngine, runURL } from './engine.js';
import { demos } from './demos.js';

const name = document.body.dataset.demo;
const demo = (await import('./demos/' + name + '.js')).default;
const el = (tag, props, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};
const $ = (s) => document.querySelector(s);

// ---- Frame ----
const picker = el('select', { onchange: () => { location.href = picker.value; } });
picker.setAttribute('aria-label', 'Choose a live demo');
for (const d of demos) picker.append(el('option', { value: d.id, textContent: d.title, selected: d.id === name }));
const logo = el('img', { src: '../img/logo.svg', alt: '' });
document.body.prepend(el('header', { className: 'top' },
  el('a', { className: 'home', href: '../' }, logo, 'agnt'), picker,
  el('a', { className: 'docs', href: demo.docs.href, textContent: demo.docs.text })));

const steps = el('ol', { className: 'steps' });
$('.guide').append(steps, ...(demo.note ? [el('p', { className: 'note', textContent: demo.note })] : []));

const appFrame = el('iframe', { title: demo.appTitle });
const where = el('span', { className: 'where' });
const appPane = el('section', { className: 'pane' }, el('header', {}, el('h2', { textContent: demo.appTitle }), where), el('div', { className: 'sheet' }, appFrame));
const tabs = el('div', { className: 'tabs', role: 'tablist' });
const sheet = el('div', { className: 'sheet' });
const sidePane = el('section', { className: 'pane' }, el('header', {}, tabs), sheet);
document.body.append(appPane, sidePane);

// ---- Side panel ----
const views = {};
function addView(id, title, node) {
  const tab = el('button', { type: 'button', role: 'tab', textContent: title, onclick: () => show(id) });
  node.classList.add('view');
  node.setAttribute('role', 'tabpanel');
  tabs.append(tab);
  sheet.append(node);
  views[id] = { tab, node };
}
function show(id) {
  for (const [k, v] of Object.entries(views)) {
    v.node.hidden = k !== id;
    v.tab.setAttribute('aria-selected', k === id);
  }
}
const empty = (text) => el('div', { className: 'empty' }, el('p', { textContent: text }));

const makers = {
  library() {
    const node = el('div', {}, empty('Nothing here yet. Build the library, and agnt fills this in from the pages of the site.'));
    addView('library', 'Design library', node);
  },
  ai() {
    const node = el('div', { className: 'feed' }, empty('Quiet so far. Anything agnt tells your AI shows up here, word for word.'));
    addView('ai', 'What your AI gets', node);
    ctx.heard = (text) => {
      node.querySelector('.empty')?.remove();
      node.prepend(el('article', {}, el('time', { textContent: new Date().toLocaleTimeString() }), el('pre', { textContent: text })));
    };
    onEngine((m) => { if (m.ai) ctx.heard(m.ai); });
  },
  files() { addView('files', 'Edit the site', editor.node); },
};

const rank = (f) => ['js', 'css', 'html'].indexOf(f.split('.').pop()) & 3;
const editor = (() => {
  const pick = el('select', {}), text = el('textarea', { spellcheck: false }), said = el('p', { className: 'said' });
  const save = el('button', { className: 'btn', type: 'button', textContent: 'Save' });
  pick.setAttribute('aria-label', 'File');
  text.setAttribute('aria-label', 'File contents');
  said.setAttribute('role', 'status');
  let files = {}, last;
  const open = (name) => { last = name; pick.value = name; text.value = files[name]; };
  pick.onchange = () => open(pick.value);
  text.oninput = () => { files[pick.value] = text.value; said.textContent = ''; };
  text.onkeydown = (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); save.click(); } };
  save.onclick = async () => {
    await call('write', pick.value, text.value);
    refresh(pick.value);
    said.textContent = 'Saved. The site has picked it up.';
    dispatchEvent(new CustomEvent('live-saved', { detail: pick.value }));
  };
  return {
    node: el('div', { className: 'files' }, el('div', { className: 'bar' }, pick, save, said), text),
    async load() {
      files = await call('files');
      pick.replaceChildren(...Object.keys(files).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((n) => el('option', { value: n, textContent: n })));
      open(files[last] ? last : pick.value);
    },
    // find opens a file with some of its text selected.
    find(name, needle) {
      open(name);
      const at = text.value.indexOf(needle);
      if (at < 0) return false;
      text.focus();
      text.setSelectionRange(at, at + needle.length);
      return true;
    },
    async replace(name, from, to) {
      open(name);
      if (!text.value.includes(from)) return false;
      files[name] = text.value = text.value.replace(from, to);
      await save.onclick();
      return true;
    },
  };
})();

// refresh does what a dev server's hot reload does: swap a stylesheet in
// place, reload for anything else.
function refresh(file) {
  const visit = (w) => {
    try {
      const links = [...w.document.querySelectorAll('link[rel=stylesheet]')].filter((l) => new URL(l.href).pathname.endsWith('/' + file));
      for (const l of links) l.href = l.href.split('?')[0] + '?' + Date.now();
      if (!links.length && file.endsWith('.html') && w === contentWindow()) w.location.reload();
      for (let i = 0; i < w.length; i++) visit(w[i]);
    } catch (e) { if (e.name !== 'SecurityError') throw e; }
  };
  visit(window);
}

// The proxy frames the app inside its own page, so the app is one level down.
const contentWindow = () => appFrame.contentWindow.document.getElementById('__devtool_content_frame')?.contentWindow || null;
setInterval(() => {
  const w = contentWindow();
  try { if (w) where.textContent = 'http://localhost:8080' + (w.location.pathname.replace(/^.*?\/(?:in|run)\/[a-z0-9]+/, '') || '/'); } catch { /* the app went to another site */ }
}, 400);

// ---- Steps ----
const ctx = {
  call, show, editor, el, views,
  goto(path) { appFrame.src = runURL(path); },
  app: contentWindow,
  shell: () => appFrame.contentWindow,
  // reload settles once the app's own page has loaded again.
  reload() {
    const f = appFrame.contentWindow.document.getElementById('__devtool_content_frame');
    return new Promise((r) => { f.addEventListener('load', r, { once: true }); f.contentWindow.location.reload(); });
  },
  // fail has the sample app's own server answer its next slow query with an error.
  fail: (count) => contentWindow().fetch('/__fault?count=' + count, { method: 'POST' }),
  hold(which) { appPane.classList.toggle('held', which === 'app'); sidePane.classList.toggle('held', which === 'side'); },
  next() { go(at + 1); },
  frame(view, path) {
    const node = views[view].node, f = el('iframe', { title: views[view].tab.textContent, src: runURL(path) });
    node.replaceChildren(f);
    return f;
  },
};
let at = -1;
const items = demo.steps.map((s, i) => {
  const said = el('p', { className: 'said' });
  said.setAttribute('role', 'status');
  const say = (t, bad) => { said.textContent = t; said.classList.toggle('bad', !!bad); };
  const acts = el('div', { className: 'acts' }, ...s.actions.map((a) => {
    const b = el('button', { type: 'button', className: 'btn' + (a.plain ? ' plain' : ''), textContent: a.label });
    b.onclick = async () => {
      b.disabled = true;
      try { await a.run(ctx, say); } catch (e) { console.error(e); say('That did not work: ' + e.message, true); } finally { b.disabled = false; }
    };
    return b;
  }));
  const h = el('h2', {}, el('button', { type: 'button', textContent: s.title, onclick: () => go(i) }));
  const li = el('li', {}, h, ...s.text.map((t) => el('p', { textContent: t })), acts, said);
  steps.append(li);
  return { li, s };
});
function go(i) {
  if (i >= items.length) return;
  at = i;
  items.forEach(({ li }, k) => { li.classList.toggle('now', k === i); li.classList.toggle('done', k < i); li.toggleAttribute('aria-current', k === i); });
  items[i].s.enter?.(ctx);
  items[i].li.scrollIntoView({ block: 'nearest' });
}

// ---- Start ----
const wait = $('.wait');
try {
  for (const p of demo.panels) if (makers[p]) makers[p](); else addView(p, demo.views[p].title, demo.views[p].make(ctx));
  show(demo.panels[0]);
  await start(demo.app, demo.uses || [], (f) => {
    wait.style.setProperty('--got', 0.15 + 0.85 * f);
    if (f === 1) wait.querySelector('p').textContent = 'Starting agnt in this tab…';
  });
  if (demo.panels.includes('files')) await editor.load();
  await new Promise((r) => { appFrame.addEventListener('load', r, { once: true }); ctx.goto(demo.path || '/'); });
  wait.hidden = true;
  go(0);
  document.body.dataset.state = 'ready';
} catch (e) {
  console.error(e);
  wait.querySelector('p').textContent = e.message;
  document.body.dataset.state = 'failed';
}
