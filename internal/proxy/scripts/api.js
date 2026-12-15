// DevTool API assembly
// Combines all modules into the window.__devtool global API

(function() {
  'use strict';

  var core = window.__devtool_core;
  var utils = window.__devtool_utils;
  var overlay = window.__devtool_overlay;
  var inspection = window.__devtool_inspection;
  var tree = window.__devtool_tree;
  var visual = window.__devtool_visual;
  var layout = window.__devtool_layout;
  var pageStructure = window.__devtool_page_structure;
  var interactive = window.__devtool_interactive;
  var capture = window.__devtool_capture;
  var accessibility = window.__devtool_accessibility;
  var audit = window.__devtool_audit;
  var auditReport = window.__devtool_audit_report;
  var interactions = window.__devtool_interactions;
  var mutations = window.__devtool_mutations;
  var voice = window.__devtool_voice;
  var indicator = window.__devtool_indicator;
  var sketch = window.__devtool_sketch;
  var design = window.__devtool_design;
  var walkthrough = window.__devtool_walkthrough;
  // window.__devtool_diagnostics is diagnostics.js (CSS visual debugging) and
  // nothing else; it is absent from bundles that do not ship that module (the
  // chrome shell). Test for a real method rather than mere truthiness, so a
  // frame without the module reports "not loaded" instead of handing back an
  // object whose methods are undefined.
  var diagnostics = window.__devtool_diagnostics;
  if (!diagnostics || typeof diagnostics.outlineAll !== 'function') { diagnostics = null; }
  // Transport (WebSocket) diagnostics from core.js — a separate API.
  var transportDiag = window.__devtool_transport_diag;
  var session = window.__devtool_session;
  var store = window.__devtool_store;
  var content = window.__devtool_content;
  var wireframe = window.__devtool_wireframe;
  var responsive = window.__devtool_responsive;
  var styleEditor = window.__devtool_style_editor;

  // Error-shape convention for the __devtool API:
  //   * synchronous helpers return {error: "..."} objects;
  //   * asynchronous helpers (anything returning a Promise) reject the
  //     Promise — including the not-loaded fallbacks below, so callers can
  //     rely on one shape per call style.
  //
  // Not-loaded fallback for the indicator block (same convention as the
  // walkthrough not-loaded errors): in a bundle/frame without the indicator
  // module, every method returns a sync {error} object instead of the whole
  // API dying with a TypeError at bundle eval.
  function indicatorNotLoaded() {
    return { error: 'indicator not loaded in this frame' };
  }

  // Earlier modules register onto window.__devtool before this one runs:
  // frames.js (role / frameId / FRAME_PARAM) and the audit modules, which hang
  // auditAnimations / auditDesign / auditAPIEfficiency / highlight and the
  // findingSelectors registry off window.__devtool.audit. This module replaces
  // the object, so whatever was there is captured here and carried forward
  // below — otherwise the documented __devtool.audit.* entry points vanish the
  // moment the bundle finishes loading.
  var priorDevtool = window.__devtool;

  // Main DevTool API
  window.__devtool = {
    // ========================================================================
    // REACT RENDER TRACKER (react-renders.js, content frame; free)
    // ========================================================================
    react: {
      renders: function() {
        return window.__devtool_react ? window.__devtool_react.renders() : {
          react: 'absent',
          reason: 'the React render tracker runs in the page\'s content frame — run this with target "inner"'
        };
      },
      reset: function() {
        if (window.__devtool_react) window.__devtool_react.reset();
      }
    },

    // ========================================================================
    // LOGGING API
    // ========================================================================

    // Returns {sent: boolean} — false means the message was dropped (socket
    // not connected), so callers can detect silent loss.
    log: function(message, level, data) {
      level = level || 'info';
      var sent = core.send('custom_log', {
        level: level,
        message: String(message),
        data: data || {},
        timestamp: Date.now()
      });
      return { sent: sent === true };
    },

    debug: function(message, data) {
      return this.log(message, 'debug', data);
    },

    info: function(message, data) {
      return this.log(message, 'info', data);
    },

    warn: function(message, data) {
      return this.log(message, 'warn', data);
    },

    error: function(message, data) {
      return this.log(message, 'error', data);
    },

    // ========================================================================
    // ELEMENT INSPECTION
    // ========================================================================

    getElementInfo: inspection.getElementInfo,
    getPosition: inspection.getPosition,
    getComputed: inspection.getComputed,
    getBox: inspection.getBox,
    getLayout: inspection.getLayout,
    getContainer: inspection.getContainer,
    getStacking: inspection.getStacking,
    getTransform: inspection.getTransform,
    getOverflow: inspection.getOverflow,

    // Dead-click diagnosis (diagnose MCP tool, action=click)
    diagnoseClick: diagnostics && diagnostics.diagnoseClick ? diagnostics.diagnoseClick : function() {
      return { error: 'diagnoseClick helper not loaded (old bundle)' };
    },

    // Layout composite diagnosis (diagnose MCP tool, action=layout)
    diagnoseLayoutComposite: diagnostics && diagnostics.diagnoseLayoutComposite ? diagnostics.diagnoseLayoutComposite : function() {
      return { error: 'diagnoseLayoutComposite helper not loaded (old bundle)' };
    },

    // ========================================================================
    // TREE WALKING
    // ========================================================================

    walkChildren: tree.walkChildren,
    walkParents: tree.walkParents,
    findAncestor: tree.findAncestor,

    // ========================================================================
    // VISUAL STATE
    // ========================================================================

    isVisible: visual.isVisible,
    isInViewport: visual.isInViewport,
    checkOverlap: visual.checkOverlap,

    // ========================================================================
    // LAYOUT DIAGNOSTICS
    // ========================================================================

    findOverflows: layout.findOverflows,
    findStackingContexts: layout.findStackingContexts,
    findOffscreen: layout.findOffscreen,
    diagnoseLayoutIssues: layout.diagnose,
    findOverlaps: layout.findOverlaps,

    // Page structure: the container box hierarchy (page-structure.js).
    // pageStructure() -> outline object (selectors only, never DOM nodes) with
    // .text, the compact form the panel's Send to AI attaches;
    // pageStructure({format:'text'}) -> just that text.
    pageStructure: function(opts) {
      if (!pageStructure) return { error: 'page-structure not loaded in this frame' };
      var r = pageStructure.analyze(opts);
      if (r.error) return r;
      var text = pageStructure.format(r, opts && opts.selected);
      if (opts && opts.format === 'text') return text;
      r.text = text;
      return r;
    },
    // elementContext(selector) -> one element's ancestor chain (containing
    // block and stacking context marked) and children, plus .text.
    elementContext: function(selector) {
      if (!pageStructure) return { error: 'page-structure not loaded in this frame' };
      var ctx = pageStructure.elementContext(selector);
      if (!ctx.error) {
        ctx.breadcrumb = pageStructure.breadcrumb(ctx);
        ctx.text = pageStructure.formatElementContext(ctx, '');
      }
      return ctx;
    },

    // ========================================================================
    // VISUAL OVERLAYS
    // ========================================================================

    highlight: overlay.highlight,
    removeHighlight: overlay.removeHighlight,
    clearAllOverlays: overlay.clearAllOverlays,

    // ========================================================================
    // INTERACTIVE
    // ========================================================================

    selectElement: interactive.selectElement,
    waitForElement: interactive.waitForElement,
    waitForRemoved: interactive.waitForRemoved,
    waitForVisible: interactive.waitForVisible,
    fill: interactive.fill,
    clickElement: interactive.clickElement,
    scrollIntoView: interactive.scrollIntoView,
    ask: interactive.ask,
    measureBetween: interactive.measureBetween,

    // ========================================================================
    // STATE CAPTURE
    // ========================================================================

    captureDOM: capture.captureDOM,
    captureStyles: capture.captureStyles,
    captureState: capture.captureState,
    captureNetwork: capture.captureNetwork,

    // ========================================================================
    // ACCESSIBILITY
    // ========================================================================

    getA11yInfo: accessibility.getA11yInfo,
    getContrast: accessibility.getContrast,
    getTabOrder: accessibility.getTabOrder,
    getScreenReaderText: accessibility.getScreenReaderText,
    auditAccessibility: accessibility.auditAccessibility,

    // ========================================================================
    // QUALITY AUDITS
    // All audit functions support options: {detailLevel: 'summary'|'compact'|'full', maxIssues: 20}
    // ========================================================================

    auditDOMComplexity: audit.auditDOMComplexity,
    auditCSS: audit.auditCSS,
    auditSecurity: audit.auditSecurity,
    auditPageQuality: audit.auditPageQuality,
    auditPerformance: audit.auditPerformance,
    auditAll: audit.auditAll,
    auditReport: auditReport,

    // ========================================================================
    // INTERACTION TRACKING (NEW)
    // ========================================================================

    interactions: interactions,

    // ========================================================================
    // MUTATION TRACKING (NEW)
    // ========================================================================

    mutations: mutations,

    // ========================================================================
    // FLOATING INDICATOR
    // ========================================================================

    indicator: indicator ? {
      show: indicator.show,
      hide: indicator.hide,
      toggle: indicator.toggle,
      togglePanel: indicator.togglePanel,
      setPanelLayout: indicator.setPanelLayout,
      panelLayout: indicator.panelLayout,
      conversation: indicator.conversation,
      destroy: indicator.destroy
    } : {
      show: indicatorNotLoaded,
      hide: indicatorNotLoaded,
      toggle: indicatorNotLoaded,
      togglePanel: indicatorNotLoaded,
      setPanelLayout: indicatorNotLoaded,
      panelLayout: indicatorNotLoaded,
      conversation: indicatorNotLoaded,
      destroy: indicatorNotLoaded
    },

    // ========================================================================
    // SKETCH MODE
    // ========================================================================

    sketch: {
      open: sketch.init,
      close: sketch.close,
      toggle: sketch.toggle,
      save: sketch.saveAndSend,
      toJSON: sketch.toJSON,
      fromJSON: sketch.fromJSON,
      toDataURL: sketch.toDataURL,
      setTool: sketch.setTool,
      undo: sketch.undo,
      redo: sketch.redo,
      clear: sketch.clearAll
    },

    // ========================================================================
    // BOARDS (wireframes and hi-fi designs, saved to .agnt/designs)
    // ========================================================================

    board: window.__devtool_board || {
      open: function() { console.warn('[DevTool] board module not loaded'); return null; }
    },

    // ========================================================================
    // DESIGN ITERATION
    // ========================================================================

    design: {
      start: design.start,
      stop: design.stop,
      selectElement: design.selectElement,
      next: design.next,
      previous: design.previous,
      addAlternative: design.addAlternative,
      applyAlternative: design.applyAlternative,
      chat: design.chat,
      getState: design.getState,
      addAlternatives: design.addAlternatives,
      setMode: design.setMode,
      ship: design.ship
    },

    // ========================================================================
    // WALKTHROUGH (live demo: scrolling step list + element highlight)
    // ========================================================================

    walkthrough: {
      load: function(s) { var w = window.__devtool_walkthrough; return w ? w.load(s) : { error: 'Walkthrough not loaded' }; },
      start: function(s, o) { var w = window.__devtool_walkthrough; return w ? w.start(s, o) : { error: 'Walkthrough not loaded' }; },
      stop: function() { var w = window.__devtool_walkthrough; return w ? w.stop() : { error: 'Walkthrough not loaded' }; },
      next: function() { var w = window.__devtool_walkthrough; return w ? w.next() : { error: 'Walkthrough not loaded' }; },
      prev: function() { var w = window.__devtool_walkthrough; return w ? w.prev() : { error: 'Walkthrough not loaded' }; },
      play: function() { var w = window.__devtool_walkthrough; return w ? w.play() : { error: 'Walkthrough not loaded' }; },
      pause: function() { var w = window.__devtool_walkthrough; return w ? w.pause() : { error: 'Walkthrough not loaded' }; },
      status: function() { var w = window.__devtool_walkthrough; return w ? w.status() : { error: 'Walkthrough not loaded' }; },
      list: function() { var w = window.__devtool_walkthrough; return w ? w.list() : { error: 'Walkthrough not loaded' }; }
    },

    // ========================================================================
    // RESPONSIVE MODE (interactive live-iframe workbench)
    // ========================================================================

    responsive: {
      open: function() { return responsive.open ? responsive.open() : { error: 'Responsive mode not loaded' }; },
      close: function() { return responsive.close ? responsive.close() : { error: 'Responsive mode not loaded' }; },
      toggle: function() { return responsive.toggle ? responsive.toggle() : { error: 'Responsive mode not loaded' }; },
      setWidth: function(w) { return responsive.setWidth ? responsive.setWidth(w) : { error: 'Responsive mode not loaded' }; },
      getState: function() { return responsive.getState ? responsive.getState() : { error: 'Responsive mode not loaded' }; },
      recheck: function() { return responsive.recheck ? responsive.recheck() : { error: 'Responsive mode not loaded' }; },
      setOverlayMode: function(m) { return responsive.setOverlayMode ? responsive.setOverlayMode(m) : { error: 'Responsive mode not loaded' }; },
      toggleOverlays: function(v) { return responsive.toggleOverlays ? responsive.toggleOverlays(v) : { error: 'Responsive mode not loaded' }; }
    },

    // ========================================================================
    // VOICE TRANSCRIPTION
    // ========================================================================

    voice: {
      init: voice.init,
      start: voice.start,
      stop: voice.stop,
      toggle: voice.toggle,
      setMode: voice.setMode,
      getStatus: voice.getStatus,
      configure: voice.configure,
      isSupported: voice.isSupported
    },

    // ========================================================================
    // SNAPSHOT (VISUAL REGRESSION TESTING)
    // ========================================================================

    snapshot: window.__devtool_snapshot || {
      captureCurrentPage: function() { return Promise.reject(new Error('Snapshot helpers not loaded')); },
      createBaseline: function() { return Promise.reject(new Error('Snapshot helpers not loaded')); },
      compareToBaseline: function() { return Promise.reject(new Error('Snapshot helpers not loaded')); },
      quickBaseline: function() { return Promise.reject(new Error('Snapshot helpers not loaded')); }
    },

    // ========================================================================
    // DIAGNOSTICS (CSS VISUAL DEBUGGING)
    // ========================================================================

    diagnostics: diagnostics || {
      // Structure & Layout
      outlineAll: function() { return { error: 'Diagnostics not loaded' }; },
      showSemanticElements: function() { return { error: 'Diagnostics not loaded' }; },
      showContainers: function() { return { error: 'Diagnostics not loaded' }; },
      showGrid: function() { return { error: 'Diagnostics not loaded' }; },
      showFlexbox: function() { return { error: 'Diagnostics not loaded' }; },
      showGaps: function() { return { error: 'Diagnostics not loaded' }; },
      // Typography
      showTypographyPanel: function() { return { error: 'Diagnostics not loaded' }; },
      highlightInconsistentText: function() { return { error: 'Diagnostics not loaded' }; },
      showTextBounds: function() { return { error: 'Diagnostics not loaded' }; },
      // Stacking & Layering
      showStacking: function() { return { error: 'Diagnostics not loaded' }; },
      opacity: function() { return { error: 'Diagnostics not loaded' }; },
      showPositioned: function() { return { error: 'Diagnostics not loaded' }; },
      // Interactive
      showInteractive: function() { return { error: 'Diagnostics not loaded' }; },
      showFocusOrder: function() { return { error: 'Diagnostics not loaded' }; },
      showClickTargets: function() { return { error: 'Diagnostics not loaded' }; },
      // Responsive
      showViewportInfo: function() { return { error: 'Diagnostics not loaded' }; },
      // Color & Spacing
      showColorPalette: function() { return { error: 'Diagnostics not loaded' }; },
      showSpacingScale: function() { return { error: 'Diagnostics not loaded' }; },
      // DOM Snapshot & Diff
      captureDOMSnapshot: function() { return { error: 'Diagnostics not loaded' }; },
      compareDOMSnapshots: function() { return { error: 'Diagnostics not loaded' }; },
      showDOMDiff: function() { return { error: 'Diagnostics not loaded' }; },
      highlightDOMChanges: function() { return { error: 'Diagnostics not loaded' }; },
      // Control
      clear: function() { return { error: 'Diagnostics not loaded' }; },
      clearAll: function() { return { error: 'Diagnostics not loaded' }; },
      list: function() { return { error: 'Diagnostics not loaded' }; }
    },

    // ========================================================================
    // TRANSPORT DIAGNOSTICS (control WebSocket history / reconnect)
    // ========================================================================

    transport: transportDiag || {
      getHistory: function() { return { error: 'Transport diagnostics not loaded' }; },
      getRecent: function() { return { error: 'Transport diagnostics not loaded' }; },
      getConnectionState: function() { return { error: 'Transport diagnostics not loaded' }; },
      reconnect: function() { return { error: 'Transport diagnostics not loaded' }; }
    },

    // ========================================================================
    // SESSION MANAGEMENT
    // ========================================================================

    session: session || {
      list: function() { return Promise.reject(new Error('Session module not loaded')); },
      get: function() { return Promise.reject(new Error('Session module not loaded')); },
      send: function() { return Promise.reject(new Error('Session module not loaded')); },
      schedule: function() { return Promise.reject(new Error('Session module not loaded')); },
      tasks: function() { return Promise.reject(new Error('Session module not loaded')); },
      cancel: function() { return Promise.reject(new Error('Session module not loaded')); }
    },

    // ========================================================================
    // PERSISTENT STORE
    // ========================================================================

    store: store || {
      get: function() { return Promise.reject(new Error('Store module not loaded')); },
      set: function() { return Promise.reject(new Error('Store module not loaded')); },
      delete: function() { return Promise.reject(new Error('Store module not loaded')); },
      list: function() { return Promise.reject(new Error('Store module not loaded')); },
      getAll: function() { return Promise.reject(new Error('Store module not loaded')); },
      clear: function() { return Promise.reject(new Error('Store module not loaded')); },
      global: {},
      folder: {},
      page: {}
    },

    // ========================================================================
    // CONTENT EXTRACTION & INFORMATION ARCHITECTURE
    // ========================================================================

    content: content || {
      extractLinks: function() { return { error: 'Content module not loaded' }; },
      extractNavigation: function() { return { error: 'Content module not loaded' }; },
      extractContent: function() { return { error: 'Content module not loaded' }; },
      extractHeadings: function() { return { error: 'Content module not loaded' }; },
      buildSitemap: function() { return { error: 'Content module not loaded' }; },
      extractStructuredData: function() { return { error: 'Content module not loaded' }; }
    },

    // ========================================================================
    // WIREFRAME GENERATION
    // ========================================================================

    /**
     * Generate an SVG wireframe from the current DOM.
     *
     * Creates a simplified visual representation of the page layout,
     * useful for understanding page structure without screenshots.
     *
     * @param {object} [options] - Configuration options
     * @param {number} [options.maxDepth=10] - Maximum DOM depth to traverse
     * @param {number} [options.minWidth=10] - Minimum element width to include
     * @param {number} [options.minHeight=10] - Minimum element height to include
     * @param {boolean} [options.includeText=true] - Include text labels
     * @param {boolean} [options.includeClasses=false] - Include class names in labels
     * @param {boolean} [options.viewportOnly=false] - Only include visible elements
     * @param {boolean} [options.simplified=true] - Use simplified wireframe style
     * @param {string} [options.colorScheme='mono'] - 'mono', 'semantic', or 'depth'
     * @param {number} [options.fontSize=10] - Font size for labels
     * @param {number} [options.maxElements=500] - Maximum elements to include
     * @param {string[]} [options.excludeSelectors] - CSS selectors to exclude
     * @param {string[]} [options.includeSelectors] - Only include these selectors
     *
     * @returns {object} Result with svg string, dimensions, and element list
     *
     * Examples:
     *   __devtool.generateWireframe()
     *   __devtool.generateWireframe({viewportOnly: true})
     *   __devtool.generateWireframe({colorScheme: 'semantic'})
     *   __devtool.generateWireframe({maxDepth: 5, includeText: false})
     */
    generateWireframe: wireframe ? wireframe.generate : function() {
      return { error: 'Wireframe module not loaded' };
    },

    /**
     * Generate a minimal wireframe (fewer elements, no labels).
     * Good for getting a quick structural overview.
     */
    generateMinimalWireframe: wireframe ? wireframe.minimal : function() {
      return { error: 'Wireframe module not loaded' };
    },

    /**
     * Generate a semantic wireframe (color-coded by element type).
     * Colors indicate element semantics: header, nav, main, form, etc.
     */
    generateSemanticWireframe: wireframe ? wireframe.semantic : function() {
      return { error: 'Wireframe module not loaded' };
    },

    // ========================================================================
    // COMPOSITE CONVENIENCE FUNCTIONS
    // ========================================================================

    inspect: function(selector) {
      var el = utils.resolveElement(selector);
      if (!el) return { error: 'Element not found' };

      return {
        info: inspection.getElementInfo(selector),
        position: inspection.getPosition(selector),
        box: inspection.getBox(selector),
        layout: inspection.getLayout(selector),
        stacking: inspection.getStacking(selector),
        container: inspection.getContainer(selector),
        visibility: visual.isVisible(selector),
        viewport: visual.isInViewport(selector)
      };
    },

    diagnoseLayout: function(selector) {
      var overflowsResult = layout.findOverflows();
      var contextsResult = layout.findStackingContexts();
      var offscreenResult = layout.findOffscreen();

      // Extract the arrays from the result objects
      var result = {
        overflows: overflowsResult.overflows || [],
        stackingContexts: contextsResult.contexts || [],
        offscreen: offscreenResult.offscreen || []
      };

      if (selector) {
        var el = utils.resolveElement(selector);
        if (el) {
          result.element = {
            selector: utils.generateSelector(el),
            stacking: inspection.getStacking(selector)
          };
        } else {
          result.element = { error: 'element not found: ' + selector };
        }
      }

      return result;
    },

    // ========================================================================
    // TEXT FRAGILITY
    // ========================================================================

    /**
     * Check text elements for fragility issues.
     * Analyzes max word length, overflow risks, and layout shift potential.
     */
    checkTextFragility: function() {
      var textFragility = window.__devtool_text_fragility;
      if (textFragility && textFragility.checkTextFragility) {
        return textFragility.checkTextFragility();
      }
      return { error: 'Text fragility module not loaded' };
    },

    // ========================================================================
    // RESPONSIVE RISK
    // ========================================================================

    /**
     * Check elements for responsive design risks.
     * Analyzes fixed dimensions, touch targets, positioning, and viewport issues.
     */
    checkResponsiveRisk: function() {
      var responsiveRisk = window.__devtool_responsive_risk;
      if (responsiveRisk && responsiveRisk.checkResponsiveRisk) {
        return responsiveRisk.checkResponsiveRisk();
      }
      return { error: 'Responsive risk module not loaded' };
    },

    // ========================================================================
    // RESPONSIVE AUDIT
    // ========================================================================

    /**
     * Run a responsive design audit across multiple viewport sizes.
     *
     * Loads the page in hidden iframes at target sizes and runs layout,
     * overflow, and accessibility checks in each context.
     *
     * @param {object} [options] - Audit options
     * @param {array} [options.viewports] - Custom viewports [{name, width, height}]
     * @param {array} [options.checks] - Checks to run: ['layout', 'overflow', 'a11y']
     * @param {number} [options.timeout] - Load timeout per viewport (ms, default: 10000)
     * @param {boolean} [options.raw] - Return raw JSON instead of compact text
     * @returns {Promise<object|string>} Audit results
     *
     * Examples:
     *   __devtool.responsiveAudit()
     *   __devtool.responsiveAudit({checks: ['layout', 'overflow']})
     *   __devtool.responsiveAudit({viewports: [{name: 'xs', width: 320, height: 568}]})
     *   __devtool.responsiveAudit({raw: true})
     */
    responsiveAudit: function(options) {
      var responsive = window.__devtool_responsive;
      if (responsive && responsive.audit) {
        return responsive.audit(options || {});
      }
      return Promise.reject(new Error('Responsive audit module not loaded'));
    },

    // ========================================================================
    // CONNECTION STATUS
    // ========================================================================

    isConnected: function() {
      return core.isConnected();
    },

    getStatus: function() {
      var ws = core.ws();
      if (!ws) return 'not_initialized';
      switch (ws.readyState) {
        case WebSocket.CONNECTING: return 'connecting';
        case WebSocket.OPEN: return 'connected';
        case WebSocket.CLOSING: return 'closing';
        case WebSocket.CLOSED: return 'closed';
        default: return 'unknown';
      }
    },

    // ========================================================================
    // SCREENSHOT
    // ========================================================================

    /**
     * Take a screenshot of the page or a specific element.
     *
     * @param {string|object} nameOrOptions - Screenshot name or options object
     * @param {string} [selector] - CSS selector for element to capture
     *
     * Options object properties:
     * - name: Screenshot name (default: 'screenshot_<timestamp>')
     * - selector: CSS selector for element to capture
     * - region: Pixel region to capture {x, y, width, height}
     * - fullPage: Capture full page height (default: false for pages > 2000px)
     * - overview: For long pages, capture scaled overview + detail sections (default: true)
     * - maxHeight: Maximum height in pixels before triggering overview mode (default: 2000)
     * - overviewScale: Scale factor for overview image (default: 0.25)
     * - detailHeight: Height of detail sections at top/bottom (default: 600)
     * - quality: JPEG quality 0-1 (default: 0.92, only for JPEG)
     * - format: 'png' or 'jpeg' (default: 'png')
     *
     * For pages > maxHeight, returns:
     * - overview: Scaled full-page image (25% size by default)
     * - top: Full-resolution top section
     * - viewport: Full-resolution current viewport
     * - bottom: Full-resolution bottom section
     *
     * Examples:
     *   __devtool.screenshot()                           // Smart mode (overview for long pages)
     *   __devtool.screenshot('my-shot')                  // Named screenshot
     *   __devtool.screenshot('#header')                  // Capture specific element
     *   __devtool.screenshot({fullPage: true})           // Full page (may be large!)
     *   __devtool.screenshot({overview: false})          // Viewport only, no overview
     *   __devtool.screenshot({selector: '.card', name: 'card'})
     *   __devtool.screenshot({region: {x: 100, y: 200, width: 800, height: 600}})
     */
    screenshot: function(nameOrOptions, selector) {
      return new Promise(function(resolve, reject) {
        // html2canvas is loaded on demand (not in the always-injected bundle).
        // Lazy-load it on first capture, then re-enter with the library present.
        if (typeof html2canvas === 'undefined') {
          if (typeof window.__devtool_ensureHtml2canvas === 'function') {
            window.__devtool_ensureHtml2canvas().then(function() {
              window.__devtool.screenshot(nameOrOptions, selector).then(resolve, reject);
            }, reject);
          } else {
            reject(new Error('html2canvas not loaded'));
          }
          return;
        }

        // Wrapper that pre-renders same-origin iframe content so html2canvas
        // can include it (html2canvas treats iframes as empty white boxes).
        function html2canvasWithIframes(element, canvasOpts) {
          var root = element === document.body ? document.documentElement : element;
          var iframes = Array.prototype.slice.call(root.querySelectorAll('iframe'));
          if (element.tagName === 'IFRAME') iframes.unshift(element);
          if (iframes.length === 0) return html2canvas(element, canvasOpts);

          // Wait for a paint cycle in the given document's window
          function waitForPaint(win) {
            return new Promise(function(resolve) {
              var raf = (win && win.requestAnimationFrame) || requestAnimationFrame;
              raf(function() { raf(function() { resolve(); }); });
            });
          }

          var renderPromises = iframes.map(function(iframe) {
            try {
              var doc = iframe.contentDocument || iframe.contentWindow.document;
              if (!doc || !doc.body || doc.body.scrollHeight <= 0) {
                return Promise.resolve(null);
              }
              // Wait for iframe content to paint, then capture at untransformed dimensions
              var iframeWin = iframe.contentWindow;
              return waitForPaint(iframeWin).then(function() {
                return html2canvas(doc.body, {
                  allowTaint: true,
                  useCORS: true,
                  logging: false,
                  width: iframe.clientWidth || iframe.offsetWidth,
                  height: iframe.clientHeight || iframe.offsetHeight
                });
              }).then(function(c) {
                return c.toDataURL('image/png');
              }).catch(function() { return null; });
            } catch (e) {
              return Promise.resolve(null); // cross-origin — skip
            }
          });

          return Promise.all(renderPromises).then(function(dataUrls) {
            var origOnclone = canvasOpts.onclone;
            canvasOpts.onclone = function(clonedDoc, clonedEl) {
              var clonedRoot = clonedEl || clonedDoc.documentElement;
              var clonedIframes = Array.prototype.slice.call(
                clonedRoot.querySelectorAll('iframe')
              );
              clonedIframes.forEach(function(cf, i) {
                if (!dataUrls[i] || !cf.parentNode) return;
                var img = clonedDoc.createElement('img');
                img.src = dataUrls[i];
                var computed = window.getComputedStyle(iframes[i]);
                img.style.width = computed.width;
                img.style.height = computed.height;
                img.style.display = computed.display === 'none' ? 'none' : 'block';
                img.style.border = computed.border;
                img.style.margin = computed.margin;
                // Preserve CSS transforms (e.g. scale() on preview iframes)
                if (computed.transform && computed.transform !== 'none') {
                  img.style.transform = computed.transform;
                  img.style.transformOrigin = computed.transformOrigin;
                }
                cf.parentNode.replaceChild(img, cf);
              });
              if (origOnclone) origOnclone(clonedDoc, clonedEl);
            };
            return html2canvas(element, canvasOpts);
          });
        }

        // Parse options
        var options = {};
        var name = null;

        if (typeof nameOrOptions === 'object' && nameOrOptions !== null) {
          options = nameOrOptions;
          name = options.name;
          selector = options.selector || selector;
        } else if (typeof nameOrOptions === 'string') {
          // Handle legacy: selector passed as first argument
          if (nameOrOptions.startsWith('.') || nameOrOptions.startsWith('#') || nameOrOptions.startsWith('[')) {
            selector = nameOrOptions;
          } else {
            name = nameOrOptions;
          }
        }

        name = name || 'screenshot_' + Date.now();
        var fullPage = options.fullPage === true;
        var overview = options.overview !== false; // Default true
        var maxHeight = options.maxHeight || 2000;
        var overviewScale = options.overviewScale || 0.25;
        var detailHeight = options.detailHeight || 600;
        var format = options.format || 'png';
        var quality = options.quality || 0.92;
        var region = options.region || null;

        // Handle pixel region capture
        if (region) {
          if (typeof region.x !== 'number' || typeof region.y !== 'number' ||
              typeof region.width !== 'number' || typeof region.height !== 'number') {
            reject(new Error('Region must have x, y, width, and height as numbers'));
            return;
          }
          return captureRegion(region);
        }

        var targetElement = document.body;
        if (selector) {
          try {
            targetElement = document.querySelector(selector);
            if (!targetElement) {
              reject(new Error('Element not found: ' + selector));
              return;
            }
          } catch (err) {
            reject(new Error('Invalid selector: ' + selector + ' - ' + err.message));
            return;
          }
        }

        // Calculate dimensions
        var pageWidth = document.documentElement.scrollWidth;
        var pageHeight = document.documentElement.scrollHeight;
        var viewportHeight = window.innerHeight;
        var scrollY = window.scrollY;

        // For specific elements or small pages, capture directly
        if (targetElement !== document.body || fullPage || pageHeight <= maxHeight) {
          return captureSimple(targetElement, fullPage, pageHeight, pageWidth, viewportHeight);
        }

        // For long pages with overview mode, capture multiple sections
        if (overview) {
          return captureWithOverview();
        }

        // Viewport only (overview disabled)
        return captureViewportOnly();

        function captureSimple(element, isFullPage, ph, pw, vh) {
          var canvasOptions = {
            allowTaint: true,
            useCORS: true,
            logging: false,
            scrollY: -window.scrollY,
            scrollX: -window.scrollX
          };

          if (element === document.body) {
            canvasOptions.windowWidth = pw;
            canvasOptions.windowHeight = isFullPage ? ph : vh;
          }

          html2canvasWithIframes(element, canvasOptions).then(function(canvas) {
            var mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
            var dataUrl = format === 'jpeg' ? canvas.toDataURL(mimeType, quality) : canvas.toDataURL(mimeType);

            var result = {
              name: name,
              width: canvas.width,
              height: canvas.height,
              selector: selector || 'body',
              fullPage: isFullPage,
              pageHeight: ph
            };

            core.send('screenshot', Object.assign({}, result, {
              data: dataUrl,
              format: format,
              timestamp: Date.now()
            }));

            resolve(result);
          }).catch(reject);
        }

        function captureViewportOnly() {
          var canvasOptions = {
            allowTaint: true,
            useCORS: true,
            logging: false,
            scrollY: -scrollY,
            scrollX: -window.scrollX,
            windowWidth: pageWidth,
            windowHeight: viewportHeight,
            height: viewportHeight,
            y: scrollY
          };

          html2canvasWithIframes(document.body, canvasOptions).then(function(canvas) {
            var mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
            var dataUrl = format === 'jpeg' ? canvas.toDataURL(mimeType, quality) : canvas.toDataURL(mimeType);

            var result = {
              name: name,
              width: canvas.width,
              height: canvas.height,
              selector: 'body',
              mode: 'viewport',
              pageHeight: pageHeight,
              truncated: true,
              message: 'Captured viewport only (' + canvas.height + 'px of ' + pageHeight + 'px page).'
            };

            core.send('screenshot', Object.assign({}, result, {
              data: dataUrl,
              format: format,
              timestamp: Date.now()
            }));

            resolve(result);
          }).catch(reject);
        }

        function captureWithOverview() {
          console.log('[DevTool] Long page (' + pageHeight + 'px) - capturing overview + detail sections');

          // Capture full page at reduced scale for overview
          var overviewOptions = {
            allowTaint: true,
            useCORS: true,
            logging: false,
            scrollY: 0,
            scrollX: 0,
            windowWidth: pageWidth,
            windowHeight: pageHeight,
            scale: overviewScale
          };

          html2canvasWithIframes(document.body, overviewOptions).then(function(overviewCanvas) {
            // Now capture detail sections
            var captures = {
              overview: overviewCanvas
            };

            // Capture top section
            return captureSection(0, detailHeight).then(function(topCanvas) {
              captures.top = topCanvas;

              // Capture current viewport
              return captureSection(scrollY, viewportHeight);
            }).then(function(viewportCanvas) {
              captures.viewport = viewportCanvas;

              // Capture bottom section
              var bottomY = Math.max(0, pageHeight - detailHeight);
              return captureSection(bottomY, detailHeight);
            }).then(function(bottomCanvas) {
              captures.bottom = bottomCanvas;
              return captures;
            });
          }).then(function(captures) {
            // Combine into result
            var mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';

            var overviewData = format === 'jpeg'
              ? captures.overview.toDataURL(mimeType, quality)
              : captures.overview.toDataURL(mimeType);

            var topData = format === 'jpeg'
              ? captures.top.toDataURL(mimeType, quality)
              : captures.top.toDataURL(mimeType);

            var viewportData = format === 'jpeg'
              ? captures.viewport.toDataURL(mimeType, quality)
              : captures.viewport.toDataURL(mimeType);

            var bottomData = format === 'jpeg'
              ? captures.bottom.toDataURL(mimeType, quality)
              : captures.bottom.toDataURL(mimeType);

            var result = {
              name: name,
              mode: 'overview',
              pageWidth: pageWidth,
              pageHeight: pageHeight,
              overview: {
                width: captures.overview.width,
                height: captures.overview.height,
                scale: overviewScale
              },
              top: {
                width: captures.top.width,
                height: captures.top.height,
                y: 0
              },
              viewport: {
                width: captures.viewport.width,
                height: captures.viewport.height,
                y: scrollY
              },
              bottom: {
                width: captures.bottom.width,
                height: captures.bottom.height,
                y: pageHeight - detailHeight
              },
              message: 'Long page (' + pageHeight + 'px) - captured scaled overview (' + Math.round(overviewScale * 100) + '%) + detail sections (top, viewport, bottom)'
            };

            // Send overview as main screenshot
            core.send('screenshot', {
              name: name,
              data: overviewData,
              width: captures.overview.width,
              height: captures.overview.height,
              format: format,
              mode: 'overview',
              pageHeight: pageHeight,
              timestamp: Date.now()
            });

            // Send detail sections
            core.send('screenshot', {
              name: name + '_top',
              data: topData,
              width: captures.top.width,
              height: captures.top.height,
              format: format,
              mode: 'detail_top',
              y: 0,
              timestamp: Date.now()
            });

            core.send('screenshot', {
              name: name + '_viewport',
              data: viewportData,
              width: captures.viewport.width,
              height: captures.viewport.height,
              format: format,
              mode: 'detail_viewport',
              y: scrollY,
              timestamp: Date.now()
            });

            core.send('screenshot', {
              name: name + '_bottom',
              data: bottomData,
              width: captures.bottom.width,
              height: captures.bottom.height,
              format: format,
              mode: 'detail_bottom',
              y: pageHeight - detailHeight,
              timestamp: Date.now()
            });

            resolve(result);
          }).catch(reject);
        }

        function captureSection(y, height) {
          return new Promise(function(resolve, reject) {
            var canvasOptions = {
              allowTaint: true,
              useCORS: true,
              logging: false,
              scrollY: -y,
              scrollX: 0,
              windowWidth: pageWidth,
              windowHeight: height,
              y: y,
              height: height
            };

            html2canvasWithIframes(document.body, canvasOptions).then(resolve).catch(reject);
          });
        }

        function captureRegion(reg) {
          return new Promise(function(resolve, reject) {
            console.log('[DevTool] Capturing region: x=' + reg.x + ', y=' + reg.y + ', width=' + reg.width + ', height=' + reg.height);

            var canvasOptions = {
              allowTaint: true,
              useCORS: true,
              logging: false,
              scrollY: -reg.y,
              scrollX: -reg.x,
              windowWidth: reg.width,
              windowHeight: reg.height,
              x: reg.x,
              y: reg.y,
              width: reg.width,
              height: reg.height
            };

            html2canvasWithIframes(document.body, canvasOptions).then(function(canvas) {
              var mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
              var dataUrl = format === 'jpeg' ? canvas.toDataURL(mimeType, quality) : canvas.toDataURL(mimeType);

              var result = {
                name: name,
                width: canvas.width,
                height: canvas.height,
                mode: 'region',
                region: {
                  x: reg.x,
                  y: reg.y,
                  width: reg.width,
                  height: reg.height
                }
              };

              core.send('screenshot', Object.assign({}, result, {
                data: dataUrl,
                format: format,
                timestamp: Date.now()
              }));

              resolve(result);
            }).catch(reject);
          });
        }
      });
    },

    // ========================================================================
    // TOAST NOTIFICATIONS
    // ========================================================================

    toast: window.__devtool_toast || {
      show: function() { console.warn('Toast not initialized'); },
      success: function() { console.warn('Toast not initialized'); },
      error: function() { console.warn('Toast not initialized'); },
      warning: function() { console.warn('Toast not initialized'); },
      info: function() { console.warn('Toast not initialized'); },
      dismiss: function() {},
      dismissAll: function() {},
      configure: function() {}
    },

    // ========================================================================
    // STYLE EDITOR
    // ========================================================================

    styleEditor: styleEditor ? {
      open: styleEditor.open,
      close: styleEditor.close,
      toggle: styleEditor.toggle,
      getState: styleEditor.getState,
      attachChanges: styleEditor.attachChanges,
      isOpen: styleEditor.isOpen
    } : {
      open: function() { return { error: 'Style editor module not loaded' }; },
      close: function() { return { error: 'Style editor module not loaded' }; },
      toggle: function() { return { error: 'Style editor module not loaded' }; },
      getState: function() { return { error: 'Style editor module not loaded' }; },
      attachChanges: function() { return { error: 'Style editor module not loaded' }; },
      isOpen: function() { return false; }
    }
  };

  // Carry forward every earlier registration this literal does not define
  // itself. A key defined above always wins; nothing registered before is
  // dropped.
  if (priorDevtool && typeof priorDevtool === 'object') {
    for (var priorKey in priorDevtool) {
      if (Object.prototype.hasOwnProperty.call(priorDevtool, priorKey) &&
          !Object.prototype.hasOwnProperty.call(window.__devtool, priorKey)) {
        window.__devtool[priorKey] = priorDevtool[priorKey];
      }
    }
  }

  console.log('[DevTool] API available at window.__devtool');
  console.log('[DevTool] Usage:');
  console.log('  __devtool.log("message", "info", {key: "value"})');
  console.log('  __devtool.screenshot("my-screenshot")');
  console.log('  __devtool.generateWireframe() - Generate SVG wireframe of DOM');
  console.log('  __devtool.auditAccessibility({mode:"standard", detailLevel:"compact"})');
  console.log('  __devtool.auditPerformance({detailLevel:"summary"})');
  console.log('  __devtool.interactions.getLastClickContext()');
  console.log('  __devtool.indicator.toggle() - Toggle floating indicator');
  console.log('  __devtool.sketch.open() - Open sketch mode');
})();
