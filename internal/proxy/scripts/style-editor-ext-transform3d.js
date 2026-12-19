// Geometry and on-page controls, loaded only for the transform editor.
window.__devtool_style_editor_ext_register('transform3d', function(host) {
  'use strict';
  var axes = ['X', 'Y', 'Z'];
  var degrees = 180 / Math.PI;
  function clean(n) { return Number(n.toFixed(10)); }
  function magnitude(v) { return Math.hypot(v[0], v[1], v[2]); }
  function dot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
  function cross(a, b) {
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  }
  function unit(v) {
    var length = magnitude(v);
    return v.map(function(n) { return n / length; });
  }

  // CSS matrices are column-major. Factor the affine part into translation,
  // Z/Y/X rotations, XY shear and signed scale. This is only a candidate:
  // the caller probes the complete list against the original computed value.
  function decompose(raw) {
    var flat = /^matrix\(/i.test(raw);
    var values = raw.slice(raw.indexOf('(') + 1, -1).split(',');
    var m = values.map(Number);
    if (m.length !== (flat ? 6 : 16) || !m.every(isFinite) ||
        values.some(function(v) { return !v.trim(); })) return { error: 'Expected a numeric matrix.' };
    if (flat) m = [m[0],m[1],0,0, m[2],m[3],0,0, 0,0,1,0, m[4],m[5],0,1];
    var out = [];
    if (m[3] || m[7] || m[15] !== 1 || m[11] > 0) return { error: 'Cannot isolate this projection.' };
    if (m[11]) out.push('perspective(' + (-1/m[11]) + 'px)');
    var x = m.slice(0,3), y = m.slice(4,7), z = m.slice(8,11);
    var sx = magnitude(x);
    x = unit(x);
    var shear = dot(x,y);
    y = y.map(function(n,i) { return n - shear*x[i]; });
    var sy = magnitude(y);
    y = unit(y);
    var normal = cross(x,y), sz = dot(normal,z);
    if (!sx || !sy || !sz) return { error: 'Cannot separate the axes of a singular matrix.' };
    if (Math.abs(dot(x,z)) > 1e-10 || Math.abs(dot(y,z)) > 1e-10) return { error: 'Cannot represent Z shear exactly.' };
    var t = m.slice(12,15);
    if (t.some(Boolean)) out.push((flat ? 'translate(' : 'translate3d(') +
      t.slice(0, flat ? 2 : 3).join('px, ') + 'px)');
    var horizontal = Math.hypot(x[0],x[1]);
    var angles = [horizontal ? Math.atan2(y[2], normal[2]) : 0,
      Math.atan2(-x[2], horizontal), horizontal ? Math.atan2(x[1],x[0]) : Math.atan2(-y[0],y[1])];
    [2,1,0].forEach(function(i) {
      var a = clean(angles[i]*degrees);
      if (a) out.push('rotate' + (flat ? '' : axes[i]) + '(' + a + 'deg)');
    });
    if (shear) out.push('skewX(' + clean(Math.atan(shear/sy)*degrees) + 'deg)');
    if (sx !== 1 || sy !== 1 || sz !== 1 || !out.length) {
      out.push((flat ? 'scale(' : 'scale3d(') + [sx,sy,sz].slice(0, flat ? 2 : 3).join(', ') + ')');
    }
    return { css: out.join(' ') };
  }

  // Compose a different axis with the authored individual rotate using
  // quaternion multiplication. A same-axis edit keeps the authored unit.
  function rotation(raw, axis, individual) {
    var tokens = raw && raw !== 'none' ? raw.trim().split(/\s+/) : ['0deg'];
    var index = /(?:deg|grad|rad|turn)$/i.test(tokens[0]) ? 0 : tokens.length - 1;
    var angle = /^([+-]?(?:\d*\.)?\d+)(deg|grad|rad|turn)?$/i.exec(tokens.splice(index,1)[0]);
    if (tokens.length > 1 && tokens.length !== 3 || !angle || (!angle[2] && +angle[1])) return null;
    var unitName = angle[2] || 'deg', turn = host.ui.turns[unitName.toLowerCase()];
    var start = +angle[1]*360/turn;
    var basis = function(a) { return axes.map(function(v) { return v === a ? 1 : 0; }); };
    if (tokens.length && !individual) return null;
    var v = tokens.length === 3 ? tokens.map(Number) : basis(tokens.length ? tokens[0].toUpperCase() : individual ? 'Z' : axis);
    if (!magnitude(v) || !v.every(isFinite)) return null;
    v = unit(v);
    var w = basis(axis), same = dot(v,w) === 1;
    return function(delta, snap) {
      if (same || !start) {
        var end = start + delta;
        if (snap) end = Math.round(end/15)*15;
        var prefix = individual && (axis !== 'Z' || tokens.length) ? axis.toLowerCase() + ' ' : '';
        return prefix + clean(end*turn/360) + unitName;
      }
      if (snap) delta = Math.round(delta/15)*15;
      var a = start/degrees/2, b = delta/degrees/2;
      var vector = cross(w,v).map(function(n,i) {
        return n*Math.sin(a)*Math.sin(b) + v[i]*Math.sin(a)*Math.cos(b) + w[i]*Math.cos(a)*Math.sin(b);
      });
      var scalar = Math.cos(a)*Math.cos(b) - dot(w,v)*Math.sin(a)*Math.sin(b);
      if (!magnitude(vector)) return '0deg';
      return unit(vector).join(' ') + ' ' + clean(2*degrees*Math.atan2(magnitude(vector),scalar)) + 'deg';
    };
  }

  function gizmo(el, begin) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('data-rotation-gizmo', '');
    svg.style.cssText = 'position:fixed;width:184px;height:184px;pointer-events:none;overflow:visible;z-index:' + host.SE_Z.annotation;
    svg.setAttribute('viewBox', '0 0 184 184');
    var cx, cy, stop;
    function place() {
      if (stop) return;
      var r = host.visualTarget(el).getBoundingClientRect();
      cx = r.left + r.width/2;
      cy = r.top + r.height/2;
      var half = Math.max(44, Math.min(76, Math.min(r.width, r.height) * 0.45)) * 92 / 82;
      svg.style.width = svg.style.height = (2 * half) + 'px';
      svg.style.left = (cx-half) + 'px';
      svg.style.top = (cy-half) + 'px';
    }
    function shape(tag, attrs) {
      var node = svg.appendChild(document.createElementNS(svg.namespaceURI, tag));
      Object.keys(attrs).forEach(function(k) { node.setAttribute(k, attrs[k]); });
      return node;
    }
    axes.forEach(function(axis,i) {
      var color = ['#db3355','#00865f','#2563eb'][i];
      var rx = [62,29,82][i], ry = [29,62,82][i];
      shape('ellipse', { cx:92, cy:92, rx:rx, ry:ry, stroke:'white', 'stroke-width':7, 'vector-effect':'non-scaling-stroke', fill:'none' });
      var ring = shape('ellipse', { cx:92, cy:92, rx:rx, ry:ry, stroke:color, 'stroke-width':3, fill:'none' });
      ring.setAttribute('vector-effect', 'non-scaling-stroke');
      var hit = shape('ellipse', { cx:92, cy:92, rx:rx, ry:ry, stroke:'transparent', 'stroke-width':24, fill:'none' });
      hit.setAttribute('data-rotation-ring', axis);
      var x = 92 + (i === 1 ? rx : 0), y = 92 + (i === 1 ? 0 : i === 0 ? -ry : ry);
      var grip = shape('circle', { cx:x, cy:y, r:12, fill:color, stroke:'white', 'stroke-width':2, 'vector-effect':'non-scaling-stroke' });
      grip.setAttribute('data-rotation-grip', axis);
      var label = shape('text', { x:x, y:y+4, 'text-anchor':'middle', fill:'white' });
      label.style.font = 'bold 12px system-ui';
      label.textContent = axis;
      hit.style.pointerEvents = 'stroke';
      grip.style.pointerEvents = 'all';
      hit.style.cssText += ';touch-action:none;cursor:grab';
      grip.style.cssText += ';touch-action:none;cursor:grab';
      hit.onpointerdown = grip.onpointerdown = function(e) {
        if (stop || e.button !== 0) return;
        e.preventDefault();
        if (this.setPointerCapture && e.pointerId !== undefined) this.setPointerCapture(e.pointerId);
        e.stopPropagation();
        var apply = begin(axis, cancel);
        if (!apply) return;
        var strip = host.dragStrip(host.visualTarget(el), 'rotate' + axis, cancel);
        strip.value.dataset.rotationAngle = '';
        ring.setAttribute('stroke-width', 5);
        function angle(ev) { return Math.atan2((ev.clientY-cy)/ry, (ev.clientX-cx)/rx)*degrees; }
        var last = angle(e), delta = 0;
        function update(ev) {
          if (ev.pointerId !== e.pointerId) return;
          ev.stopPropagation();
          var a = angle(ev);
          delta += (a-last+540)%360-180;
          last = a;
          var live = ev.type === 'pointermove';
          if (!live) stop();
          var value = apply(delta, ev.shiftKey, live);
          if (live && value) {
            var turn = /^([+-]?[\d.]+)(deg|rad|grad|turn)$/i.exec(value.replace(/^[xyz] /i, ''));
            strip.update(turn ? 'rotate' + axis + ': ' + clean(+turn[1] * 360 / host.ui.turns[turn[2].toLowerCase()]) + '°' :
              'rotate: ' + value);
          }
          if (!live) place();
        }
        function cancel() {
          if (!stop) return;
          stop();
          apply(0, false, false);
        }
        stop = function() {
          strip.end();
          stop = null;
          ring.setAttribute('stroke-width', 3);
          document.removeEventListener('pointermove', update, true);
          document.removeEventListener('pointerup', update, true);
          document.removeEventListener('pointercancel', cancel, true);
          window.removeEventListener('blur', cancel);
        };
        document.addEventListener('pointermove', update, true);
        document.addEventListener('pointerup', update, true);
        document.addEventListener('pointercancel', cancel, true);
        window.addEventListener('blur', cancel);
      };
    });
    (host.overlayRoot || (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body)).appendChild(svg);
    var restoreHandles = host.claimHandles(el);
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return { node:svg, place:place, close:function() {
      if (stop) stop();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      restoreHandles();
      svg.remove();
    } };
  }

  // A positioned ancestor captures absolute boxes only. A transform or
  // layout/paint containment also captures fixed boxes. Stop at either
  // boundary independently, counting the boundary element itself first.
  function confirmPerspective(parent) {
    var fixed = 0, absolute = 0, unknown = false;
    function visit(node, abs) {
      var cs = getComputedStyle(node);
      if (cs.display === 'none' || node.id === '__devtool-root') return;
      if (cs.display !== 'contents') {
        if (node !== parent) {
          if (cs.position === 'fixed') fixed++;
          if (abs && cs.position === 'absolute') absolute++;
        }
        if (cs.position && cs.position !== 'static') abs = false;
        if (['transform','rotate','scale','translate','perspective','filter','backdrop-filter'].some(function(p) {
          var value = cs.getPropertyValue(p);
          return value && value !== 'none';
        }) || /\b(layout|paint|strict|content)\b/.test(cs.contain) ||
          /\b(transform|rotate|scale|translate|perspective|filter|contain)\b/.test(cs.willChange) ||
          cs.contentVisibility === 'auto' || cs.transformStyle === 'preserve-3d') return;
      }
      if (node.shadowRoot) unknown = true;
      Array.prototype.forEach.call(node.children, function(child) { visit(child, abs); });
    }
    visit(parent, true);
    // No native dialog: the caller asks in the panel. A count of zero
    // needs no confirmation; unknown (a shadow root) is refused.
    if (unknown) return { refused: 'Cannot verify positioned descendants across a shadow root.' };
    var count = fixed + absolute;
    return { count: count, text: count ? count + ' positioned descendant' + (count === 1 ? '' : 's') +
      ' would change containing block (' + fixed + ' fixed, ' + absolute + ' absolute)' : '' };
  }

  function note(el, change, ledgerFor) {
    var p = change.property, value = change.current;
    if (!el || !el.parentElement || !value) return '';
    if (/^perspective(-origin)?$/.test(p)) return p + ' on ' + host.safeGenerateSelector(el) + ' applies to its children';
    if (!(
      (p === 'transform' && /(?:perspective|rotate[xyz]|(?:matrix|rotate|translate|scale)3d|translateZ|scaleZ)\(/i.test(value)) ||
      (p === 'rotate' && /\s/.test(value)) ||
      (/^(translate|scale|transform-origin)$/.test(p) && (host.groups(host.css.tokenize(value || '')) || []).length === 3) ||
      /^(transform-style|backface-visibility)$/.test(p))) return '';
    var parent = el.parentElement, selector = host.safeGenerateSelector(parent);
    var ledger = ledgerFor(parent, false);
    var perspective = ledger && ledger.changes.filter(function(c) {
      return c.property === 'perspective' && c.scope === 'inline';
    })[0];
    var actual = getComputedStyle(parent).getPropertyValue('perspective') || 'none';
    if (perspective && perspective.current !== 'none' && (!perspective.original || perspective.original === 'none')) {
      return 'parent ' + selector + ' has no perspective; added perspective: ' + perspective.current + ' on ' + selector;
    }
    return 'parent ' + selector + (actual === 'none' ? ' has no perspective' : ' has perspective: ' + actual);
  }
  return { confirmPerspective:confirmPerspective, decompose:decompose, rotation:rotation, gizmo:gizmo, note:note };
});
