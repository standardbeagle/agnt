---
sidebar_position: 17
---

# Page access (`window.__devtool_page`)

Every auditor and analyzer reads the host page through one module, `page-dom.js`, published as `window.__devtool_page`. That covers the design, CSS, DOM, quality, security, performance and accessibility audits, layout diagnostics, inspection, responsive mode, text-fragility, and design mode's scheme extraction. It loads before all of them. Each function states the root it works from, and the rules below hold for every function unless its doc comment says otherwise.

## Root contract

| | |
|---|---|
| **Document** | The host app's document, the page agnt is proxying, resolved through `window.__devtool_context`. In a content frame, or an unwrapped top-level page, that is the window's own document. In the chrome shell it is the **active content frame's** document, never the shell's. A shell with no reachable content frame gets an empty document, so agnt's chrome is never graded. |
| **Tree** | Light DOM only. Shadow roots in the page are not pierced; a caller that needs a shadow tree walks `el.shadowRoot` itself. |
| **Always excluded** | agnt's own injection: the `#__devtool-root` host and its whole shadow tree, every `#__devtool-*` / `.__devtool*` node, nodes carrying `data-agnt-*`, `data-devtool-ui`, `data-devtool-probe` or `data-devtool-impeccable`, agnt's stylesheets (owned by such a node or served from `/__devtool*`), and the `--agnt-*` / `--devtool-*` custom properties. |

`data-agnt-ignore` is **not** an agnt node. It is your marker for deliberate overlap or clipping (see [Layout Diagnostics](./layout-diagnostics.md#data-agnt-ignore)), and the element stays in every audit.

## API

| Function | Answers |
|---|---|
| `doc()`, `html()`, `body()`, `win()` | The resolved host document, its root and body, and its window |
| `query(sel, from?)`, `queryAll(sel, from?)` | `querySelector` / `querySelectorAll` minus agnt nodes. `queryAll` returns an Array; an invalid selector answers `null` / `[]` |
| `getById(id)`, `children(el)`, `walk(fn, {from})` | Lookup, element children and a tree walk, all without agnt nodes |
| `styleSheets()`, `cssRules()` | The page's sheets and their rules minus agnt's; `cssRules().inaccessible` counts cross-origin sheets |
| `customProperties()` | `:root` / `html` custom properties, nested rules included, minus `--agnt-*` / `--devtool-*` |
| `computed(el, pseudo?)`, `rect(el)` | Computed style through the element's own window, and its border box |
| `elementFromPoint(x, y)`, `elementsFromPoint(x, y)` | The hit-test stack with agnt's overlay skipped, so agnt on top answers the page element beneath |
| `selectorFor(el)` | A selector that is never empty; `ambiguousSelector(el)` reports a tag/class path that may match more than one element |
| `cleanClone()` | A detached `<html>` clone with agnt's nodes and inline tokens removed (for text and regex scans) |
| `view()` | A document proxy for vendored code (the Impeccable detector) whose queries, sheets and hit tests go through this module |
| `forWindow(w)` | The same API rooted at another same-origin window (responsive mode measuring the content frame) |
| `isAgntNode(n)`, `isAgntProperty(name)`, `isAgntSheet(sheet)` | The exclusion tests themselves |
| `agntRoot()` | The counterpart for agnt UI modules: agnt's **own** mount root. Auditors never use it |

axe, which walks the document itself, is handed an explicit context that excludes the same nodes.

## Guarantees

- `TestAuditorsReadThePageThroughPageDom` (Go, always on) fails if an auditor reaches the page with `document.querySelector*`, `document.body` / `documentElement` / `styleSheets` / `images` / `links` / `forms` / `scripts`, a direct hit test, or a bare `getComputedStyle`.
- `jstest/page-dom.test.js` runs every audit (design, CSS, DOM, quality, accessibility, layout, responsive) on a page with and without agnt's injection, and checks that the result is identical and that a real page issue beside it is still reported.
