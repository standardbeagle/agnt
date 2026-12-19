// A document-order walk, including siblings of <html>. Share stack tails
// between elements so deeply nested output doesn't require quadratic space.
(function() {
  'use strict';
  let snapshot;
  function invalidate(records) {
    if (!records.length || !window.document) return;
    const root = window.__devtoolGetMountRoot?.();
    const mount = root?.host || root;
    if (!mount || mount === document.body || records.some(r => !mount.contains(r.target))) snapshot = null;
  }
  const observer = new MutationObserver(invalidate);

  function walk() {
    const start = performance.now();
    const elements = new WeakMap();
    const literals = new Set();
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
    let top, page, inferred = false, nodes = 0, comments = 0;
    function fail(reason) { return {reason, page}; }
    function budget(limit) { return fail('page too large to walk (' + limit + ')'); }
    function literal(value) {
      if (!value.includes('<!--')) return;
      const match = /<!--\s*(?:BEGIN|END|agnt-template)\s+(.+?)\s*-->/.exec(value);
      if (match) literals.add('literal template annotation visible for ' + match[1]);
    }
    for (let node; (node = walker.nextNode());) {
      if (++nodes > 200000) return budget('200,000 nodes');
      if (nodes % 256 === 0 && performance.now() - start > 200) return budget('200 ms');
      if (node.nodeType === 1) {
        if (top) elements.set(node, top);
        for (const attr of node.attributes) literal(attr.value);
      } else if (node.nodeType === 3) {
        literal(node.data);
      } else if (node.nodeType === 8) {
        if (++comments > 50000) return budget('50,000 comments');
        const match = /^(BEGIN|END|agnt-template|agnt-skipped) (.+)$/.exec(node.data.trim());
        if (!match) continue;
        const [, kind, path] = match;
        if (kind === 'agnt-skipped') {
          const [part, context = 'title'] = path.split(' ');
          if (context === 'orphan') {
            literals.add('template part ' + part + ' has an unmatched annotation; not mappable');
            continue;
          }
          const where = context === 'attribute' ? 'an attribute' : context === 'comment' ? 'a comment' : '<' + context + '>';
          literals.add('template part ' + part + ' writes inside ' + where + '; not mappable');
        } else if (kind === 'agnt-template') {
          inferred = path.startsWith('inferred:');
          page = path.replace(/^inferred:/, '');
        } else if (kind === 'BEGIN') {
          top = {path, parent:top};
        } else if (top?.path === path) {
          top = top.parent;
        } else {
          return fail('template annotations are unbalanced (END ' + path +
            (top ? ' does not match the open BEGIN ' + top.path : ' has no open BEGIN') + ')');
        }
      }
    }
    if (top) return fail('template annotations are unbalanced (open BEGIN ' + top.path + ' at end of document)');
    if (performance.now() - start > 200) return budget('200 ms');
    return {elements, page, inferred, notes:[...literals]};
  }

  window.__devtool_markupWalk = function(el) {
    // A picker can run in the same task as a frame replacement.
    invalidate(observer.takeRecords());
    if (!snapshot) {
      snapshot = walk();
      observer.observe(document, {childList:true, subtree:true});
    }
    const {elements, ...result} = snapshot;
    const chain = [];
    for (let entry = elements?.get(el); entry; entry = entry.parent) chain.push(entry.path);
    return {...result, chain:chain.reverse()};
  };
})();
