// Basic shapes use authored dimensions throughout. Only the overlay uses pixels.
window.__devtool_style_editor_ext_register('clip', function(host) {
  'use strict';
  var ui = host.ui;
  var boxes = ['border-box', 'padding-box', 'content-box', 'margin-box', 'fill-box', 'stroke-box', 'view-box'];
  var mask = {
    check: checkSelection,
    types: ['Linear', 'Radial'],
    hint: 'In alpha mode, opaque stops reveal the element and transparent stops hide it.',
    notice: 'Read-only mask. Use URL, linear or radial gradient layers.',
    parse: function(text) {
      var image = host.css.parseBackgroundImage(text);
      return image && image.layers.every(function(l) {
        return l.kind === 'url' || l.kind === 'gradient' && /^(linear|radial)$/.test(l.type);
      }) ? image : null;
    },
    alphaField: function(parent, color, change) {
      // Do not flatten tokens or colour spaces we cannot represent.
      var rgba = host.parseColor(color);
      if (!rgba || /^hsla?\(/i.test(color)) return;
      var initial = Math.round(rgba.a * 1000) / 10;
      parent.appendChild(ui.caption('Alpha'));
      var wrap = parent.appendChild(ui.sliderField({
        label: 'Stop alpha', value: initial, min: 0, max: 100, step: 0.1, unit: '%'
      }));
      wrap.style.flex = 'none';
      var field = wrap.field.input;
      function apply() {
        var n = Number(field.value);
        if (!field.value || !isFinite(n) || n < 0 || n > 100) {
          field.value = initial;
          field.setCustomValidity('Enter an alpha between 0 and 100.');
          field.reportValidity();
          return;
        }
        if (n !== initial) change(host.formatColor(rgba.r, rgba.g, rgba.b, n / 100));
      }
      field.oninput = function() { field.setCustomValidity(''); };
      field.onkeydown = function(e) { if (e.key === 'Enter') field.blur(); };
      field.onchange = wrap.slider.onchange = apply;
    },
    create: function() {
      return mask.parse('linear-gradient(180deg, white, transparent)').layers[0];
    }
  };

  var defaults = { size:'auto', position:'0% 0%', repeat:'repeat', mode:'match-source', composite:'add', origin:'border-box', clip:'border-box' };
  function localImage(url) {
    try {
      var u = new URL(url,document.baseURI);
      return /^data:image\//i.test(u.href) || (/^https?:$/.test(u.protocol) &&
        u.origin === location.origin && !u.username && !u.password) ? u.href : '';
    } catch (e) { return ''; }
  }
  function listFor(key) {
    return (host.readValue(host.selectedElement(),'mask-'+key) || defaults[key]).split(/\s*,\s*/);
  }
  // CSS repeats shorter lists. Remember the expanded values with each layer
  // (including disabled layers), but only write lists whose meaning changed.
  mask.load = function(layers) {
    var active = layers.filter(function(l) { return !l.off; });
    active.forEach(function(l,i) { l.settings = {}; l.settings.index = i; });
    Object.keys(defaults).forEach(function(key) {
      var list = listFor(key);
      active.forEach(function(l,i) { l.settings[key] = list[i%list.length]; });
    });
    return layers;
  };
  mask.edits = function(layers) {
    var active = layers.filter(function(l) { return !l.off; }), edits = [], error;
    Object.keys(defaults).forEach(function(key) {
      var list = listFor(key), name = 'mask-'+key;
      var values = active.map(function(l,i) { return l.settings ? l.settings[key] : list[i%list.length]; });
      var changed = values.some(function(v,i) { return v !== list[i%list.length]; });
      var moved = active.some(function(l,i) { return l.settings && l.settings.index !== i; });
      if (!changed && !moved) return;
      if (list.some(function(v) { return /[()]|^(inherit|initial|unset|revert|revert-layer)$/.test(v); })) {
        error = 'Cannot reorder unresolved '+name+' values.';
        return;
      }
      if (!changed) return;
      var out = values.concat(list.slice(values.length)).join(', ');
      var options = {
        parse:function(v) { return v; },
        equals:function(a,b) {
          function canonicalList(s) {
            return s.split(/\s*,\s*/).map(function(v) {
              var style = document.createElement('div').style;
              style.setProperty(name,v);
              return style.getPropertyValue(name);
            }).join(', ');
          }
          return canonicalList(a) === canonicalList(b);
        },
        rejectNotice:'The browser rejected '+name+'.'
      };
      // A CSS-wide initial value can compute to the current value.
      options.pickSentinel = function(v) {
        var alternate = {size:'cover', position:'50% 50%', repeat:'no-repeat', mode:'alpha',
          composite:'exclude', origin:'content-box', clip:'content-box'}[key];
        return v.split(',')[0] === alternate ? defaults[key] : alternate;
      };
      var checked = checkSelection(name,out,out,options);
      if (!checked.ok) error = checked.notice;
      edits.push({property:name,value:out});
    });
    if (edits.length && !host.canGroupMask()) error = 'Edit parallel mask lists on a single element outside a shared rule or frame.';
    return { edits:edits, error:error };
  };
  mask.imageLabel = function(url) {
    var src = localImage(url);
    if (!src) return 'Image';
    var parsed = new URL(src);
    if (parsed.protocol !== 'data:') {
      var name = parsed.pathname.split('/').pop();
      return name ? 'Image · ' + name : 'Image';
    }
    var data = /^data:image\/([\w.+-]+)(?:;[^,]*)?,/i.exec(src);
    if (!data) return 'Image';
    var label = 'Image · ' + data[1].toUpperCase().replace(/^SVG\+XML$/, 'SVG');
    try {
      var payload = decodeURIComponent(src.slice(data[0].length).split('#')[0]);
      var bytes = /;base64,$/i.test(data[0]) ? atob(payload).length : new Blob([payload]).size;
      return label + ' ' + (bytes < 1024 ? bytes + ' B' : Number((bytes / 1024).toFixed(1)) + ' KB');
    } catch (e) { return label; }
  };
  mask.thumbnail = function(card,l) {
    var src = localImage(l.url);
    if (!src) return;
    var img = document.createElement('img');
    img.alt = '';
    img.style.cssText = 'width:24px;height:24px;object-fit:contain;background:#94a3b8';
    img.src = src;
    card.label.parentNode.insertBefore(img,card.label);
  };
  mask.fields = function(body,l,change,notice,preview) {
    function set(key,v) {
      var next = copy(l);
      next.settings[key] = v;
      change(next);
    }
    function field(parent,label,value,apply) {
      var f = parent.appendChild(ui.field({text:true,label:label,value:value}));
      f.style.flexBasis = 'auto';
      f.input.onkeydown = function(e) { if (e.key === 'Enter') f.input.blur(); };
      if (label !== 'Replace image') {
        f.input.oninput = function() {
          preview();
          apply(f.input.value.trim(),true);
        };
        f.input.onblur = function() { preview(); };
      }
      f.input.onchange = function() {
        preview();
        if (apply(f.input.value.trim()) === false) f.input.value = value;
      };
    }
    if (l.kind === 'url' && !host.overlayRoot) {
      body.appendChild(ui.caption('Replace image'));
      field(body,'Replace image',l.url,function(v) {
        if (!v || !localImage(v) || /["\\\x00-\x1f]/.test(v)) {
          notice('Use a same-origin URL or a data:image URL without quotes or escapes.');
          return false;
        }
        var next = copy(l);
        next.url = v;
        next.raw = 'url("'+v+'")';
        change(next);
      });
    }
    var s = l.settings;
    function segments(key,items) {
      body.appendChild(ui.caption('Mask '+key));
      var track = body.appendChild(ui.segmented(items,s[key],function(v) { set(key,v); }));
      track.style.cssText += ';flex-wrap:wrap;min-width:0;height:auto';
    }
    segments('size',['auto','cover','contain']);
    field(body,'Mask size',s.size,function(v,live) {
      var dims = v.split(/\s+/);
      if (dims.length>2 || !dims.every(function(n) { return n==='auto' || length(n) && parseFloat(n)>=0; })) {
        notice('Enter one or two nonnegative lengths, percentages or auto.');
        return false;
      }
      if (live) preview('size',v);
      else set('size',v);
    });
    body.appendChild(ui.caption('Mask position'));
    var row = body.appendChild(document.createElement('div'));
    row.style.cssText = ui.row;
    var grid = row.appendChild(document.createElement('div'));
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,24px);gap:1px';
    var pos = s.position.split(/\s+/);
    if (pos.length<=2 && (/^(top|bottom)$/.test(pos[0]) || /^(left|right)$/.test(pos[1]))) pos = [pos[1],pos[0]];
    var pair = [axis(pos[0],'left','right'),axis(pos[1],'top','bottom')];
    for (var y=0; y<3; y++) for (var x=0; x<3; x++) {
      var value = x*50+'% '+y*50+'%';
      var btn = grid.appendChild(ui.button(value === pair.join(' ') ? '●' : '·'));
      btn.style.cssText += ';min-width:0;padding:0;height:24px';
      btn.title = value;
      btn.setAttribute('aria-label','Position '+value);
      btn.onclick = function() { set('position',this.title); };
    }
    if (pos.length<=2 && pair.every(length)) {
      pair.forEach(function(v,i) {
        field(row,i ? 'Mask Y' : 'Mask X',v,function(n,live) {
          if (!length(n)) { notice('Enter a length or percentage.'); return false; }
          var next = pair.slice();
          next[i] = n;
          if (live) preview('position',next.join(' '));
          else set('position',next.join(' '));
        });
      });
    } else body.appendChild(ui.caption('Cannot split this position into two lengths: '+s.position));
    segments('repeat',['repeat','no-repeat','repeat-x','repeat-y','space','round']);
    segments('mode',['match-source','alpha','luminance']);
    segments('composite',['add','subtract','intersect','exclude']);
  };

  function copy(m) { return JSON.parse(JSON.stringify(m)); }
  function unit(v) { return (v.match(/[a-z%]+$/i) || [''])[0]; }
  function length(v) {
    return /^[+-]?(?:\d*\.)?\d+(?:%|px|em|rem|vw|vh|vmin|vmax|cm|mm|in|pt|pc|q)?$/.test(v) &&
      isFinite(parseFloat(v)) && (unit(v) || !parseFloat(v));
  }
  function side(v) { return /^(closest|farthest)-side$/.test(v); }
  function quad(a) { return [a[0], a[1] || a[0], a[2] || a[0], a[3] || a[1] || a[0]]; }
  function axis(v, start, end) {
    return !v || v === 'center' ? '50%' : v === start ? '0%' : v === end ? '100%' : v;
  }
  // Keep the source operands separate from the absolute pixel projection.
  // In particular a "by" offset can have a different unit from its origin.
  var arity = { M:2, L:2, H:1, V:1, C:6, S:4, Q:4, T:2, A:7, Z:0 };
  function svgCommands(data) {
    var list = [], cmd, rest = data.trim();
    while (rest) {
      var explicit = /^[MmLlHhVvCcSsQqTtAaZz]/.test(rest);
      if (explicit) {
        cmd = rest.charAt(0);
        rest = rest.slice(1).trim();
      } else if (!cmd || /z/i.test(cmd)) return null;
      var k = cmd.toUpperCase(), a = [];
      if (!list.length && k !== 'M') return null;
      for (var i = 0; i < arity[k]; i++) {
        if ((i || !explicit) && rest.charAt(0) === ',') rest = rest.slice(1).trim();
        var flag = k === 'A' && (i === 3 || i === 4);
        var n = (flag ? /^[01]/ : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/).exec(rest);
        if (!n || !isFinite(+n[0]) || (k === 'A' && i < 2 && +n[0] < 0)) return null;
        a.push(n[0]);
        rest = rest.slice(n[0].length).trim();
      }
      list.push({ cmd: cmd, a: a });
      if (k === 'M') cmd = cmd === 'M' ? 'L' : 'l';
    }
    return list.length ? list : null;
  }

  var verbs = { M:'move', L:'line', H:'hline', V:'vline', C:'curve', Q:'curve', S:'smooth', T:'smooth', A:'arc' };
  function shapeDim(v) { return length(v) && /^(px|%|)$/.test(unit(v)); }
  function shapeCommand(s, first) {
    if (!first && s === 'close') return { cmd:'Z', a:[] };
    var m = /^(move|line|hline|vline|curve|smooth|arc) (to|by) (.+)$/.exec(first ? 'move to ' + s : s);
    if (!m) return null;
    var words = m[3].split(' '), k = {move:'M',line:'L',hline:'H',vline:'V',curve:'Q',smooth:'T',arc:'A'}[m[1]];
    var end = words.splice(0, /[HV]/.test(k) ? 1 : 2), a = end, extra = '';
    if (end.length !== (/[HV]/.test(k) ? 1 : 2)) return null;
    if (k === 'A') {
      if (words.shift() !== 'of' || !words.length) return null;
      var radii = words.splice(0, words.length > 1 && shapeDim(words[1]) ? 2 : 1);
      if (radii.some(function(r) { return parseFloat(r) < 0; })) return null;
      var flags = {};
      while (words.length) {
        var f = words.shift(), group = /^(cw|ccw)$/.test(f) ? 'dir' : /^(small|large)$/.test(f) ? 'size' : f === 'rotate' ? 'angle' : '';
        if (!group || flags[group]) return null;
        flags[group] = f;
        if (group === 'angle') {
          flags.angle = words.shift();
          if (!/^[+-]?(?:\d*\.)?\d+deg$/.test(flags.angle)) return null;
        }
      }
      extra = (flags.size === 'large' ? ' large' : '') + (flags.dir === 'cw' ? ' cw' : '') +
        (parseFloat(flags.angle) ? ' rotate ' + flags.angle : '');
      a = radii.concat(end);
    } else if (words.length) {
      if (!/[QT]/.test(k) || words.shift() !== 'with') return null;
      if (words.length === 5 && k === 'Q' && words[2] === '/') {
        k = 'C';
        words.splice(2, 1);
      } else if (words.length !== 2) return null;
      else if (k === 'T') k = 'S';
      a = words.concat(end);
    } else if (k === 'Q') return null;
    if (!a.every(shapeDim)) return null;
    return { cmd:m[2] === 'by' ? k.toLowerCase() : k, a:a, extra:extra };
  }
  function parsePath(text) {
    var path = /^path\(\s*(?:(evenodd|nonzero)\s*,\s*)?(["'])([^"'\r\n]*)\2\s*\)$/i.exec(text);
    var shape = /^shape\(\s*(?:(evenodd|nonzero)\s+)?from\s+(.+)\)$/i.exec(text.toLowerCase().replace(/\s+/g,' '));
    if (!path && !shape) return null;
    var commands = path ? svgCommands(path[3]) : shape[2].trim().split(/\s*,\s*/).map(function(s,i) {
      return shapeCommand(s, !i);
    });
    if (!commands || commands.some(function(c) { return !c; }) || (shape && commands.length < 2)) return null;
    return { type:path ? 'path' : 'shape', rule:((path || shape)[1] || '').toLowerCase(), commands:commands, box:'', coords:[] };
  }
  function writePath(m) {
    var rule = m.rule || '';
    if (m.type === 'path') return 'path(' + (rule ? rule + ', ' : '') + '"' + m.commands.map(function(c) {
      return c.cmd + c.a.join(' ');
    }).join(' ') + '")';
    return 'shape(' + (rule ? rule + ' ' : '') + m.commands.map(function(c,i) {
      var k = c.cmd.toUpperCase(), a = c.a;
      if (!i) return 'from ' + a.join(' ');
      if (k === 'Z') return 'close';
      var s = verbs[k] + (k === c.cmd ? ' to ' : ' by ') + a.slice(-2).join(' ');
      if (k === 'A') return s + ' of ' + a.slice(0,-2).join(' ') + c.extra;
      if (a.length > 2) s += ' with ' + a.slice(0,2).join(' ');
      if (a.length === 6) s += ' / ' + a.slice(2,4).join(' ');
      return s;
    }).join(', ') + ')';
  }

  function project(m, b) {
    var prev = [0,0], start, last, family;
    return m.commands.map(function(c) {
      var k = c.cmd.toUpperCase(), rel = k !== c.cmd, a = c.a;
      function px(i,d) { return parseFloat(a[i]) * scale(unit(a[i]), d ? b.h : b.w, b); }
      function point(i) {
        return [0,1].map(function(d) {
          if (k === 'H' && d || k === 'V' && !d) return prev[d];
          return px(i + (k === 'V' ? 0 : d), d) + (rel ? prev[d] : 0);
        });
      }
      var end = k === 'Z' ? start : point(Math.max(0,a.length-2));
      if (k === 'M') start = end;
      var controls = [], kind = /[CS]/.test(k) ? 'C' : /[QT]/.test(k) ? 'Q' : k;
      if (/[ST]/.test(k)) controls.push(kind === family ? [2*prev[0]-last[0],2*prev[1]-last[1]] : prev);
      if (/[CQS]/.test(k)) controls.push(point(0));
      if (k === 'C') controls.push(point(2));
      var args = [];
      if (k === 'A') {
        if (m.type === 'path') args = a.slice(0,5);
        else {
          var r = a.length === 3 && unit(a[0]) === '%' ?
            parseFloat(a[0]) * Math.sqrt((b.w*b.w + b.h*b.h)/2) / 100 : px(0,0);
          args = [r, a.length === 3 ? r : px(1,1), parseFloat(c.extra.split('rotate ')[1]) || 0,
            +/ large/.test(c.extra), +/ cw/.test(c.extra)];
        }
      }
      var seg = { k:k, from:prev, end:end, controls:controls, d:'M' + prev.join(' ') + ' ' +
        (/[HVZ]/.test(k) ? 'L' : kind) + args.concat(controls[0] || [],controls[1] || [],end).join(' ') };
      family = kind;
      last = controls[controls.length-1];
      prev = end;
      return seg;
    });
  }

  // Keep the next SVG endpoint and explicit controls fixed in absolute
  // space when the preceding point moves. H/V constrain one axis only.
  function rebaseSVG(next, i, oldOrigin, newOrigin) {
    for (; i < next.commands.length; i++) {
      var c = next.commands[i], k = c.cmd.toUpperCase();
      if (k === 'Z') break;
      if (c.cmd !== k) {
        for (var j = k === 'A' ? 5 : 0; j < c.a.length; j++) {
          var d = k === 'V' ? 1 : k === 'A' ? j-5 : j%2;
          if (oldOrigin[d] !== newOrigin[d]) c.a[j] = String(+c.a[j] + (oldOrigin[d] - newOrigin[d]));
        }
      }
      if (!/[HV]/.test(k)) break;
      var axis = k === 'H' ? 0 : 1;
      newOrigin = newOrigin.slice();
      newOrigin[axis] = oldOrigin[axis];
    }
  }

  function movePath(m, ref, dx, dy, b, snap) {
    var next = copy(m), c = next.commands[ref.index], k = c.cmd.toUpperCase(), a = c.a;
    var seg = project(m,b)[ref.index];
    // Changing the reflected control breaks smoothness. Only this edited
    // command becomes explicit, preserving its relative/absolute convention.
    if (ref.implicit) {
      if (!dx && !dy) return next;
      var expanded = k === 'S' ? 'C' : 'Q';
      c.cmd = k === c.cmd ? expanded : expanded.toLowerCase();
      k = expanded;
      a = c.a = (m.type === 'shape' ? ['0px','0px'] : ['0','0']).concat(a);
    }
    var base = ref.control ? seg.controls[k === 'S' ? 1 : ref.offset/2] : seg.end;
    var x = base[0]+dx, y = base[1]+dy;
    if (snap && ref.control) {
      var origin = /[CS]/.test(k) && ref.offset === a.length-4 ? seg.end : seg.from;
      var angle = Math.round(Math.atan2(y-origin[1], x-origin[0])*12/Math.PI)*Math.PI/12;
      var radius = Math.sqrt(Math.pow(x-origin[0],2)+Math.pow(y-origin[1],2));
      x = origin[0]+radius*Math.cos(angle);
      y = origin[1]+radius*Math.sin(angle);
    } else if (snap) { x = Math.round(x); y = Math.round(y); }
    [x,y].forEach(function(v,d) {
      if (k === 'H' && d || k === 'V' && !d || (!ref.implicit && base[d] === v)) return;
      var i = ref.offset + (k === 'V' ? 0 : d), u = unit(a[i]);
      var n = (v - (c.cmd === k ? 0 : seg.from[d])) / scale(u,d ? b.h : b.w,b);
      a[i] = String(+n.toPrecision(6)) + (m.type === 'path' ? '' : u || 'px');
    });
    if (m.type === 'path' && !ref.control) {
      rebaseSVG(next,ref.index+1,seg.end,project(next,b)[ref.index].end);
    }
    return next;
  }

  function parse(text) {
    if (/^(path|shape)\(/i.test(String(text).trim())) return parsePath(text.trim());
    text = String(text || '').trim().toLowerCase();
    var m = { type: 'none', box: '', coords: [], rule: '', round: '' };
    if (!text || text === 'none') return m;
    var items = host.groups(host.css.tokenize(text));
    if (!items || !items.length || items.length > 2) return null;
    var parts = items.map(function(t) { return text.slice(t.start, t.end); });
    if (parts.length === 2) {
      m.boxFirst = boxes.indexOf(parts[0]) >= 0;
      m.box = parts.splice(m.boxFirst ? 0 : 1, 1)[0];
      if (boxes.indexOf(m.box) < 0) return null;
    }
    var fn = /^(polygon|inset|circle|ellipse)\(([^()]*)\)$/.exec(parts[0]);
    if (!fn) return null;
    m.type = fn[1];
    var args = fn[2].trim(), a = args.split(/\s+/);
    if (m.type === 'polygon') {
      var points = args.split(/\s*,\s*/);
      if (/^(evenodd|nonzero)$/.test(points[0])) m.rule = points.shift();
      if (points.length < 3) return null;
      for (var i = 0; i < points.length; i++) {
        var pair = points[i].split(/\s+/);
        if (pair.length !== 2) return null;
        m.coords.push(pair[0], pair[1]);
      }
    } else if (m.type === 'inset') {
      if (a.indexOf('round') >= 0) {
        var radius = a.splice(a.indexOf('round'));
        if (radius.length !== 2 || !length(radius[1]) || parseFloat(radius[1]) < 0) return null;
        m.round = radius[1];
      }
      if (!a.length || a.length > 4) return null;
      m.coords = quad(a);
      m.count = a.length;
    } else {
      if (!args) a = [];
      var at = a.indexOf('at');
      var pos = at < 0 ? [] : a.splice(at).slice(1);
      if (at >= 0 && (!pos.length || pos.length > 2)) return null;
      if (!a.length) {
        m.implicitRadius = true;
        a = m.type === 'circle' ? ['closest-side'] : ['closest-side', 'closest-side'];
      }
      if (a.length !== (m.type === 'circle' ? 1 : 2) || a.some(function(r) { return parseFloat(r) < 0; })) return null;
      m.position = pos.join(' ');
      if (/^(top|bottom)$/.test(pos[0]) || /^(left|right)$/.test(pos[1])) pos = [pos[1], pos[0]];
      m.coords = [axis(pos[0], 'left', 'right'), axis(pos[1], 'top', 'bottom')].concat(a);
    }
    return m.coords.every(function(v, i) {
      return length(v) || (i >= 2 && /^(circle|ellipse)$/.test(m.type) && side(v));
    }) ? m : null;
  }

  function serialise(m) {
    if (m.commands) return writePath(m);
    if (m.type === 'none') return 'none';
    var a = m.coords, args;
    if (m.type === 'polygon') {
      var pts = m.rule ? [m.rule] : [];
      for (var i = 0; i < a.length; i += 2) pts.push(a[i] + ' ' + a[i + 1]);
      args = pts.join(', ');
    } else if (m.type === 'inset') {
      args = a.slice(0, m.count).join(' ') + (m.round ? ' round ' + m.round : '');
    } else {
      args = m.implicitRadius ? '' : a.slice(2).join(' ');
      if (m.position) args += (args ? ' ' : '') + 'at ' + m.position;
    }
    var shape = m.type + '(' + args + ')';
    return m.boxFirst ? m.box + ' ' + shape : shape + (m.box ? ' ' + m.box : '');
  }

  function set(m, index, value) {
    m.coords[index] = value;
    if (m.type === 'inset') m.count = 4;
    if (index >= 2) m.implicitRadius = false;
    if (/^(circle|ellipse)$/.test(m.type) && index < 2) m.position = m.coords.slice(0, 2).join(' ');
  }
  // CSSOM compresses quads and drops explicit defaults.
  function canonical(m) {
    function dim(v) { return side(v) ? v : parseFloat(v) + (unit(v) || 'px'); }
    if (m.commands) return JSON.stringify([m.type,m.rule || 'nonzero',m.commands.map(function(c) {
      return [c.cmd === 'z' ? 'Z' : c.cmd,c.a.map(dim),c.extra || ''];
    })]);
    return [m.type, m.box || 'border-box', m.rule || 'nonzero', dim(m.round || '0')].concat(m.coords.map(dim)).join(' ');
  }
  var guard = {
    parse: parse, serialise: serialise,
    equals: function(a, b) { return canonical(a) === canonical(b); },
    pickSentinel: function(c) { return /^inset\(/.test(c) ? 'none' : 'inset(1px)'; },
    rejectNotice: 'The browser rejected this clip path.'
  };

  // A structured edit fans out to every selected element. Refuse the entire
  // operation before the first commit if any target cannot show the result.
  function checkSelection(prop, model, out, options) {
    var targets = host.selection(), result;
    if (!targets.length) targets = [host.selectedElement()];
    for (var i = 0; i < targets.length; i++) {
      if (!host.visualTarget(targets[i]).getClientRects().length) {
        return { ok: false, notice: 'A selected element is no longer rendered.' };
      }
      result = host.emitGuard(targets[i], prop, model, out, options);
      if (!result.ok) return result;
    }
    return result;
  }
  function copyToSelection(prop, gradientOptions, change) {
    var options = guard;
    if (prop === 'mask-image') {
      if (/url\(/i.test(host.readValue(host.selectedElement(),prop))) return {ok:false,notice:'Edit URL masks on one element at a time.'};
      options = gradientOptions;
      options.parse = mask.parse;
    }
    var current = host.openGuard(host.selectedElement(), prop, options);
    if (!current.ok) return current;
    var out = options.serialise(current.parsed);
    var checked = checkSelection(prop, current.parsed, out, options);
    if (checked.ok) change(out, { commitStep: true });
    return checked;
  }

  function bounds(el, box) {
    var r = el.getBoundingClientRect(), css = getComputedStyle(el);
    function edge(side) {
      function px(prop) { return parseFloat(css.getPropertyValue(prop)) || 0; }
      if (box === 'margin-box') return -px('margin-' + side);
      if (!/^(padding|content|fill)-box$/.test(box)) return 0;
      var style = css.getPropertyValue('border-' + side + '-style');
      var border = /^(none|hidden)$/.test(style) ? 0 : px('border-' + side + '-width');
      return border + (box === 'padding-box' ? 0 : px('padding-' + side));
    }
    var l = edge('left'), t = edge('top');
    return { x: r.left + l, y: r.top + t, w: r.width - l - edge('right'), h: r.height - t - edge('bottom'),
      em: parseFloat(css.fontSize) || 16, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 };
  }
  function scale(u, size, b) {
    var w = window.innerWidth / 100, h = window.innerHeight / 100;
    return { '%': size / 100, em: b.em, rem: b.rem, vw: w, vh: h, vmin: Math.min(w, h), vmax: Math.max(w, h),
      cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16, 'in': 96 }[u] || 1;
  }
  function size(m, i, b) {
    if (m.type === 'circle' && i === 2) return Math.sqrt((b.w * b.w + b.h * b.h) / 2);
    return (i + (m.type === 'inset' ? 1 : 0)) % 2 ? b.h : b.w;
  }
  function pixels(m, b) {
    var p = [];
    m.coords.forEach(function(v, i) {
      if (!side(v)) {
        p.push(parseFloat(v) * scale(unit(v), size(m, i, b), b));
        return;
      }
      var x = [Math.abs(p[0]), Math.abs(b.w - p[0])], y = [Math.abs(p[1]), Math.abs(b.h - p[1])];
      var distances = m.type === 'circle' ? x.concat(y) : i === 2 ? x : y;
      p.push((v === 'closest-side' ? Math.min : Math.max).apply(null, distances));
    });
    return p;
  }
  function snapped(px, u, extent, b) {
    if (u === '%') return Math.round(px * 100 / extent) + '%';
    return Number((Math.round(px) / scale(u, extent, b)).toFixed(5)) + (u || 'px');
  }
  function drag(m, indices, dx, dy, b) {
    var next = copy(m), p = pixels(m, b);
    indices.forEach(function(i) {
      var inset = m.type === 'inset';
      var delta = (i + (inset ? 1 : 0)) % 2 ? dy : dx;
      if (!delta) return;
      var n = p[i] + (inset && (i === 1 || i === 2) ? -delta : delta);
      if (i >= 2 && /^(ellipse|circle)$/.test(m.type)) n = Math.max(0, n);
      set(next, i, snapped(n, side(m.coords[i]) ? 'px' : unit(m.coords[i]), size(m, i, b), b));
    });
    return next;
  }

  var presets = {
    Triangle: 'polygon(50% 0%, 100% 100%, 0% 100%)',
    Hexagon: 'polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)',
    Star: 'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 93%, 50% 71%, 21% 93%, 32% 57%, 2% 35%, 39% 35%)',
    Chevron: 'polygon(0% 0%, 70% 0%, 100% 50%, 70% 100%, 0% 100%, 30% 50%)',
    'Rounded inset': 'inset(5% round 10%)',
    Circle: 'circle(40% at 50% 50%)', Ellipse: 'ellipse(45% 35% at 50% 50%)'
  };
  function preset(name, m, b) {
    var next = parse(presets[name]);
    next.box = m.box;
    var p = pixels(next, b);
    if (m.type === 'none') return next;
    function axisUnit(vertical) {
      var index = (m.type === 'inset' ? 1 : 0) ^ Number(vertical);
      if (!m.coords.length) return '%';
      if (/^(circle|ellipse)$/.test(m.type) && !side(m.coords[2])) {
        return unit(m.coords[2 + index] || m.coords[2]) || 'px';
      }
      return unit(m.coords[index]) || unit(m.coords[0]) || 'px';
    }
    p.forEach(function(v, i) {
      set(next, i, snapped(v, axisUnit((i + (next.type === 'inset' ? 1 : 0)) % 2), size(next, i, b), b));
    });
    if (next.round) next.round = snapped(b.w / 10, unit(m.round) || axisUnit(false), b.w, b);
    return next;
  }

  var modes = 'normal multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity'.split(' ');
  function openBlend(prop,anchor,input,change) {
    var el = host.selectedElement(), parent = el.parentElement, panel = host.panel(), scope = host.scopeLabel();
    var bg = prop === 'background-blend-mode', isolation = prop === 'isolation';
    var options = isolation ? ['auto','isolate'] : modes;
    var stack = window.__devtoolOverlayStack, id = 'style-editor-blend', restore, release;
    var pop = document.createElement('div');
    pop.setAttribute('role','dialog');
    pop.setAttribute('aria-label',prop);
    pop.setAttribute('data-blend-editor',prop);
    var toolbar = ui.popover(pop,prop,close);
    toolbar.appendChild(ui.caption(isolation ? 'Contain descendant blending' : 'Hover to preview. Click to apply.'));
    var status = pop.appendChild(ui.caption(''));
    status.setAttribute('role','status');
    var body = ui.body(pop);
    function reset() {
      if (restore) restore();
      restore = null;
    }
    function close(focus) {
      reset();
      window.removeEventListener('blur',reset);
      document.removeEventListener('mousedown',outside,true);
      document.removeEventListener('keydown',escape,true);
      if (stack) stack.pop(id);
      anchor.setAttribute('aria-expanded','false');
      pop.remove();
      release();
      if (focus) anchor.focus();
    }
    function outside(e) {
      var path = e.composedPath();
      if (path.indexOf(pop)<0 && path.indexOf(anchor)<0) close(false);
    }
    function escape(e) {
      if (!e || e.key === 'Escape') close(true);
    }
    function render() {
      reset();
      if (!anchor.isConnected) {
        var current = panel.querySelector('[data-blend-button="'+prop+'"]');
        if (!current) return close(false);
        anchor = current;
        input = anchor.cssInput;
        anchor.setAttribute('aria-expanded','true');
      }
      body.textContent = '';
      status.textContent = '';
      var raw = host.readValue(el,prop) || options[0], values = raw.split(/\s*,\s*/);
      input.setCommittedValue(raw);
      anchor.refreshSummary();
      var images = bg && host.css.parseBackgroundImage(host.readValue(el,'background-image'));
      if ((bg && !images) || (!bg && values.length !== 1) ||
          values.some(function(v) { return options.indexOf(v)<0; })) {
        status.textContent = 'Read-only picker. Cannot resolve the image layers or blend keywords.';
        return;
      }
      var count = bg ? Math.max(1,images.layers.length) : 1;
      var period = values.length;
      while (values.length<count) values.push(values[values.length%period]);
      function apply(i,v,preview) {
        reset();
        var next = values.slice();
        next[i] = v;
        var out = next.join(', ');
        var probe = {
          rejectNotice:'The browser rejected '+prop+'.',
          parse:function(t) { return t.split(/\s*,\s*/).join(', '); },
          equals:function(a,b) { return a === b; },
          pickSentinel:function(t) { return t.split(',')[0] === options[0] ? options[1] : options[0]; }
        };
        var undos = host.selection().map(function(item) {
          if (scope !== 'inline') {
            var before = host.getScoped(item,scope,prop);
            return function() {
              if (host.getScoped(item,scope,prop) === out) host.setScoped(item,scope,prop,before);
            };
          }
          var style = host.visualTarget(item).style, old = style.getPropertyValue(prop), priority = style.getPropertyPriority(prop);

          return function() {
            if (style.getPropertyValue(prop) === out) style.setProperty(prop,old,priority);
          };
        });
        var checked = checkSelection(prop,out,out,probe);
        status.textContent = checked.notice || '';
        if (!checked.ok) return;
        if (!preview) {
          if (v !== values[i]) change(out,{commitStep:true});
          render();
          return;
        }
        host.selection().forEach(function(item) {
          if (scope !== 'inline') host.setScoped(item,scope,prop,out);
          else host.visualTarget(item).style.setProperty(prop,out);
        });
        restore = function() { undos.forEach(function(fn) { fn(); }); };
      }
      if (isolation) {
        body.appendChild(ui.segmented(options,raw,function(v) { apply(0,v,false); }));
      } else {
        if (!bg) {
          body.appendChild(ui.caption('Isolate the parent to keep blending inside its stacking context.'));
          if (parent) {
            var isolated = getComputedStyle(parent).getPropertyValue('isolation') === 'isolate';
            var toggle = body.appendChild(ui.button('Isolate parent'));
            toggle.setAttribute('role','switch');
            toggle.setAttribute('aria-checked',String(isolated));
            toggle.textContent += isolated ? ' · On' : ' · Off';
            toggle.onclick = function() {
              reset();
              var value = isolated ? 'auto' : 'isolate';
              if (scope === 'inline' && el.parentElement === parent) {
                var result = host.emitGuard(parent,'isolation',value,value,{
                  parse:function(v) { return v; },
                  equals:function(a,b) { return a === b; },
                  pickSentinel:function(v) { return v === 'isolate' ? 'auto' : 'isolate'; },
                  rejectNotice:'The browser rejected parent isolation.'
                });
                if (!result.ok) {
                  status.textContent = result.notice;
                  return;
                }
              }
              if (!host.commitIsolation(parent,value)) {
                status.textContent = 'Choose one element in base style with an editable parent.';
              } else render();
            };
          }
        }
        values.slice(0,count).forEach(function(mode,i) {
          var card = body.appendChild(ui.layerCard({title:bg ? 'Background '+(i+1) : 'Element'}));
          var grid = card.body;
          grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(82px,1fr));gap:4px';
          modes.forEach(function(v) {
            var btn = grid.appendChild(ui.button(v));
            btn.style.cssText += ';height:56px;padding:3px;font-size:11px;white-space:normal;' + (v===mode ? 'border-color:'+host.TOKENS.colors.primary : '');
            btn.setAttribute('data-blend-mode',v);
            btn.setAttribute('aria-pressed',String(v===mode));
            var sample = btn.insertBefore(document.createElement('span'),btn.firstChild);
            sample.style.cssText = 'display:block;height:26px;border-radius:3px;background:radial-gradient(circle at 60% 50%,#ff8354 0 30%,transparent 32%),linear-gradient(110deg,#132e78,#65e1d4);background-blend-mode:'+v;
            btn.onmouseenter = function() { apply(i,v,true); };
            btn.onmouseleave = reset;
            btn.onclick = function() { apply(i,v,false); };
          });
        });
      }
      host.placeMenu(anchor,pop,panel);
    }
    release = host.watchMenu(close,render);
    panel.appendChild(pop);
    anchor.setAttribute('aria-expanded','true');
    document.addEventListener('mousedown',outside,true);
    window.addEventListener('blur',reset);
    if (stack) stack.push(id,escape);
    else document.addEventListener('keydown',escape,true);
    host.placeMenu(anchor,pop,panel);
    render();
  }

  function open(kind, prop, anchor, input, onChange, fallback) {
    var el = host.selectedElement(), panel = host.panel(), scope = host.scopeLabel();
    if (kind === 'blend') return openBlend(prop,anchor,input,onChange);
    var source = host.readValue(el,prop);
    if (/^shape\(/i.test(source) && !(window.CSS && CSS.supports && CSS.supports('clip-path','shape(from 0 0, line to 10px 0, close)'))) {
      input.setCommittedValue(source);
      return fallback('Read-only clip path. This browser does not support shape().');
    }
    if (/^(path|shape)\(/i.test(source)) {
      input.setCommittedValue(source);
      var target = host.visualTarget(el);
      if (target.namespaceURI !== 'http://www.w3.org/1999/xhtml' || target.getClientRects().length > 1) {
        return fallback('Read-only clip path. Handles need a single HTML border box.');
      }
      for (var node = target; node; node = node.parentElement) {
        var style = getComputedStyle(node);
        if ([style.transform,style.rotate,style.scale,style.translate].some(function(v) { return v && v !== 'none'; }) ||
            (style.zoom && style.zoom !== 'normal' && +style.zoom !== 1)) {
          return fallback('Read-only clip path. A transform or zoom prevents mapping the border box to page pixels.');
        }
      }
      if (!parse(source)) {
        return fallback(/^path\(/i.test(source) ?
          'Read-only clip path. Expected SVG commands starting with M, complete coordinates and 0 or 1 arc flags.' :
          'Read-only shape. Use pixel or percentage coordinates, default control origins and arc rotation in degrees.');
      }
    }
    var result = host.openGuard(el, prop, guard);
    if (!result.ok) {
      input.setCommittedValue(host.readValue(el, prop));
      return fallback(result.reason === 'unparseable' ? 'Read-only clip path. This shape or coordinate syntax is unsupported.' : result.notice);
    }
    var model = result.parsed, cancel, release;
    var stack = window.__devtoolOverlayStack, id = 'style-editor-clip';
    var pop = document.createElement('div');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Clip path editor');
    pop.setAttribute('data-clip-editor', '');
    var tools = ui.popover(pop, prop, close);
    var notice = pop.appendChild(ui.caption(result.notice || ''));
    notice.setAttribute('role', 'status');
    var body = ui.body(pop);
    var layer = document.createElement('div');
    layer.setAttribute('data-clip-overlay', '');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:' + host.overlayZ;
    var observer;
    function box() { return bounds(host.visualTarget(el), model.box); }
    function close(focus) {
      if (cancel) cancel();
      if (observer) observer.disconnect();
      window.removeEventListener('resize', redraw);
      document.removeEventListener('scroll', redraw, true);
      document.removeEventListener('mousedown', outside, true);
      if (stack) stack.pop(id);
      else document.removeEventListener('keydown', escape, true);
      anchor.setAttribute('aria-expanded', 'false');
      restoreHandles();
      layer.remove();
      pop.remove();
      release();
      if (focus) anchor.focus();
    }
    function outside(e) {
      var path = e.composedPath ? e.composedPath() : [e.target];
      if (!cancel && path.indexOf(pop) < 0 && path.indexOf(anchor) < 0 && path.indexOf(layer) < 0) close(false);
    }
    function escape(e) {
      if (e && e.key !== 'Escape') return;
      if (e) e.stopImmediatePropagation();
      if (!cancel) return close(true);
      cancel();
      if (stack) stack.push(id, escape);
    }
    function refresh(property) {
      if (property && property !== prop) return;
      if (cancel) cancel();
      var current = host.openGuard(el, prop, guard);
      if (!current.ok) {
        close(false);
        return fallback(current.notice);
      }
      model = current.parsed;
      render();
    }
    function check(next) {
      var checked = checkSelection(prop, next, serialise(next), guard);
      notice.textContent = checked.notice || '';
      return checked.ok;
    }
    function commit(next) {
      if (!check(next)) return render();
      var value = serialise(next);
      if (canonical(next) !== canonical(model)) {
        model = next;
        onChange(value, { commitStep: true });
      }
      render();
    }
    function deletePoint(i) {
      var next = copy(model);
      if (!i || model.commands[i].cmd.toUpperCase() === 'M') {
        notice.textContent = 'Keep the starting point of each subpath.';
        return;
      }
      var removed = project(model,box())[i];
      next.commands.splice(i,1);
      if (model.type === 'path') rebaseSVG(next,i,removed.end,removed.from);
      if (next.type === 'shape' && next.commands.length < 2) {
        notice.textContent = 'A shape needs at least one command after from.';
        return;
      }
      commit(next);
    }
    function insertPoint(i, x, y) {
      var next = copy(model), c = next.commands[i], b = box();
      var from = project(model,b)[i].from;
      var point = { cmd:'L', a:[String(x),String(y)] };
      if (next.type === 'path') {
        rebaseSVG(next,i,from,[x,y]);
      } else {
        // Insert a relative line before a relative segment. Subtract its
        // offsets in the same units so the endpoint stays fixed on resize.
        var relative = c.cmd !== c.cmd.toUpperCase();
        var k = c.cmd.toUpperCase(), start = k === 'A' ? c.a.length-2 : 0;
        var units = [], delta = [];
        point.cmd = relative ? 'l' : 'L';
        for (var j = start; j < c.a.length; j++) {
          var d = k === 'V' ? 1 : (j-start)%2;
          var u = unit(c.a[j]) || 'px';
          if (relative && units[d] && units[d] !== u) {
            notice.textContent = 'This relative curve mixes pixels and percentages on one axis. Inserting a point would require calc().';
            return;
          }
          units[d] = u;
        }
        [x,y].forEach(function(v,d) {
          var u = units[d] || 'px';
          if (k === 'V' && !d || k === 'H' && d) v = from[d];
          delta[d] = +((v - (relative ? from[d] : 0)) / scale(u,d ? b.h : b.w,b)).toFixed(6);
          point.a[d] = delta[d] + u;
        });
        if (relative) {
          for (var n = start; n < c.a.length; n++) {
            var axis = k === 'V' ? 1 : (n-start)%2;
            c.a[n] = String(parseFloat(c.a[n])-delta[axis]) + units[axis];
          }
        }
      }
      next.commands.splice(i,0,point);
      commit(next);
    }
    function pathFields() {
      body.appendChild(ui.caption('Drag anchors or controls. Shift snaps to pixels or 15°. Alt-click a segment to insert a line point. Delete removes a focused anchor.'));
      body.appendChild(ui.segmented(['nonzero','evenodd'],model.rule || 'nonzero',function(rule) {
        var next = copy(model);
        next.rule = rule;
        commit(next);
      }));
      var absolute = project(model,box());
      model.commands.forEach(function(c,i) {
        var k = c.cmd.toUpperCase();
        var relative = model.type === 'shape' && k !== c.cmd;
        var card = body.appendChild(ui.layerCard({ title:(i+1) + ' · ' + c.cmd + (relative ? ' (relative)' : '') }));
        if (k === 'Z') return;
        function pair(name,start,count) {
          card.body.appendChild(ui.caption(name));
          var line = card.body.appendChild(document.createElement('div'));
          line.style.cssText = ui.row;
          c.a.slice(start,start+count).forEach(function(v,j) {
            var label = (k === 'V' || j ? 'Y' : 'X');
            line.appendChild(ui.caption(label));
            var offset = model.type === 'path' && k !== c.cmd && name !== 'Radius' ? absolute[i].from[label === 'X' ? 0 : 1] : 0;
            var initial = parseFloat(v) + offset;
            var f = line.appendChild(ui.field({ label:name+' '+label+' '+(i+1), value:initial, unit:unit(v)||'px' }));
            f.input.onkeydown = function(e) { if (e.key === 'Enter') f.input.blur(); };
            function update(preview) {
              var n = f.input.value;
              if (cancel) cancel(true);
              if (!n || !isFinite(+n) || (name === 'Radius' && +n < 0)) {
                notice.textContent = 'Enter a finite coordinate. Arc radii must be nonnegative.';
                if (!preview) f.input.value = initial;
                return;
              }
              var next = copy(model);
              next.commands[i].a[start+j] = model.type === 'shape' ? n + (unit(v)||'px') : String(+n-offset);
              if (model.type === 'path' && name === 'Anchor') {
                rebaseSVG(next,i+1,absolute[i].end,project(next,box())[i].end);
              }
              if (!preview) return commit(next);
              if (!check(next)) return;
              var scoped = scope !== 'inline', style = host.visualTarget(el).style;
              var before = scoped ? host.getScoped(el,scope,prop) : style.getPropertyValue(prop);
              var priority = style.getPropertyPriority(prop);
              if (scoped) host.setScoped(el,scope,prop,serialise(next));
              else style.setProperty(prop,serialise(next));
              input.setCommittedValue(serialise(next));
              draw(next);
              cancel = function(keepInput) {
                cancel = null;
                if (scoped) host.setScoped(el,scope,prop,before);
                else style.setProperty(prop,before,priority);
                input.setCommittedValue(serialise(model));
                if (!keepInput) f.input.value = initial;
                redraw();
              };
            }
            f.input.oninput = function() { update(true); };
            f.input.onchange = function() { update(false); };
            f.input.onblur = function() { if (cancel) cancel(); };
          });
        }
        pair('Anchor',Math.max(0,c.a.length-2),2);
        if (/[CQS]/.test(k)) pair('Control 1',0,2);
        if (k === 'C') pair('Control 2',2,2);
        if (k === 'A') pair('Radius',0,Math.min(2,c.a.length-2));
      });
    }

    var captured;
    function startDrag(e, indices) {
      if (e.button !== 0 || cancel) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.focus();
      if (model.commands && e.currentTarget.setPointerCapture && e.pointerId !== undefined) {
        captured = e.currentTarget;
        captured.setPointerCapture(e.pointerId);
      }
      var b = box(), target = host.visualTarget(el), next, pointer = e.pointerId;
      var scoped = scope !== 'inline';
      var before = scoped ? host.getScoped(el, scope, prop) : target.style.getPropertyValue(prop);
      var priority = target.style.getPropertyPriority(prop);
      function write(value, prio) {
        if (scoped) host.setScoped(el, scope, prop, value);
        else target.style.setProperty(prop, value, prio || '');
      }
      function restore() {
        if (next) write(before, priority);
        next = null;
        input.setCommittedValue(serialise(model));
      }
      function move(ev) {
        if (ev.pointerId !== pointer) return;
        restore();
        var candidate = model.commands ? movePath(model,indices,ev.clientX-e.clientX,ev.clientY-e.clientY,b,ev.shiftKey) : drag(model, indices, ev.clientX - e.clientX, ev.clientY - e.clientY, b);
        if (check(candidate)) {
          next = candidate;
          write(serialise(next));
          input.setCommittedValue(serialise(next));
        }
        strip.update(prop + ' ' + serialise(next || model));
        draw(next || model);
      }
      function up(ev) {
        if (ev.pointerId !== pointer) return;
        var final = next;
        cancel();
        if (final) commit(final);
      }
      cancel = function() {
        strip.end();
        document.removeEventListener('pointermove', move, true);
        document.removeEventListener('pointerup', up, true);
        document.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('blur', cancel);
        if (captured && captured.hasPointerCapture(pointer)) captured.releasePointerCapture(pointer);
        captured = null;
        cancel = null;
        restore();
        redraw();
      };
      var strip = host.dragStrip(target, prop + ' ' + serialise(model), cancel);
      document.addEventListener('pointermove', move, true);
      document.addEventListener('pointerup', up, true);
      document.addEventListener('pointercancel', cancel, true);
      window.addEventListener('blur', cancel);
    }
    function remove(i) {
      if (model.coords.length <= 6) {
        notice.textContent = 'A polygon needs at least three points.';
        return;
      }
      var next = copy(model);
      next.coords.splice(i, 2);
      commit(next);
    }
    function insert(i, x, y) {
      var next = copy(model), b = box();
      next.coords.splice(i + 2, 0, snapped(x, unit(model.coords[i]), b.w, b),
        snapped(y, unit(model.coords[i + 1]), b.h, b));
      commit(next);
    }
    function redraw() { if (!cancel) draw(model); }
    function draw(m) {
      var b = box(), p = pixels(m, b), c = host.TOKENS.colors.primary;
      var focused = layer.getRootNode().activeElement;
      var key = focused && focused.getAttribute('data-clip-handle');
      Array.prototype.slice.call(layer.children).forEach(function(node) {
        if (node !== captured) node.remove();
      });
      if (m.type === 'none' || b.w <= 0 || b.h <= 0) return;
      function svg(parent, tag, attrs) {
        var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        Object.keys(attrs).forEach(function(k) { node.setAttribute(k, attrs[k]); });
        return parent.appendChild(node);
      }
      var outline = svg(layer, 'svg', { width: b.w, height: b.h, fill: 'none', stroke: c, 'stroke-width': 2 });
      outline.style.cssText = 'position:absolute;overflow:visible;filter:drop-shadow(0 0 1px white);left:' + b.x + 'px;top:' + b.y + 'px';
      function handle(name, x, y, indices) {
        var h = captured && captured.title === name ? captured : layer.appendChild(ui.button(''));
        h.setAttribute('data-clip-handle', name);
        h.setAttribute('aria-label', name);
        h.title = name;
        h.style.cssText = 'position:absolute;pointer-events:auto;cursor:move;touch-action:none;padding:0;width:24px;height:24px;' +
          'border:5px solid transparent;border-radius:50%;background:radial-gradient(white 35%,' + c + ' 40%) padding-box;' +
          'box-sizing:border-box;left:' + (b.x + x - 12) + 'px;top:' + (b.y + y - 12) + 'px';
        if (indices.control) {
          h.style.borderRadius = '6px';
          h.style.background = c + ' padding-box';
        }
        h.onpointerdown = function(e) { startDrag(e, indices); };
        h.onkeydown = function(e) {
          if (m.commands && !indices.control && e.key === 'Delete') {
            e.stopPropagation();
            e.preventDefault();
            deletePoint(indices.index);
          }
          if (m.type === 'polygon' && e.key === 'Delete') {
            e.stopPropagation();
            e.preventDefault();
            remove(indices[0]);
          }
        };
        if (key === name) h.focus({ preventScroll: true });
      }
      if (m.commands) {
        project(m,b).forEach(function(seg,i) {
          var c = m.commands[i], k = seg.k;
          if (k !== 'M') {
            svg(outline,'path',{d:seg.d});
            var edge = svg(outline,'path',{d:seg.d,stroke:'transparent','stroke-width':18,'data-clip-edge':i});
            edge.style.cssText = 'pointer-events:stroke;cursor:copy';
            edge.onclick = function(e) {
              if (e.altKey) insertPoint(i,e.clientX-b.x,e.clientY-b.y);
            };
          }
          if (k === 'Z') return;
          seg.controls.forEach(function(p,j) {
            var origin = j ? seg.end : seg.from;
            svg(outline,'line',{x1:origin[0],y1:origin[1],x2:p[0],y2:p[1],'stroke-dasharray':'3 3'});
            if (!j && /[ST]/.test(k)) {
              if (p[0] !== origin[0] || p[1] !== origin[1]) {
                handle('Reflected control '+(i+1),p[0],p[1],{index:i,offset:0,control:true,implicit:true});
              }
              return;
            }
            var offset = k === 'S' ? 0 : j*2;
            handle('Control '+(i+1)+'.'+(offset/2+1),p[0],p[1],{index:i,offset:offset,control:true});
          });
          handle('Anchor '+(i+1),seg.end[0],seg.end[1],{index:i,offset:Math.max(0,c.a.length-2)});
        });
        return;
      }
      if (m.type === 'polygon') {
        p.forEach(function(x, i) {
          if (i % 2) return;
          var y = p[i + 1], j = (i + 2) % p.length;
          var edge = { x1: x, y1: y, x2: p[j], y2: p[j + 1] };
          svg(outline, 'line', edge);
          edge.stroke = 'transparent';
          edge['stroke-width'] = 24;
          var hit = svg(outline, 'line', edge);
          hit.setAttribute('data-clip-edge', i / 2);
          hit.style.cssText = 'pointer-events:stroke;cursor:copy';
          hit.onclick = function(e) {
            if (e.altKey) insert(i, e.clientX - b.x, e.clientY - b.y);
          };
          handle('Point ' + (i / 2 + 1), x, y, [i, i + 1]);
        });
      } else if (m.type === 'inset') {
        var w = b.w - p[1] - p[3], h = b.h - p[0] - p[2];
        var radius = m.round || '0';
        svg(outline, 'rect', { x: p[3], y: p[0], width: Math.max(0, w), height: Math.max(0, h),
          rx: parseFloat(radius) * scale(unit(radius), w, b), ry: parseFloat(radius) * scale(unit(radius), h, b) });
        handle('Top', p[3] + w / 2, p[0], [0]);
        handle('Right', b.w - p[1], p[0] + h / 2, [1]);
        handle('Bottom', p[3] + w / 2, b.h - p[2], [2]);
        handle('Left', p[3], p[0] + h / 2, [3]);
      } else {
        svg(outline, 'ellipse', { cx: p[0], cy: p[1], rx: p[2], ry: m.type === 'circle' ? p[2] : p[3] });
        handle('Centre', p[0], p[1], [0, 1]);
        handle('Radius X', p[0] + p[2], p[1], [2]);
        if (m.type === 'ellipse') handle('Radius Y', p[0], p[1] + p[3], [3]);
      }
    }

    function button(parent, label, action) {
      var btn = parent.appendChild(ui.button(label));
      btn.onclick = action;
      return btn;
    }
    function field(parent, name, index) {
      var label = parent.appendChild(document.createElement('label'));
      label.style.cssText = ui.stack + 'flex:1;gap:2px';
      if (model.type !== 'polygon') label.appendChild(ui.caption(name));
      var value = index === 'round' ? model.round || '0px' : model.coords[index];
      var f = label.appendChild(ui.field({ label: name, text: true, value: value }));
      f.style.flex = 'none';
      f.input.setAttribute('data-clip-field', name);
      f.input.onkeydown = function(e) { if (e.key === 'Enter') f.input.blur(); };
      f.input.onchange = function() {
        var v = f.input.value.trim();
        if (!length(v) && !(side(v) && index >= 2 && /^(circle|ellipse)$/.test(model.type))) {
          notice.textContent = 'Enter a length with a unit or a percentage.';
          f.input.value = value;
          return;
        }
        var next = copy(model);
        if (index === 'round') next.round = v;
        else set(next, index, v);
        commit(next);
      };
    }
    function render() {
      if (!anchor.isConnected) {
        var current = panel.querySelector('[data-clip-button]');
        if (!current) return close(false);
        anchor = current;
        input = anchor.cssInput;
        anchor.setAttribute('aria-expanded', 'true');
      }
      input.setCommittedValue(serialise(model));
      anchor.refreshSummary();
      body.textContent = '';
      tools.textContent = '';
      var select = tools.appendChild(document.createElement('select'));
      select.style.cssText = ui.control + 'height:24px;flex:1';
      select.setAttribute('aria-label', 'Reference box');
      boxes.forEach(function(v) { select.appendChild(new Option(v, v)); });
      select.value = model.box || 'border-box';
      select.disabled = model.type === 'none';
      select.onchange = function() {
        var next = copy(model);
        next.box = select.value;
        commit(next);
      };
      button(tools, 'Clear', function() { commit(parse('none')); }).disabled = select.disabled;
      function row() {
        var line = body.appendChild(document.createElement('div'));
        line.style.cssText = ui.row + 'flex-wrap:wrap';
        return line;
      }
      if (model.commands) {
        select.disabled = true;
        pathFields();
        redraw();
        host.placeMenu(anchor,pop,panel);
        return;
      }
      body.appendChild(ui.caption('Choose a shape'));
      var choices = row();
      Object.keys(presets).forEach(function(name) {
        var choice = button(choices, name, function() {
          var b = box();
          if (model.type !== 'none' && (b.w <= 0 || b.h <= 0)) {
            notice.textContent = 'Choose a reference box with a positive width and height.';
            return;
          }
          commit(preset(name, model, b));
        });
        choice.setAttribute('data-clip-preset', name);
        var icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('width', 12);
        icon.setAttribute('height', 12);
        icon.style.cssText = 'vertical-align:middle;margin-right:4px;background:currentColor;clip-path:' + presets[name];
        choice.insertBefore(icon, choice.firstChild);
        var active = serialise(model) === serialise(parse(presets[name]));
        choice.setAttribute('aria-pressed', String(active));
        if (active) choice.style.background = '#eef2ff';
      });
      if (model.type === 'polygon') {
        body.appendChild(ui.caption('Drag points on the page. Alt-click an edge to insert a point. Delete removes the focused point.'));
        var fill = row();
        fill.appendChild(ui.caption('Fill rule'));
        fill.appendChild(ui.segmented(['nonzero', 'evenodd'], model.rule || 'nonzero', function(rule) {
          var next = copy(model);
          next.rule = rule;
          commit(next);
        }));
        model.coords.forEach(function(v, i) {
          if (i % 2) return;
          var line = row(), n = i / 2 + 1;
          line.style.cssText += ';height:32px;flex-wrap:nowrap;gap:4px';
          line.appendChild(ui.caption(String(n)));
          field(line, 'X' + n, i);
          field(line, 'Y' + n, i + 1);
          button(line, '+', function() {
            var p = pixels(model, box()), j = (i + 2) % p.length;
            insert(i, (p[i] + p[j]) / 2, (p[i + 1] + p[j + 1]) / 2);
          }).setAttribute('aria-label', 'Add point after ' + n);
          var minus = button(line, '−', function() { remove(i); });
          minus.setAttribute('aria-label', 'Remove point ' + n);
          minus.disabled = model.coords.length === 6;
        });
      } else if (model.type !== 'none') {
        var names = model.type === 'inset' ? ['Top', 'Right', 'Bottom', 'Left'] : ['Centre X', 'Centre Y', 'Radius X', 'Radius Y'];
        var line;
        model.coords.forEach(function(v, i) {
          if (!(i % 2)) line = row();
          field(line, names[i], i);
        });
        if (model.type === 'inset') field(row(), 'Round', 'round');
      }
      redraw();
      host.placeMenu(anchor, pop, panel);
    }

    release = host.watchMenu(close, refresh);
    var restoreHandles = host.claimHandles(el);
    pop._closeMenu = function() { close(true); };
    anchor.setAttribute('aria-expanded', 'true');
    panel.appendChild(pop);
    (host.overlayRoot || (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body)).appendChild(layer);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('scroll', redraw, true);
    window.addEventListener('resize', redraw);
    if (window.ResizeObserver) {
      observer = new ResizeObserver(redraw);
      observer.observe(host.visualTarget(el));
    }
    if (stack) stack.push(id, escape);
    else document.addEventListener('keydown', escape, true);
    render();
  }

  return { open: open, copyToSelection: copyToSelection, parse: parse, serialise: serialise, drag: drag, mask: mask };
});
