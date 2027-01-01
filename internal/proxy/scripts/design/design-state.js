// The open design session: the selected element, its alternatives and the mode.
window.__devtool_part('design/design-state', [], function() {
  'use strict';

  // State
  var state = {
    isActive: false,
    selectedElement: null, // DOM element
    selector: null,        // CSS selector
    xpath: null,           // XPath for robustness
    originalHTML: '',
    currentIndex: 0,
    alternatives: [],      // Array of HTML strings
    contextHTML: '',       // Parent context for LLM
    metadata: null,        // Element metadata
    chatHistory: [],       // Chat messages about this element
    slot: null,            // Parent container geometry the alternative must fit
    exemplars: null,       // Same-signature components elsewhere on the page
    pageColors: null,      // Every distinct colour the page renders (clash check)
    swap: null,            // In-place swap: {target, clone, observer}
    overlay: null,         // Selection overlay
    controls: null         // Navigation controls UI
  };
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function clip(s, n) { s = norm(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function div(cls) { var d = document.createElement('div'); if (cls) d.className = cls; return d; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // ── Design panel ────────────────────────────────────────────────────────────
  // A compact floating panel docked against free space beside the selection.
  //   Header (kit mode shell): grip · Design · [In place | Compare | Side |
  //     Overlay] · Ship this · ×. Escape, focus and Mod+Enter follow the shell
  //     contract; the grip drags the whole panel and pins it.
  //   Option row: ‹ 2 / 5 › · option name · kind chip, the element's name,
  //     and the fit / meaning flags.
  //   Checks: the scheme refusal, the fit guard and the meaning guard, each a
  //     whole-sentence card with the action that fixes it.
  //   Side / Overlay preview, the ship receipt (kit stepper), the composer
  //     (Describe changes…, Send), one whole-sentence status row, and a
  //     footer with the pager and what the options are held to.

  var MODES = [
    { id: 'inplace', label: 'In place', aria: 'In place', key: 'In place: the option replaces the element in the page' },
    { id: 'compare', label: 'Compare', aria: 'Compare with original', key: 'Compare: drag the divider across the element' },
    { id: 'side', label: 'Side', aria: 'Side-by-side', key: 'Side by side at the element’s real width' },
    { id: 'overlay', label: 'Overlay', aria: 'Overlay', key: 'Overlay on the element' }
  ];

  return {
    state: state,
    norm: norm,
    clip: clip,
    div: div,
    plural: plural,
    MODES: MODES
  };
});
