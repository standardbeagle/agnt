package crawlmodel

// SnapshotJS is a function expression for the browser PageView.
// Pass scope and selectors as JSON data. Derive Visible from the length of
// each text array so the counts and texts cannot describe different frames.
// Invalid selectors must throw, since treating them as empty proves absence.
const SnapshotJS = `((scope, selectors) => {
  const roots = scope ? document.querySelectorAll(scope) : [document];
  const texts = Object.create(null);
  for (const selector of selectors) {
    const nodes = roots[0]?.querySelectorAll(selector) ?? [];
    texts[selector] = Array.from(nodes)
      .filter(node => node.getClientRects().length > 0 &&
        node.checkVisibility({visibilityProperty: true, opacityProperty: true}))
      .map(node => node.innerText ?? node.textContent);
  }
  const documentId = window.__agntCrawlDocumentId ??= crypto.randomUUID();
  return {documentId, path: location.pathname, url: location.href, found: roots.length, texts};
})`
