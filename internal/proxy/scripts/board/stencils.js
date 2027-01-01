// The stencils a board can insert, and the containers and grids to put them in.
window.__devtool_part('board/stencils', ['board/model'], function(model) {
  'use strict';

    //
  // Each stencil builds DOM from the node (text via textContent, never markup
  // from the document). `items` is a newline-separated text the user edits:
  // tab names, list rows, table cells (cells split on "|").

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function crossSVG() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 's-x');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('viewBox', '0 0 100 100');
    [[0, 0, 100, 100], [100, 0, 0, 100]].forEach(function(p) {
      var l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', p[0]); l.setAttribute('y1', p[1]); l.setAttribute('x2', p[2]); l.setAttribute('y2', p[3]);
      l.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(l);
    });
    return svg;
  }

  function lines(n, fallback) {
    var t = typeof n.items === 'string' && n.items ? n.items : fallback;
    return t.split('\n').map(function(s) { return s.trim(); }).filter(Boolean).slice(0, 200);
  }

  function placeholderBox(el, caption) {
    el.appendChild(crossSVG());
    if (caption) el.appendChild(h('span', 's-caption', caption));
    return el;
  }

  // Stencil catalogue (Balsamiq's core set). cat groups the palette; text
  // and items are the defaults a new node starts with.
  var STENCILS = {
    // Navigation
    navbar: { label: 'Navbar', cat: 'Navigation', text: 'Brand', items: 'Home\nProducts\nPricing\nAbout', render: function(n) {
      var el = h('nav', 's-navbar');
      el.appendChild(h('span', 's-logo', n.text));
      var links = h('div', 's-navbar-links s-grow');
      lines(n, '').forEach(function(t) { links.appendChild(h('span', 's-link', t)); });
      el.appendChild(links);
      el.appendChild(h('span', 's-button primary', 'Sign in'));
      return el;
    } },
    tabs: { label: 'Tabs', cat: 'Navigation', items: 'Overview\nActivity\nSettings', render: function(n) {
      var el = h('div', 's-tabs');
      lines(n, 'Tab').forEach(function(t, i) { el.appendChild(h('span', 's-tab' + (i === 0 ? ' on' : ''), t)); });
      return el;
    } },
    breadcrumb: { label: 'Breadcrumb', cat: 'Navigation', items: 'Home\nProjects\nCurrent', render: function(n) {
      var el = h('div', 's-breadcrumb');
      lines(n, 'Home').forEach(function(t, i, a) {
        el.appendChild(h('span', i < a.length - 1 ? 's-link' : '', t));
        if (i < a.length - 1) el.appendChild(h('span', '', '›'));
      });
      return el;
    } },
    pagination: { label: 'Pagination', cat: 'Navigation', items: '‹\n1\n2\n3\n…\n9\n›', render: function(n) {
      var el = h('div', 's-pagination');
      lines(n, '1').forEach(function(t, i) { el.appendChild(h('span', 's-page' + (i === 1 ? ' on' : ''), t)); });
      return el;
    } },
    sidebar: { label: 'Sidebar', cat: 'Navigation', items: 'Dashboard\nProjects\nTeam\nReports\nSettings', render: function(n) {
      var el = h('aside', 's-sidebar');
      var ul = h('ul', 's-list');
      lines(n, 'Item').forEach(function(t) { ul.appendChild(h('li', '', t)); });
      el.appendChild(ul);
      return el;
    } },
    footer: { label: 'Footer', cat: 'Navigation', text: '© 2026 Company', items: 'Privacy\nTerms\nContact', render: function(n) {
      var el = h('footer', 's-footer');
      el.appendChild(h('span', 's-grow', n.text));
      lines(n, '').forEach(function(t) { el.appendChild(h('span', 's-link', t)); });
      return el;
    } },
    link: { label: 'Link', cat: 'Navigation', text: 'Learn more', render: function(n) { return h('a', 's-link', n.text); } },

    // Text
    heading: { label: 'Heading', cat: 'Text', text: 'Page title', render: function(n) { return h('h2', 's-heading', n.text); } },
    paragraph: { label: 'Paragraph', cat: 'Text', text: 'A short paragraph of supporting copy that explains the section.', render: function(n) {
      return h('p', 's-paragraph', n.text);
    } },
    scribble: { label: 'Text lines', cat: 'Text', items: '3', render: function(n) {
      var el = h('div', 's-scribble-wrap');
      var count = Math.max(1, Math.min(20, parseInt(n.items, 10) || 3));
      for (var i = 0; i < count; i++) {
        var line = h('span', 's-scribble');
        if (i === count - 1) line.style.width = '60%';
        el.appendChild(line);
      }
      return el;
    } },
    badge: { label: 'Badge', cat: 'Text', text: 'New', render: function(n) { return h('span', 's-badge', n.text); } },
    alert: { label: 'Alert', cat: 'Text', text: 'Heads up: something needs your attention.', render: function(n) { return h('div', 's-alert', n.text); } },

    // Forms
    button: { label: 'Button', cat: 'Forms', text: 'Button', render: function(n) {
      return h('span', 's-button' + (n.variant === 'primary' ? ' primary' : ''), n.text);
    } },
    input: { label: 'Text input', cat: 'Forms', text: 'Email', items: 'you@example.com', render: function(n) {
      var el = h('label', 's-field');
      if (n.text) el.appendChild(h('span', 's-label', n.text));
      el.appendChild(h('span', 's-input', lines(n, ' ')[0] || ''));
      return el;
    } },
    textarea: { label: 'Text area', cat: 'Forms', text: 'Message', items: 'Write something…', render: function(n) {
      var el = h('label', 's-field');
      if (n.text) el.appendChild(h('span', 's-label', n.text));
      el.appendChild(h('span', 's-textarea', lines(n, ' ')[0] || ''));
      return el;
    } },
    select: { label: 'Dropdown', cat: 'Forms', text: 'Country', items: 'Choose…', render: function(n) {
      var el = h('label', 's-field');
      if (n.text) el.appendChild(h('span', 's-label', n.text));
      var box = h('span', 's-select', lines(n, 'Choose…')[0]);
      box.appendChild(h('span', '', '▾'));
      el.appendChild(box);
      return el;
    } },
    search: { label: 'Search', cat: 'Forms', text: 'Search…', render: function(n) {
      var el = h('span', 's-search', n.text);
      el.appendChild(h('span', '', '⌕'));
      return el;
    } },
    checkbox: { label: 'Checkbox', cat: 'Forms', text: 'Remember me', render: function(n) {
      var el = h('label', 's-row');
      el.appendChild(h('span', 's-box' + (n.variant === 'on' ? ' on' : '')));
      el.appendChild(h('span', '', n.text));
      return el;
    } },
    radio: { label: 'Radio group', cat: 'Forms', items: 'Monthly\nYearly', render: function(n) {
      var el = h('div', 's-field');
      lines(n, 'Option').forEach(function(t, i) {
        var row = h('label', 's-row');
        row.appendChild(h('span', 's-box round' + (i === 0 ? ' on' : '')));
        row.appendChild(h('span', '', t));
        el.appendChild(row);
      });
      return el;
    } },
    toggle: { label: 'Toggle', cat: 'Forms', text: 'Notifications', render: function(n) {
      var el = h('label', 's-row');
      el.appendChild(h('span', 's-toggle'));
      el.appendChild(h('span', '', n.text));
      return el;
    } },
    slider: { label: 'Slider', cat: 'Forms', render: function() {
      var el = h('div', 's-slider');
      el.appendChild(h('i'));
      return el;
    } },
    progress: { label: 'Progress', cat: 'Forms', render: function() {
      var el = h('div', 's-progress');
      el.appendChild(h('i'));
      return el;
    } },

    // Media
    image: { label: 'Image', cat: 'Media', text: 'Image', render: function(n) { return placeholderBox(h('div', 's-image'), n.text); } },
    video: { label: 'Video', cat: 'Media', text: '▶ Video', render: function(n) { return placeholderBox(h('div', 's-video'), n.text); } },
    map: { label: 'Map', cat: 'Media', text: 'Map', render: function(n) { return placeholderBox(h('div', 's-map'), n.text); } },
    chart: { label: 'Chart', cat: 'Media', text: 'Chart', render: function(n) { return placeholderBox(h('div', 's-chart'), n.text); } },
    avatar: { label: 'Avatar', cat: 'Media', render: function() { return h('span', 's-avatar'); } },
    icon: { label: 'Icon', cat: 'Media', text: '★', render: function(n) { return h('span', 's-icon', n.text); } },

    // Content
    card: { label: 'Card', cat: 'Content', text: 'Card title', items: 'Supporting text for the card.', render: function(n) {
      var el = h('div', 's-card');
      el.appendChild(h('div', 's-modal-title', n.text));
      el.appendChild(h('p', 's-paragraph', lines(n, '')[0] || ''));
      return el;
    } },
    list: { label: 'List', cat: 'Content', items: 'First item\nSecond item\nThird item', render: function(n) {
      var ul = h('ul', 's-list');
      lines(n, 'Item').forEach(function(t) { ul.appendChild(h('li', '', t)); });
      return ul;
    } },
    table: { label: 'Table', cat: 'Content', items: 'Name | Status | Updated\nAlpha | Active | Today\nBeta | Paused | Yesterday', render: function(n) {
      var table = h('table', 's-table');
      lines(n, 'A | B').forEach(function(row, i) {
        var tr = h('tr');
        row.split('|').slice(0, 24).forEach(function(cell) { tr.appendChild(h(i === 0 ? 'th' : 'td', '', cell.trim())); });
        table.appendChild(tr);
      });
      return table;
    } },
    modal: { label: 'Dialog', cat: 'Content', text: 'Confirm', items: 'Are you sure you want to continue?', render: function(n) {
      var el = h('div', 's-modal');
      el.appendChild(h('div', 's-modal-title', n.text));
      el.appendChild(h('p', 's-paragraph', lines(n, '')[0] || ''));
      var row = h('div', 's-row');
      row.style.justifyContent = 'flex-end';
      row.style.marginTop = '12px';
      row.appendChild(h('span', 's-button', 'Cancel'));
      row.appendChild(h('span', 's-button primary', 'OK'));
      el.appendChild(row);
      return el;
    } }
  };

  // ==========================================================================
  // CONTAINERS AND GRID PRESETS
  // ==========================================================================
  //
  // Presets are literal CSS: what the inspector shows is what is exported.

  var CONTAINERS = {
    stack: { label: 'Stack', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    row: { label: 'Row', style: { display: 'flex', flexDirection: 'row', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
    box: { label: 'Box', boxed: true, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
    grid: { label: 'Grid', style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' } }
  };

  var GRID_PRESETS = [
    { id: '12col', label: '12 columns', style: { gridTemplateColumns: 'repeat(12, 1fr)' } },
    { id: '3col', label: '3 equal', style: { gridTemplateColumns: 'repeat(3, 1fr)' } },
    { id: '2col', label: '2 equal', style: { gridTemplateColumns: 'repeat(2, 1fr)' } },
    { id: 'autofit', label: 'Auto-fit cards', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' } },
    { id: 'sidebar', label: 'Sidebar + main', style: { gridTemplateColumns: '240px 1fr' } },
    { id: 'thirds', label: '1 : 2 : 1', style: { gridTemplateColumns: '1fr 2fr 1fr' } },
    { id: 'holy', label: 'Holy grail', style: {
      gridTemplateColumns: '200px 1fr 200px', gridTemplateRows: 'auto 1fr auto',
      gridTemplateAreas: '"header header header" "nav main aside" "footer footer footer"'
    } }
  ];

  function container(id, props) {
    var c = CONTAINERS[id];
    var n = model.node('frame', { name: c.label, style: Object.assign({}, c.style) });
    if (c.boxed) n.boxed = true;
    if (props) Object.keys(props).forEach(function(k) { n[k] = props[k]; });
    return n;
  }

  function stencil(id, props) {
    var s = STENCILS[id];
    var n = model.node('stencil', { stencil: id });
    if (s.text != null) n.text = s.text;
    if (s.items != null) n.items = s.items;
    if (props) Object.keys(props).forEach(function(k) { n[k] = props[k]; });
    return n;
  }

  // ==========================================================================
  // TEMPLATES
  // ==========================================================================

  function span(n, cols, at) {
    n.style = Object.assign(n.style || {}, { gridColumn: cols });
    if (at) n.at = at;
    return n;
  }

  return {
    h: h,
    placeholderBox: placeholderBox,
    STENCILS: STENCILS,
    CONTAINERS: CONTAINERS,
    GRID_PRESETS: GRID_PRESETS,
    container: container,
    stencil: stencil,
    span: span
  };
});
