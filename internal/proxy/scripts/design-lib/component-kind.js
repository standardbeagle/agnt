// What kind of component an element is, and what its parts are called.
window.__devtool_part('design-lib/component-kind', ['design-lib/css-values'], function(cssValues) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

  var SEMANTIC = { nav: 'nav', header: 'header', footer: 'footer', aside: 'sidebar', table: 'table', dialog: 'dialog', form: 'form' };

  function boxed(cs) {
    var b = cssValues.borderOf(cs);
    return !!(cssValues.colorHex(cs.backgroundColor) || cssValues.gradientOf(cs) || (b && b.color) || (cs.boxShadow && cs.boxShadow !== 'none'));
  }

  // kindOf classifies a candidate, or returns '' for an element that is not a
  // component (layout wrappers, plain text).
  function kindOf(el, cs, rect, vw, vh, opts) {
    var tag = el.localName;
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (tag === 'button' || role === 'button' || (tag === 'input' && /^(submit|button|reset)$/i.test(el.type || ''))) return 'button';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return 'input';
    if (tag === 'a' && el.hasAttribute('href')) {
      // An active navigation item often has a fill only on its own page.
      // Explicit button classes and roles still identify CTA links.
      var buttonClass = /(?:^|\s)(?:btn|button)(?:[-_\s]|$)/i.test(el.className);
      if (buttonClass) return 'button';
      if (el.closest('nav,[role=navigation]') || el.hasAttribute('aria-current') ||
          /(?:^|\s)nav[-_]/i.test(el.className)) return 'link';
      var padded = (cssValues.pxNum(cs.paddingLeft) || 0) + (cssValues.pxNum(cs.paddingTop) || 0) > 4;
      return padded && boxed(cs) && (cs.backgroundImage.includes('gradient(') || parseFloat(cs.borderTopWidth) > 0 || /(?:^|[-_])cta\b/i.test(el.className)) ? 'button' : 'link';
    }
    if (SEMANTIC[tag]) return SEMANTIC[tag];
    if (role === 'navigation') return 'nav';
    if (role === 'dialog') return 'dialog';
    if (tag === 'body' || tag === 'html' || tag === 'main') return '';
    // Table parts are the table's, not components of their own.
    if (/^(?:td|th|tr|thead|tbody|tfoot|caption|col|colgroup)$/.test(tag)) return '';
    if (!boxed(cs) && !(cssValues.pxNum(cssValues.radiusOf(cs)) > 0 && cssValues.colorHex(cs.backgroundColor))) return '';
    // Without layout (jsdom) a box is taken as small: the size rules below
    // are proven in real Chrome.
    var w = opts.ignoreLayout ? 100 : rect.width, h = opts.ignoreLayout ? 24 : rect.height;
    if (!opts.ignoreLayout && w * h > 0.6 * vw * vh) return ''; // a page-sized wrapper
    if (w < 8 || h < 8) return '';
    var text = (el.textContent || '').trim();
    if (h <= 32 && text.length > 0 && text.length <= 24 && el.children.length <= 1 && (cs.display.indexOf('inline') === 0 || w < 160)) return 'badge';
    if (tag === 'li' || role === 'listitem') return 'list-item';
    return 'card';
  }

  // CONTAINERS hold content that differs from one use to the next (a card's
  // text, a table's rows), so their contents are not their identity. A
  // container's family is its component name (data-component, or a class that
  // reads as one: "card", "alert", "panel"); an unnamed one is grouped by the
  // shape of its box (background, border sides, shadow, rounded or not), so
  // an alert with a left border and a shadowed card stay apart. Controls keep
  // their inner shape (a button with an icon is not a plain button), and
  // their tag does not matter: <a class="btn"> and <button class="btn"> that
  // look alike are one button.
  var CONTAINERS = { card: 1, 'list-item': 1, table: 1, form: 1, dialog: 1, sidebar: 1, header: 1, footer: 1, nav: 1 };

  function boxShape(cs) {
    var sides = '';
    for (var i = 0; i < 4; i++) sides += cssValues.drawn(cs, i) ? '1' : '0';
    return (cssValues.colorHex(cs.backgroundColor) || cssValues.gradientOf(cs) ? 'bg' : '') + '|' + sides + '|' + (cs.boxShadow && cs.boxShadow !== 'none' ? 'sh' : '') +
      '|' + (cssValues.pxNum(cssValues.corners(cs)[0]) > 0 ? 'r' : '');
  }

  // structure is a component's shape without its text.
  function structure(el, kind, cs) {
    if (CONTAINERS[kind]) {
      var name = nameOf(el, kind);
      if (name !== kind) return 'named:' + name;
      return (el.getAttribute('role') || '') + '|' + boxShape(cs);
    }
    var head = kind === 'button' || kind === 'link' ? kind : el.localName;
    var parts = [head + (el.getAttribute('role') && el.getAttribute('role') !== 'button' ? '[' + el.getAttribute('role') + ']' : '')];
    var kids = el.children;
    for (var i = 0; i < kids.length && i < 8; i++) {
      var k = kids[i];
      var sub = [];
      for (var j = 0; j < k.children.length && j < 6; j++) sub.push(k.children[j].localName);
      parts.push(k.localName + (sub.length ? '(' + sub.join(',') + ')' : ''));
    }
    if (kids.length > 8) parts.push('+' + Math.min(kids.length - 8, 99));
    if (el.localName === 'input') parts.push('type=' + (el.type || 'text'));
    return parts.join('>');
  }

  function styleOf(cs) {
    return {
      bg: cssValues.colorHex(cs.backgroundColor),
      bg_image: cssValues.gradientOf(cs),
      color: cssValues.colorHex(cs.color),
      border: cssValues.bordersAll(cs),
      radius: cssValues.radiusOf(cs),
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(function(v) { var n = cssValues.pxNum(v); return n === null ? '0px' : cssValues.pxToken(n); }).join(' '),
      font: cssValues.family(cs.fontFamily) + ' ' + (cssValues.pxNum(cs.fontSize) !== null ? cssValues.pxToken(cssValues.pxNum(cs.fontSize)) : '') + ' ' + cssValues.weight(cs.fontWeight),
      shadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 120) : ''
    };
  }

  function styleFor(sel) {
    if (!sel) return null;
    var pd = pageDom();
    var el = pd.query(sel);
    if (!el) return null;
    try { return styleOf(pd.computed(el)); } catch (e) { return null; }
  }

  // nameOf picks a readable name from the element's own classes: the longest
  // class that reads like a component name (not a utility or a hash).
  // UTILITY matches utility-class names (Tailwind, Bootstrap helpers): they
  // describe a style, not a component.
  var UTILITY = /^(?:-?(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min|max|flex|grid|gap|space|divide|text|font|leading|tracking|bg|from|via|to|border|rounded|shadow|ring|outline|items|justify|content|self|place|col|row|order|z|top|left|right|bottom|inset|overflow|whitespace|break|truncate|transition|duration|ease|delay|animate|opacity|cursor|select|pointer|sr|not|d|align|float|clear|object|aspect|fill|stroke|underline|uppercase|lowercase|capitalize|italic|antialiased|visible|invisible|static|fixed|absolute|relative|sticky|hidden|block|inline|table|contents|list|decoration|indent|backdrop|blur|filter|transform|scale|rotate|translate|skew|origin|appearance|resize|snap|scroll|touch|will|container|columns|basis|grow|shrink|position|display|mw|mh|vw|vh|fs|fw|lh|ms|me|ps|pe|rounded|lg|md|sm|xl)(?:-|$))/;

  // componentName is the component a class names: the BEM block of
  // "card card--featured" is card, of "card__title" card__title.
  function componentName(c) {
    return c.replace(/--[a-z0-9-]+$/i, '');
  }

  // nameOf picks a readable name: data-component, else a data-testid with
  // its per-item number removed (product-card-17 is product-card), else a
  // class that reads like a component name (not a utility, not a hash).
  // A walk does not use the test id: on a signed-in page it can name a person.
  function nameOf(el, kind, walk) {
    var given = (el.getAttribute('data-component') || (walk ? '' : el.getAttribute('data-testid')) || '').trim().toLowerCase();
    given = given.replace(/[-_](?:\d+|[0-9a-f]{6,})$/, '');
    if (given && /^[a-z][\w-]{1,39}$/.test(given)) return given;
    // The most specific (longest) such class names it: "btn btn-primary" is
    // btn-primary; a BEM modifier names its block ("card card--featured" is
    // card).
    var best = '';
    var list = (el.getAttribute('class') || '').split(/\s+/);
    for (var i = 0; i < list.length; i++) {
      var c = list[i].toLowerCase();
      if (c.indexOf(':') >= 0 || !/^[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)*$/.test(c)) continue; // variants, hashes, arbitrary values
      if (c.length < 3 || c.length > 40 || /\d{3,}/.test(c) || UTILITY.test(c)) continue;
      c = componentName(c);
      if (c.length > best.length) best = c;
    }
    return best || kind;
  }

  return {
    kindOf: kindOf,
    structure: structure,
    styleOf: styleOf,
    styleFor: styleFor,
    UTILITY: UTILITY,
    nameOf: nameOf
  };
});
