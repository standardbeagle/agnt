// What kind of element is selected, and which controls suit it.
window.__devtool_part('palette/element-kind', ['palette/palette-controls'], function(paletteControls) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Element classification
  //
  // classifyElement returns one of: 'text' | 'image' | 'button' | 'block'.
  // Order matters — image and button are checked before the text/heading
  // tag set so that <button>Hello</button> classifies as 'button' (not
  // 'text'), and <img alt="..."> classifies as 'image'.
  // ---------------------------------------------------------------------------
  function looksLikeButton(el) {
    var cs;
    try { cs = el.ownerDocument.defaultView.getComputedStyle(el); } catch (e) { return false; }
    if (!cs || cs.display === 'inline' || cs.display === 'none') return false;
    var filled = paletteControls.colorToHex(cs.backgroundColor) !== '';
    var bordered = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
    var padded = parseFloat(cs.paddingTop) > 0 || parseFloat(cs.paddingLeft) > 0;
    return filled || bordered || padded;
  }

  function classifyElement(el) {
    if (!el || !el.tagName) return 'block';
    var tag = el.tagName.toLowerCase();

    // image: <img>, <picture>, <svg>
    if (tag === 'img' || tag === 'picture' || tag === 'svg') {
      return 'image';
    }

    // button/input: form controls
    if (tag === 'button' || tag === 'input' || tag === 'select' ||
        tag === 'textarea' || (el.getAttribute && el.getAttribute('role') === 'button')) {
      return 'button';
    }

    // A link drawn as a button (a CTA): it has a box of its own and a fill,
    // a border or padding. It gets the button bank (padding, radius, colours),
    // not the text one.
    if (tag === 'a' && looksLikeButton(el)) {
      return 'button';
    }

    // text/heading: leaf-ish elements with text content
    var textTags = {
      h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
      p: 1, span: 1, a: 1, label: 1, li: 1,
      strong: 1, em: 1, small: 1, blockquote: 1,
      figcaption: 1, caption: 1, dt: 1, dd: 1
    };
    if (textTags[tag]) {
      return 'text';
    }

    // block: <div>, <section>, etc.
    return 'block';
  }

  // controlsForType returns the bank of control descriptors for a given
  // element type. Each control descriptor is rendered by buildControl().
  // The 'any' suffix bank (opacity / display / quick-delete) is appended
  // to every type — task spec calls these out as universal.
  //
  // Returning a fresh array per call lets tests assert on the exact shape
  // without mutating shared state.
  function controlsForType(type) {
    var base;
    switch (type) {
      case 'text':
        base = [
          { id: 'font-size', label: 'size', kind: 'scrubber', prop: 'fontSize', unit: 'px', min: 8, max: 96, step: 1 },
          { id: 'font-weight-bold', label: 'B', kind: 'toggle', prop: 'fontWeight', onValue: 'bold', offValue: 'normal' },
          { id: 'font-style-italic', label: 'I', kind: 'toggle', prop: 'fontStyle', onValue: 'italic', offValue: 'normal' },
          { id: 'color', label: 'text', kind: 'swatch', prop: 'color' },
          { id: 'line-height', label: 'line', kind: 'scrubber', prop: 'lineHeight', unit: '', min: 0.8, max: 3, step: 0.1 },
          { id: 'text-align', label: 'align', kind: 'select', prop: 'textAlign', options: ['start', 'left', 'center', 'right', 'justify'] }
        ];
        break;
      case 'image':
        base = [
          { id: 'object-fit', label: 'fit', kind: 'select', prop: 'objectFit', options: ['fill', 'contain', 'cover', 'none', 'scale-down'] }
        ];
        break;
      case 'button':
        base = [
          { id: 'padding', label: 'pad', kind: 'scrubber', prop: 'padding', unit: 'px', min: 0, max: 64, step: 1 },
          { id: 'border-radius', label: 'radius', kind: 'scrubber', prop: 'borderRadius', unit: 'px', min: 0, max: 32, step: 1 },
          { id: 'background-color', label: 'fill', kind: 'swatch', prop: 'backgroundColor' },
          { id: 'color', label: 'text', kind: 'swatch', prop: 'color' }
        ];
        break;
      case 'block':
      default:
        base = [
          { id: 'border-radius', label: 'radius', kind: 'scrubber', prop: 'borderRadius', unit: 'px', min: 0, max: 32, step: 1 },
          { id: 'padding', label: 'pad', kind: 'scrubber', prop: 'padding', unit: 'px', min: 0, max: 64, step: 1 },
          { id: 'background-color', label: 'fill', kind: 'swatch', prop: 'backgroundColor' }
        ];
        break;
    }

    // Universal controls — appended to every type
    base.push({ id: 'opacity', label: 'opacity', kind: 'scrubber', prop: 'opacity', unit: '', min: 0, max: 1, step: 0.05 });
    base.push({ id: 'display', label: 'display', kind: 'select', prop: 'display', options: ['block', 'inline', 'inline-block', 'flex', 'grid', 'none'] });
    base.push({ id: 'delete', label: 'x', kind: 'action', action: 'delete' });

    return base;
  }

  return {
    classifyElement: classifyElement,
    controlsForType: controlsForType
  };
});
