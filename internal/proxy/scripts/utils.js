// Utility functions for DevTool instrumentation
// Shared helpers used by multiple modules
//
// INDUSTRIAL-STRENGTH ERROR HANDLING:
// - Top-level error boundary
// - All DOM operations wrapped
// - Feature detection throughout
// - Input validation on all functions

(function() {
  'use strict';

  // Top-level error boundary
  try {
    // Feature detection
    var hasQuerySelector = typeof document.querySelector === 'function';
    var hasGetComputedStyle = typeof window.getComputedStyle === 'function';
    var hasGetBoundingClientRect = true; // Test on first use
    var ELEMENT_NODE = (typeof Node !== 'undefined' && Node.ELEMENT_NODE) || 1;

    // MAX_ANCESTOR_WALK bounds every walk up the DOM. A DOM is a finite tree,
    // so this only guards a pathological page; it is set above any real
    // nesting depth (Chrome's HTML parser stops nesting at 512). A walk that
    // does hit it has not seen the whole ancestry and must say so rather than
    // answer as if it had.
    var MAX_ANCESTOR_WALK = 1024;

    // Error logging
    function logError(context, error) {
      try {
        console.error('[DevTool][Utils]', context, error);
      } catch (e) {
        // Logging failed - nothing we can do
      }
    }

    // Resolve selector, element, or array to element
    function resolveElement(input) {
      if (!input) return null;

      try {
        if (input instanceof HTMLElement) return input;

        if (typeof input === 'string') {
          if (!hasQuerySelector) return null;

          try {
            return document.querySelector(input);
          } catch (e) {
            logError('querySelector_failed', e);
            return null;
          }
        }
      } catch (e) {
        logError('resolveElement_failed', e);
      }

      return null;
    }

    // Generate unique CSS selector for element
    // nthOfTypeIndex returns the element's 1-based position among same-tag
    // siblings, or 0 when it has none (no :nth-of-type needed). Counts the
    // preceding siblings, and only for the first of its tag looks ahead, to the
    // first match.
    function nthOfTypeIndex(element) {
      var name = element.nodeName, index = 1, sib = element.previousElementSibling;
      for (; sib; sib = sib.previousElementSibling) {
        if (sib.nodeName === name) index++;
      }
      if (index > 1) return index;
      for (sib = element.nextElementSibling; sib; sib = sib.nextElementSibling) {
        if (sib.nodeName === name) return 1;
      }
      return 0;
    }

    // isGeneratedId reports whether an id is minted at runtime and so differs
    // between page loads: React useId (":r1:", "«r1»", "_r_1_"), component
    // libraries' counters (radix-*, headlessui-*, react-aria*, mui-*, ...),
    // or any id carrying an opaque token or a long digit run. Such an id makes
    // a selector that names nothing on the next load.
    var GENERATED_ID_PREFIX = /^(radix|headlessui|react-aria|reach|mui|chakra|mantine|rc|downshift|floating-ui|ext-gen|yui|ng|vue|svelte|base-ui|ark|tippy|popper)[-_:]/i;
    function isGeneratedId(id) {
      if (typeof id !== 'string' || id === '') return true;
      // Not a plain CSS identifier: React useId's colons and guillemets.
      if (!/^[a-zA-Z][\w-]*$/.test(id)) return true;
      if (/^_?r_[0-9a-z]+_?$/.test(id) || /^r[0-9]+$/.test(id) || /^ember[0-9]+$/.test(id)) return true;
      if (GENERATED_ID_PREFIX.test(id) && /[0-9]/.test(id)) return true;
      if (/^(radix|headlessui|react-aria)/i.test(id)) return true;
      if (/[0-9]{4,}/.test(id)) return true;
      var parts = id.split(/[-_]/);
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (p.length >= 8 && /[0-9].*[0-9]/.test(p) && /[a-zA-Z]/.test(p)) return true;
      }
      return false;
    }

    // cssString quotes a value for an attribute selector, or returns '' when
    // the value is unfit to name an element (empty, multi-line, very long).
    function cssString(v) {
      if (typeof v !== 'string' || v === '' || v.length > 80 || /[\n\r\f]/.test(v)) return '';
      return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    }

    // uniqueIn reports whether sel names element alone in its document.
    function uniqueIn(element, sel) {
      if (!sel || !hasQuerySelector) return false;
      try {
        var doc = element.ownerDocument || document;
        var hits = doc.querySelectorAll(sel);
        return hits.length === 1 && hits[0] === element;
      } catch (e) {
        return false;
      }
    }

    var TEST_ID_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-test-id', 'data-qa'];

    function tagOf(el) {
      return el.namespaceURI && el.namespaceURI !== 'http://www.w3.org/1999/xhtml' && el.localName
        ? el.localName
        : (el.nodeName ? el.nodeName.toLowerCase() : 'unknown');
    }

    // stableSelfSelector names element by what survives a reload, in order:
    // a test id, then its role and accessible name where CSS can express them
    // (aria-label, a form control's name, an image's alt), then a stable id.
    // Each candidate is kept only if it names element alone. '' when none
    // does.
    function stableSelfSelector(element) {
      var getAttr = function(n) { try { return element.getAttribute(n); } catch (e) { return null; } };
      var tag = tagOf(element);
      for (var i = 0; i < TEST_ID_ATTRS.length; i++) {
        var tv = cssString(getAttr(TEST_ID_ATTRS[i]));
        if (tv) {
          var ts = '[' + TEST_ID_ATTRS[i] + '=' + tv + ']';
          if (uniqueIn(element, ts)) return ts;
          if (uniqueIn(element, tag + ts)) return tag + ts;
        }
      }
      var role = cssString(getAttr('role'));
      var roleSel = role ? '[role=' + role + ']' : '';
      var named = [['aria-label', getAttr('aria-label')]];
      if (/^(input|select|textarea|button)$/.test(tag)) named.push(['name', getAttr('name')]);
      if (tag === 'img') named.push(['alt', getAttr('alt')]);
      for (var j = 0; j < named.length; j++) {
        var nv = cssString(named[j][1]);
        if (!nv) continue;
        var ns = tag + roleSel + '[' + named[j][0] + '=' + nv + ']';
        if (uniqueIn(element, ns)) return ns;
      }
      var id = element.id;
      if (id && typeof id === 'string' && !isGeneratedId(id)) {
        if (uniqueIn(element, '#' + id)) return '#' + id;
      }
      return '';
    }

    // anchorSelector names an ancestor a path may start from: a test id or a
    // stable id that is unique in the document.
    function anchorSelector(element) {
      var getAttr = function(n) { try { return element.getAttribute(n); } catch (e) { return null; } };
      for (var i = 0; i < TEST_ID_ATTRS.length; i++) {
        var tv = cssString(getAttr(TEST_ID_ATTRS[i]));
        if (tv && uniqueIn(element, '[' + TEST_ID_ATTRS[i] + '=' + tv + ']')) return '[' + TEST_ID_ATTRS[i] + '=' + tv + ']';
      }
      var id = element.id;
      if (id && typeof id === 'string' && !isGeneratedId(id) && uniqueIn(element, '#' + id)) return '#' + id;
      return '';
    }

    // Replay selectors. A recorded click on a button or link with a short
    // visible text, or on a short text with no role (a card's title), is
    // named by what the user saw rather than by an nth-of-type path that a
    // list reordering or a new wrapper breaks:
    //
    //   [<css scope> >> ]role=<role>[name="<name>"]
    //   [<css scope> >> ]text="<text>"
    //
    // role is button, link, tab or menuitem; name is the element's
    // aria-label, else (an input button) its value, else its text. text= names
    // the innermost element whose whole text is <text>. Text is compared
    // whitespace-collapsed and trimmed, exactly, case included; " and \ in it
    // are escaped with \. The optional scope is a CSS selector for a landmark
    // (nav, header, main, a dialog, ...); matches are searched inside every
    // element it names. When some matches are rendered and some are not (a
    // hidden mobile menu), only the rendered ones count.
    //
    // The replay driver resolves these with this same function: it reads the
    // text between the replay-selector markers from this file.
    // replay-selector:begin
    function resolveReplaySelector(sel, root) {
      var doc = root || document;
      var m = /^(?:([\s\S]*?) >> )?(?:role=(button|link|tab|menuitem|textbox|combobox|checkbox|radio)\[name="((?:[^"\\]|\\[\s\S])*)"\]|text="((?:[^"\\]|\\[\s\S])*)")$/.exec(String(sel));
      if (!m) return null;
      var unescape = function(v) { return v.replace(/\\([\s\S])/g, '$1'); };
      var norm = function(v) { return String(v || '').replace(/\s+/g, ' ').replace(/^ | $/g, ''); };
      var scopes = m[1] ? Array.prototype.slice.call(doc.querySelectorAll(m[1])) : [doc];
      var roleSets = {
        button: 'button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]',
        link: 'a[href], [role="link"]',
        tab: '[role="tab"]',
        menuitem: '[role="menuitem"]'
      };
      // A form field's role: textbox (a textarea, or an input that takes
      // typed text, whatever its type), combobox (a select), checkbox or
      // radio. '' for anything else.
      var fieldRole = function(el) {
        var tag = el.tagName;
        if (tag === 'TEXTAREA') return 'textbox';
        if (tag === 'SELECT') return 'combobox';
        if (tag !== 'INPUT') return '';
        var type = (el.getAttribute('type') || 'text').toLowerCase();
        if (type === 'checkbox' || type === 'radio') return type;
        if (/^(hidden|submit|button|reset|image|file|range|color)$/.test(type)) return '';
        return 'textbox';
      };
      // A label's text without the text of the fields inside it (a
      // wrapped select's options).
      var labelText = function(node) {
        var out = '';
        for (var c = node.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) out += c.nodeValue;
          else if (c.nodeType === 1 && !/^(SELECT|TEXTAREA|INPUT|BUTTON)$/.test(c.tagName)) out += ' ' + labelText(c) + ' ';
        }
        return out;
      };
      // A form field's name: aria-labelledby, aria-label, its <label>s
      // (label[for] or a wrapping label), its placeholder, its title.
      var fieldName = function(el) {
        var ids = el.getAttribute('aria-labelledby');
        if (ids) {
          var parts = [];
          ids.split(/\s+/).forEach(function(id) {
            var ref = id && (el.ownerDocument || document).getElementById(id);
            if (ref) parts.push(ref.textContent);
          });
          if (parts.length) return norm(parts.join(' '));
        }
        var label = el.getAttribute('aria-label');
        if (label) return norm(label);
        if (el.labels && el.labels.length) {
          var texts = [];
          for (var li = 0; li < el.labels.length; li++) texts.push(labelText(el.labels[li]));
          var t = norm(texts.join(' '));
          if (t) return t;
        }
        return norm(el.getAttribute('placeholder') || el.getAttribute('title') || '');
      };
      // A control's name: aria-label, an input button's value, its text
      // (an icon's <svg><title> included), else its title attribute.
      var accName = function(el) {
        if (fieldRole(el)) return fieldName(el);
        var label = el.getAttribute('aria-label');
        if (label) return norm(label);
        var own = norm(el.tagName === 'INPUT' ? el.value : el.textContent);
        return own || norm(el.getAttribute('title'));
      };
      var found = [];
      var seen = [];
      for (var i = 0; i < scopes.length; i++) {
        var cands;
        if (m[2] && !roleSets[m[2]]) {
          cands = Array.prototype.filter.call(scopes[i].querySelectorAll('input, textarea, select'), function(el) {
            return fieldRole(el) === m[2];
          });
        } else if (m[2]) {
          cands = scopes[i].querySelectorAll(roleSets[m[2]]);
        } else {
          cands = scopes[i].querySelectorAll('*');
        }
        for (var j = 0; j < cands.length; j++) {
          var el = cands[j];
          if (seen.indexOf(el) >= 0) continue;
          seen.push(el);
          if (m[2]) {
            if (accName(el) === unescape(m[3])) found.push(el);
          } else if (!/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|HTML|HEAD|BODY)$/.test(el.tagName) && norm(el.textContent) === unescape(m[4])) {
            found.push(el);
          }
        }
      }
      if (!m[2]) {
        // Innermost only: a wrapper whose whole text is the same is not
        // what was clicked.
        found = found.filter(function(el) {
          for (var k = 0; k < found.length; k++) {
            if (found[k] !== el && el.contains(found[k])) return false;
          }
          return true;
        });
      }
      var shown = found.filter(function(el) {
        return typeof el.getClientRects === 'function' && el.getClientRects().length > 0;
      });
      return shown.length > 0 ? shown : found;
    }
    // replay-selector:end

    var REPLAY_NAME_MAX = 40;
    var LANDMARK_SEL = 'nav, header, main, footer, aside, dialog, [role="navigation"], [role="banner"], [role="main"], [role="contentinfo"], [role="complementary"], [role="dialog"], [role="search"]';
    var ACTION_SEL = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"], input[type="reset"]';

    function replayQuote(v) {
      return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    }

    function replayText(v) {
      return String(v || '').replace(/\s+/g, ' ').replace(/^ | $/g, '');
    }

    // replayScopes lists CSS scopes for element: its landmarks, nearest
    // first, then its form (for two forms in one landmark that each have a
    // Save button). Each names that ancestor alone: its test id or stable
    // id, its tag or role with its aria-label (a form also by its name or
    // action), or its bare tag.
    function replayScopes(element) {
      var out = [];
      var forms = [];
      var doc = element.ownerDocument || document;
      var cur = element.parentElement;
      var hops = 0;
      while (cur && hops++ < MAX_ANCESTOR_WALK) {
        var isLandmark = false;
        var isForm = tagOf(cur) === 'form';
        try { isLandmark = isForm || cur.matches(LANDMARK_SEL); } catch (e) { isLandmark = false; }
        if (isLandmark) {
          var cands = [];
          var anchor = '';
          try { anchor = anchorSelector(cur); } catch (e) { anchor = ''; }
          if (anchor) cands.push(anchor);
          var tag = tagOf(cur);
          var role = cssString(cur.getAttribute('role'));
          var label = cssString(cur.getAttribute('aria-label'));
          var base = tag + (role ? '[role=' + role + ']' : '');
          if (label) cands.push(base + '[aria-label=' + label + ']');
          if (tag === 'form') {
            var fname = cssString(cur.getAttribute('name'));
            var faction = cssString(cur.getAttribute('action'));
            if (fname) cands.push('form[name=' + fname + ']');
            if (faction) cands.push('form[action=' + faction + ']');
          }
          cands.push(base);
          for (var i = 0; i < cands.length; i++) {
            try {
              var hits = doc.querySelectorAll(cands[i]);
              if (hits.length === 1 && hits[0] === cur) { (isForm ? forms : out).push(cands[i]); break; }
            } catch (e) { /* not a selector here */ }
          }
        }
        cur = cur.parentElement;
      }
      return out.concat(forms);
    }

    // replayUnique returns sel when it names element alone, else ''.
    function replayUnique(element, sel) {
      try {
        var r = resolveReplaySelector(sel, element.ownerDocument || document);
        return r && r.length === 1 && r[0] === element ? sel : '';
      } catch (e) {
        return '';
      }
    }

    function replayRoleOf(el) {
      var role = (el.getAttribute('role') || '').toLowerCase();
      if (role === 'button' || role === 'link' || role === 'tab' || role === 'menuitem') return role;
      var tag = tagOf(el);
      if (tag === 'button') return 'button';
      if (tag === 'input' && /^(submit|button|reset)$/i.test(el.getAttribute('type') || '')) return 'button';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      return '';
    }

    // replayFieldRoleOf and replayFieldName mirror resolveReplaySelector's
    // fieldRole and fieldName (inside the replay-selector markers, which the
    // driver evaluates on its own).
    function replayFieldRoleOf(el) {
      var tag = tagOf(el);
      if (tag === 'textarea') return 'textbox';
      if (tag === 'select') return 'combobox';
      if (tag !== 'input') return '';
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio') return type;
      if (/^(hidden|submit|button|reset|image|file|range|color)$/.test(type)) return '';
      return 'textbox';
    }

    function replayLabelText(node) {
      var out = '';
      for (var c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeType === 1 && !/^(SELECT|TEXTAREA|INPUT|BUTTON)$/.test(c.tagName)) out += ' ' + replayLabelText(c) + ' ';
      }
      return out;
    }

    function replayFieldName(el) {
      var ids = el.getAttribute('aria-labelledby');
      if (ids) {
        var parts = [];
        ids.split(/\s+/).forEach(function(id) {
          var ref = id && (el.ownerDocument || document).getElementById(id);
          if (ref) parts.push(ref.textContent);
        });
        if (parts.length) return replayText(parts.join(' '));
      }
      var label = el.getAttribute('aria-label');
      if (label) return replayText(label);
      if (el.labels && el.labels.length) {
        var texts = [];
        for (var i = 0; i < el.labels.length; i++) texts.push(replayLabelText(el.labels[i]));
        var t = replayText(texts.join(' '));
        if (t) return t;
      }
      return replayText(el.getAttribute('placeholder') || el.getAttribute('title') || '');
    }

    // replayNamed tries "<scope> >> <what>" for each scope, nearest first,
    // then <what> alone.
    function replayNamed(element, what) {
      var scopes = replayScopes(element);
      for (var i = 0; i < scopes.length; i++) {
        var s = replayUnique(element, scopes[i] + ' >> ' + what);
        if (s) return s;
      }
      return replayUnique(element, what);
    }

    // replaySelector names the element a recorded click hit, for replay.
    // A click inside a button or link (its icon, its label's <p>) is a click
    // on that control. Preference: a CSS name that survives a reload (test
    // id, aria-label, form name, stable id); then the control's role and its
    // short visible name, scoped to the nearest landmark that makes it
    // unique; then the clicked element's own short text (a card title);
    // last, generateSelector's path. Never ''.
    function replaySelector(element) {
      if (!element || element.nodeType !== ELEMENT_NODE) return '';
      var control = null;
      try { control = element.closest ? element.closest(ACTION_SEL) : null; } catch (e) { control = null; }
      var target = control || element;
      try {
        var stable = stableSelfSelector(target);
        if (stable) return stable;
      } catch (e) { /* fall through */ }
      try {
        // A form field by its role and label ("Widget name"), where it has
        // no test id, aria-label, name or stable id: a <label for> pointing
        // at a generated id names it, the id does not.
        var fRole = replayFieldRoleOf(target);
        if (fRole) {
          var fName = replayFieldName(target);
          if (fName && fName.length <= REPLAY_NAME_MAX) {
            var byLabel = replayNamed(target, 'role=' + fRole + '[name=' + replayQuote(fName) + ']');
            if (byLabel) return byLabel;
          }
          return generateSelector(target);
        }
        var role = replayRoleOf(target);
        if (role) {
          // The resolver's accName: aria-label, an input button's value,
          // its text (an icon's <svg><title> included), else its title.
          var label = target.getAttribute('aria-label');
          var name = replayText(label ? label : (tagOf(target) === 'input' ? target.value : target.textContent));
          if (!label && !name) name = replayText(target.getAttribute('title'));
          if (name && name.length <= REPLAY_NAME_MAX) {
            var byRole = replayNamed(target, 'role=' + role + '[name=' + replayQuote(name) + ']');
            if (byRole) return byRole;
          }
        }
        var tag = tagOf(element);
        if (!/^(input|textarea|select|form|option|body|html)$/.test(tag)) {
          var text = replayText(element.textContent);
          if (text && text.length <= REPLAY_NAME_MAX) {
            var byText = replayNamed(element, 'text=' + replayQuote(text));
            if (byText) return byText;
          }
        }
      } catch (e) {
        logError('replaySelector_failed', e);
      }
      return generateSelector(target);
    }

    // generateSelector names any element, SVG included: an SVG <path> is an
    // Element, not an HTMLElement, and once answered '' (an empty selector on
    // every finding about SVG content).
    //
    // Preference, most stable first: a test id (data-testid, data-test,
    // data-cy), then role plus accessible name where CSS can express it, then
    // a stable id (generated ids such as React useId's ":r1:" or radix-* are
    // skipped), and last an nth-of-type path. The path starts at the nearest
    // ancestor with a test id or stable id when there is one, else at <html>.
    function generateSelector(element) {
      if (!element || element.nodeType !== ELEMENT_NODE) return '';

      try {
        try {
          var self = stableSelfSelector(element);
          if (self) return self;
        } catch (e) {
          // Stable-name lookup failed - continue to path generation
        }

        // Build path from element to root
        var path = [];
        var current = element;
        var depth = 0;
        var reachedRoot = false;

        while (current && current.nodeType === ELEMENT_NODE && depth < MAX_ANCESTOR_WALK) {
          try {
            if (current !== element) {
              var anchor = '';
              try { anchor = anchorSelector(current); } catch (e) { anchor = ''; }
              if (anchor) {
                path.unshift(anchor);
                reachedRoot = true;
                break;
              }
            }

            var selector = '';

            try {
              // Foreign (SVG/MathML) type selectors match case-sensitively:
              // keep linearGradient, not lineargradient.
              selector = tagOf(current);
            } catch (e) {
              selector = 'unknown';
            }

            // Add nth-of-type if a same-tag sibling exists. Walks siblings
            // in place: copying every sibling into an array per ancestor cost
            // ~1 ms per call on long lists, on every hover frame.
            try {
              var nth = nthOfTypeIndex(current);
              if (nth > 0) selector += ':nth-of-type(' + nth + ')';
            } catch (e) {
              // nth-of-type calculation failed - use selector without it
            }

            path.unshift(selector);

            // Move to parent
            try {
              if (current.parentNode && current.parentNode.nodeType === ELEMENT_NODE) {
                current = current.parentNode;
              } else {
                reachedRoot = true;
                break;
              }
            } catch (e) {
              break;
            }

            depth++;
          } catch (e) {
            logError('selector_path_iteration_failed', e);
            break;
          }
        }

        var selectorPath = path.join(' > ');
        // A path cut short of the root is relative: it can match other
        // elements, or none. Keep it only if it still names this element
        // alone.
        if (!reachedRoot) {
          try {
            var hits = hasQuerySelector ? document.querySelectorAll(selectorPath) : [];
            if (hits.length !== 1 || hits[0] !== element) {
              logError('generateSelector_incomplete', new Error('ancestor walk stopped after ' + depth + ' levels'));
              return '';
            }
          } catch (e) {
            logError('generateSelector_incomplete', e);
            return '';
          }
        }
        return selectorPath;

      } catch (e) {
        logError('generateSelector_failed', e);
        return '';
      }
    }

    // Safe getComputedStyle wrapper
    function safeGetComputed(element, properties) {
      if (!element || !(element instanceof HTMLElement)) {
        return { error: 'Invalid element' };
      }

      if (!hasGetComputedStyle) {
        return { error: 'getComputedStyle not supported' };
      }

      try {
        var computed = window.getComputedStyle(element);
        if (!computed) {
          return { error: 'getComputedStyle returned null' };
        }

        var result = {};

        if (properties && Array.isArray(properties)) {
          // Get specific properties
          for (var i = 0; i < properties.length; i++) {
            try {
              var prop = properties[i];
              if (typeof prop === 'string') {
                var value = null;
                try {
                  value = computed.getPropertyValue(prop);
                } catch (e) {
                  // getPropertyValue failed, try direct access
                  try {
                    value = computed[prop];
                  } catch (e2) {
                    value = null;
                  }
                }
                result[prop] = value || '';
              }
            } catch (e) {
              // Property access failed - skip
            }
          }
        } else {
          // Get all common properties
          var commonProps = [
            'display', 'position', 'zIndex', 'opacity', 'visibility',
            'width', 'height', 'top', 'left', 'right', 'bottom',
            'margin', 'padding', 'border', 'backgroundColor', 'color'
          ];

          for (var j = 0; j < commonProps.length; j++) {
            try {
              var key = commonProps[j];
              result[key] = computed[key] || '';
            } catch (e) {
              result[key] = '';
            }
          }
        }

        return result;

      } catch (e) {
        logError('safeGetComputed_failed', e);
        return { error: e.message || 'getComputedStyle failed' };
      }
    }

    // Parse CSS value to number (strips 'px', 'em', etc)
    function parseValue(value) {
      try {
        if (typeof value === 'number') return value;
        if (typeof value !== 'string') return 0;

        var parsed = parseFloat(value);
        return isNaN(parsed) ? 0 : parsed;
      } catch (e) {
        return 0;
      }
    }

    // Get element's bounding box
    function getRect(element) {
      if (!element || !(element instanceof HTMLElement)) return null;

      try {
        if (typeof element.getBoundingClientRect !== 'function') {
          return null;
        }

        var rect = element.getBoundingClientRect();

        // Validate rect has expected properties
        if (rect && typeof rect.top === 'number' && typeof rect.left === 'number') {
          return rect;
        }

        return null;
      } catch (e) {
        logError('getRect_failed', e);
        return null;
      }
    }

    // Check if element is in viewport
    function isElementInViewport(element) {
      try {
        var rect = getRect(element);
        if (!rect) return false;

        var windowHeight = 0;
        var windowWidth = 0;

        try {
          windowHeight = window.innerHeight || document.documentElement.clientHeight || 0;
          windowWidth = window.innerWidth || document.documentElement.clientWidth || 0;
        } catch (e) {
          return false;
        }

        return (
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= windowHeight &&
          rect.right <= windowWidth
        );

      } catch (e) {
        logError('isElementInViewport_failed', e);
        return false;
      }
    }

    // Find stacking context parent
    // isFlexOrGridItem reports whether the element's parent is a flex/grid
    // container — those children honor z-index without position:relative, a
    // case the naive "position !== static" check silently misses.
    function isFlexOrGridItem(el) {
      try {
        var p = el && el.parentElement;
        if (!p) return false;
        var d = window.getComputedStyle(p).display || '';
        return d.indexOf('flex') !== -1 || d.indexOf('grid') !== -1;
      } catch (e) {
        return false;
      }
    }

    // stackingContextTriggers returns every CSS condition on `computed` that
    // creates a NEW stacking context, each as {property, value}. Empty array
    // means the element creates no context. This is the canonical, complete
    // list (the spec's set) — reused by getStacking, findStackingContexts,
    // and getStackingChain so all three agree. The decisive datum for the
    // "z-index does nothing" bug is WHICH property created the offending
    // context, so we return the property+value, never a bare boolean.
    function stackingContextTriggers(computed, flexOrGridChild) {
      var t = [];
      if (!computed) return t;
      try {
        var pos = computed.position;
        var z = computed.zIndex;
        if ((pos === 'absolute' || pos === 'relative') && z !== 'auto') {
          t.push({ property: 'z-index', value: z + ' (position:' + pos + ')' });
        }
        if (pos === 'fixed' || pos === 'sticky') {
          t.push({ property: 'position', value: pos });
        }
        if (flexOrGridChild && z !== 'auto') {
          t.push({ property: 'z-index', value: z + ' (flex/grid child)' });
        }
        if (parseFloat(computed.opacity || '1') < 1) {
          t.push({ property: 'opacity', value: computed.opacity });
        }
        if (computed.transform && computed.transform !== 'none') {
          t.push({ property: 'transform', value: computed.transform });
        }
        if (computed.filter && computed.filter !== 'none') {
          t.push({ property: 'filter', value: computed.filter });
        }
        if (computed.backdropFilter && computed.backdropFilter !== 'none') {
          t.push({ property: 'backdrop-filter', value: computed.backdropFilter });
        }
        if (computed.perspective && computed.perspective !== 'none') {
          t.push({ property: 'perspective', value: computed.perspective });
        }
        if (computed.clipPath && computed.clipPath !== 'none') {
          t.push({ property: 'clip-path', value: computed.clipPath });
        }
        if (computed.mask && computed.mask !== 'none' && computed.mask !== '') {
          t.push({ property: 'mask', value: computed.mask });
        }
        if (computed.mixBlendMode && computed.mixBlendMode !== 'normal') {
          t.push({ property: 'mix-blend-mode', value: computed.mixBlendMode });
        }
        if (computed.isolation === 'isolate') {
          t.push({ property: 'isolation', value: 'isolate' });
        }
        var wc = computed.willChange;
        if (wc && wc !== 'auto' &&
            /transform|opacity|filter|perspective|clip-path|mask|isolation|mix-blend-mode|z-index/.test(wc)) {
          t.push({ property: 'will-change', value: wc });
        }
        var contain = computed.contain;
        if (contain && /(^|\s)(layout|paint|strict|content)(\s|$)/.test(contain)) {
          t.push({ property: 'contain', value: contain });
        }
      } catch (e) {
        // defensive — partial trigger list better than none
      }
      return t;
    }

    // containingBlockTrap returns the CSS property on `computed` that makes an
    // ancestor the containing block for position:fixed descendants (so the
    // "fixed" element scrolls/positions relative to that ancestor instead of
    // the viewport), or null. This is the invisible-in-source cause behind
    // "my fixed header scrolls away" — a distant ancestor's transform.
    function containingBlockTrap(computed) {
      if (!computed) return null;
      try {
        if (computed.transform && computed.transform !== 'none') {
          return { property: 'transform', value: computed.transform };
        }
        if (computed.perspective && computed.perspective !== 'none') {
          return { property: 'perspective', value: computed.perspective };
        }
        if (computed.filter && computed.filter !== 'none') {
          return { property: 'filter', value: computed.filter };
        }
        if (computed.backdropFilter && computed.backdropFilter !== 'none') {
          return { property: 'backdrop-filter', value: computed.backdropFilter };
        }
        var wc = computed.willChange;
        if (wc && /transform|perspective|filter/.test(wc)) {
          return { property: 'will-change', value: wc };
        }
        var contain = computed.contain;
        if (contain && /(^|\s)(layout|paint|strict|content)(\s|$)/.test(contain)) {
          return { property: 'contain', value: contain };
        }
      } catch (e) {
        // defensive
      }
      return null;
    }

    function getStackingContext(element) {
      if (!element || element === document.documentElement) return null;
      if (!hasGetComputedStyle) return null;

      try {
        var parent = element.parentElement;
        var depth = 0;

        while (parent && parent !== document.documentElement) {
          if (depth >= MAX_ANCESTOR_WALK) {
            // Unknown, not the root: the walk did not reach it.
            logError('getStackingContext_incomplete', new Error('ancestor walk stopped after ' + depth + ' levels'));
            return null;
          }
          try {
            var computed = window.getComputedStyle(parent);
            if (!computed) return null;

            if (stackingContextTriggers(computed, isFlexOrGridItem(parent)).length > 0) {
              return parent;
            }

            parent = parent.parentElement;
            depth++;

          } catch (e) {
            logError('stacking_context_iteration_failed', e);
            return null;
          }
        }

        return document.documentElement;

      } catch (e) {
        logError('getStackingContext_failed', e);
        return null;
      }
    }

    // getStackingChain walks ancestors and returns the full ladder of stacking
    // contexts above `element`, each {selector, triggers:[{property,value}]}.
    // The first entry is the nearest stacking root (the one z-index is
    // resolved against); the last is the viewport root. This is what lets an
    // agent see that a child's z-index:9999 is meaningless because its root is
    // a sibling-of-the-thing-it-wants-to-cover.
    function getStackingChain(element) {
      var chain = [];
      if (!element) return chain;
      try {
        var parent = element.parentElement;
        var depth = 0;
        while (parent && parent !== document.documentElement) {
          if (depth >= MAX_ANCESTOR_WALK) {
            // The chain above here is unknown; do not end it with :root as
            // if it were complete.
            chain.push({ selector: null, truncated: true, triggers: [{ property: 'unknown', value: 'ancestor walk stopped after ' + depth + ' levels' }] });
            return chain;
          }
          try {
            var computed = window.getComputedStyle(parent);
            var triggers = stackingContextTriggers(computed, isFlexOrGridItem(parent));
            if (triggers.length > 0) {
              chain.push({ selector: generateSelector(parent), triggers: triggers });
            }
          } catch (e) {
            // skip this ancestor
          }
          parent = parent.parentElement;
          depth++;
        }
        chain.push({ selector: ':root', triggers: [{ property: 'root', value: 'initial containing block' }] });
      } catch (e) {
        logError('getStackingChain_failed', e);
      }
      return chain;
    }

    // Check if element is part of agnt/devtool UI (should be excluded from audits/tracking)
    // Matches: #__devtool-*, .__devtool*, [id^="__devtool"], or any element inside these
    function isDevtoolElement(element) {
      if (!element) return false;

      try {
        // Check if element or any ancestor matches devtool patterns
        var current = element;
        var depth = 0;

        while (current && current.nodeType === ELEMENT_NODE) {
          if (depth >= MAX_ANCESTOR_WALK) {
            // Not every ancestor was checked, so the answer is unknown.
            // false keeps the element in audits: wrongly auditing agnt's UI
            // is the lesser error than silently hiding a page element.
            logError('isDevtoolElement_incomplete', new Error('ancestor walk stopped after ' + depth + ' levels'));
            return false;
          }
          try {
            // Check ID prefix
            if (current.id && typeof current.id === 'string') {
              if (current.id.indexOf('__devtool') === 0) return true;
            }

            // Check class list for __devtool prefix
            if (current.classList) {
              for (var i = 0; i < current.classList.length; i++) {
                if (current.classList[i].indexOf('__devtool') === 0) return true;
              }
            }

            // Check for data attribute marker
            if (current.hasAttribute && current.hasAttribute('data-devtool-ui')) {
              return true;
            }
          } catch (e) {
            // Skip this element on error
          }

          current = current.parentElement;
          depth++;
        }
      } catch (e) {
        logError('isDevtoolElement_failed', e);
      }

      return false;
    }

    // Password values in serialised markup. A page that mirrors what is typed
    // into a password field's value attribute (React's controlled inputs do)
    // puts the password into every outerHTML of that field or an ancestor.
    // Markup and attribute maps that leave the page go through the helpers
    // below, which put '[redacted]' in its place.
    var REDACTED_PASSWORD = '[redacted]';

    // Inputs that have been type="password". A "show password" button switches
    // the field to type="text"; what is in it is still the password.
    var passwordInputs = new WeakSet();
    var typeSwitches = null;
    function noteTypeSwitches(records) {
      records.forEach(function(r) {
        if (String(r.oldValue || '').toLowerCase() === 'password') passwordInputs.add(r.target);
      });
    }
    try {
      typeSwitches = new MutationObserver(noteTypeSwitches);
      typeSwitches.observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
    } catch (e) {
      logError('password_type_observer_failed', e);
    }

    // isPasswordInput reports whether el is a password field: an <input> whose
    // type is, or in this document has been, "password", or that is marked for
    // password managers (a "show password" button can also put another input in
    // the field's place).
    function isPasswordInput(el) {
      try {
        if (!el || !el.tagName || String(el.tagName).toLowerCase() !== 'input') return false;
        if (String(el.type || el.getAttribute('type') || '').toLowerCase() === 'password' ||
            /\b(?:current|new)-password\b/i.test(el.getAttribute('autocomplete') || '')) {
          passwordInputs.add(el);
          return true;
        }
        // A switch made in this same task is not delivered yet.
        if (typeSwitches) noteTypeSwitches(typeSwitches.takeRecords());
        return passwordInputs.has(el);
      } catch (e) {
        return true; // unknown: redact rather than risk recording the text
      }
    }

    // inputsWithin lists root and every input below it. A deep clone lists its
    // counterparts at the same positions.
    function inputsWithin(root) {
      return [root].concat(Array.prototype.slice.call(root.querySelectorAll('input')));
    }

    function hasPasswordValue(el) {
      return isPasswordInput(el) && !!el.getAttribute('value');
    }

    // redactPasswordValueAttrs rewrites the password values in clone, an
    // untouched deep clone of the live element original. Which inputs are
    // password fields is read from original: a clone does not know that a
    // field shown as text was one. The clone's own fields are checked too, in
    // case a custom element changed it while it was made.
    function redactPasswordValueAttrs(clone, original) {
      var originals = inputsWithin(original);
      inputsWithin(clone).forEach(function(el, i) {
        if (el.getAttribute('value') && (isPasswordInput(el) || (originals[i] && isPasswordInput(originals[i])))) {
          el.setAttribute('value', REDACTED_PASSWORD);
        }
      });
    }

    // passwordSafe is el itself when it holds no password value, else a
    // redacted copy. The copy belongs to an inert document: cloning into the
    // page's own would run custom element constructors and load images.
    function passwordSafe(el) {
      if (!inputsWithin(el).some(hasPasswordValue)) return el;
      var copy = el.ownerDocument.implementation.createHTMLDocument('').importNode(el, true);
      redactPasswordValueAttrs(copy, el);
      // Scripting is off in the copy's document, where a noscript's text would
      // be serialised escaped. Parsed, it is the markup the page has.
      Array.prototype.forEach.call(copy.querySelectorAll('noscript'), function(n) {
        n.innerHTML = n.textContent;
        redactPasswordValueAttrs(n, n);
      });
      return copy;
    }

    // restorePasswordValues undoes the redaction in markup that goes back into
    // the page: each redacted password input in copy gets the value of live's
    // input of the same name, else of the one at the same position.
    function restorePasswordValues(copy, live) {
      // A field shown as text counts where its value was redacted: in copy
      // that is all that tells it from an ordinary one.
      function counts(el) { return el.type === 'password' || hasPasswordValue(el); }
      var from = Array.prototype.filter.call(live.querySelectorAll('input'), counts);
      Array.prototype.filter.call(copy.querySelectorAll('input'), function(el) {
        return counts(el) || el.getAttribute('value') === REDACTED_PASSWORD;
      }).forEach(function(el, i) {
        if (el.getAttribute('value') !== REDACTED_PASSWORD) return;
        var name = el.getAttribute('name');
        var source = (name && from.filter(function(f) { return f.getAttribute('name') === name; })[0]) || from[i];
        el.setAttribute('value', (source && source.getAttribute('value')) || '');
        passwordInputs.add(el); // it may be shown as text
      });
    }

    function passwordSafeOuterHTML(el) {
      return passwordSafe(el).outerHTML || '';
    }

    function passwordSafeInnerHTML(el) {
      return passwordSafe(el).innerHTML || '';
    }

    // exportAttrValue is the value of el's attribute attr as it may leave the
    // page, for attribute maps built from el.attributes.
    function exportAttrValue(el, attr) {
      return attr.name === 'value' && attr.value && isPasswordInput(el) ? REDACTED_PASSWORD : attr.value;
    }

    // passwordSafeValue is a JSON copy of data the page holds about el (a
    // component's props) without the passwords it can recognise: anything
    // named like one (password, confirmPassword), the value of an object that
    // describes a password field, and what is in the page's password fields
    // now (inside longer text only from 4 characters on). Throws when data has
    // no JSON form.
    var PASSWORD_KEY = /^(?:pwd|passphrase|.*passw(?:or)?d)$/i;
    function passwordSafeValue(data, el) {
      var typed = [];
      Array.prototype.forEach.call(document.querySelectorAll('input'), function(input) {
        if (isPasswordInput(input)) typed.push(input.value, input.getAttribute('value'));
      });
      typed = typed.filter(Boolean);
      var ownField = isPasswordInput(el);
      var json = JSON.stringify(data, function(key, val) {
        if ((typeof val !== 'string' && typeof val !== 'number') || val === '') return val;
        var describesField = (key === 'value' || key === 'defaultValue') &&
          (String(this.type).toLowerCase() === 'password' || (ownField && this === data));
        if (describesField || PASSWORD_KEY.test(key) || typed.indexOf(String(val)) !== -1) return REDACTED_PASSWORD;
        return typed.reduce(function(out, text) {
          return typeof out === 'string' && text.length >= 4 ? out.split(text).join(REDACTED_PASSWORD) : out;
        }, val);
      });
      return json === undefined ? undefined : JSON.parse(json);
    }

    // generateXPath names an element by its id, or by its path from the root.
    // Inspect, Design and the resize handles all send it to the agent.
    function generateXPath(element) {
      if (element.id) {
        return '//*[@id="' + element.id + '"]';
      }

      var path = '';
      var node = element;

      while (node && node.nodeType === Node.ELEMENT_NODE) {
        var index = 0;
        var sibling = node.previousSibling;

        while (sibling) {
          if (sibling.nodeType === Node.ELEMENT_NODE && sibling.nodeName === node.nodeName) {
            index++;
          }
          sibling = sibling.previousSibling;
        }

        var tagName = node.nodeName.toLowerCase();
        var pathIndex = index > 0 ? '[' + (index + 1) + ']' : '';
        path = '/' + tagName + pathIndex + path;

        node = node.parentNode;
      }

      return path;
    }

    // Export utilities with existence check
    try {
      if (!window.__devtool_utils) {
        window.__devtool_utils = {
          resolveElement: resolveElement,
          generateSelector: generateSelector,
          generateXPath: generateXPath,
          replaySelector: replaySelector,
          resolveReplaySelector: resolveReplaySelector,
          isGeneratedId: isGeneratedId,
          safeGetComputed: safeGetComputed,
          parseValue: parseValue,
          getRect: getRect,
          isElementInViewport: isElementInViewport,
          getStackingContext: getStackingContext,
          getStackingChain: getStackingChain,
          stackingContextTriggers: stackingContextTriggers,
          containingBlockTrap: containingBlockTrap,
          isFlexOrGridItem: isFlexOrGridItem,
          isDevtoolElement: isDevtoolElement,
          isPasswordInput: isPasswordInput,
          redactPasswordValueAttrs: redactPasswordValueAttrs,
          passwordSafeOuterHTML: passwordSafeOuterHTML,
          passwordSafeInnerHTML: passwordSafeInnerHTML,
          restorePasswordValues: restorePasswordValues,
          exportAttrValue: exportAttrValue,
          passwordSafeValue: passwordSafeValue
        };
      }
    } catch (e) {
      console.error('[DevTool][Utils] Failed to export:', e);
    }

  } catch (e) {
    // Top-level failure
    console.error('[DevTool][Utils] Module initialization failed:', e);
  }
})();
