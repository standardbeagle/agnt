(function () {
  'use strict';
  window.__devtool_style_editor_ext_register('figma-export', function (host) {
    var core = window.__devtool_core,
      pending = new Map(),
      counter = 0,
      current;
    if (core && core.onMessage)
      core.onMessage(function (message) {
        if (!message || message.type !== 'figma_response') return;
        var data = message.data || message;
        var finish = pending.get(data.request_id);
        if (finish) finish(data);
      });

    function request(action, params) {
      return new Promise(function (resolve, reject) {
        var id = 'figma_' + Date.now().toString(36) + '_' + ++counter;
        var frame = { request_id: id, action: action, params: params || {} };
        if (new Blob([JSON.stringify(frame)]).size + 4096 > 16 * 1024 * 1024)
          throw Error('The request exceeds 16 MiB. Select a smaller component.');
        var timer = setTimeout(function () {
          finish({ error: 'The Figma request timed out.' });
        }, 15000);

        function finish(reply) {
          pending.delete(id);
          clearTimeout(timer);
          if (reply.error) reject(Error(reply.error));
          else resolve(reply.result);
        }
        pending.set(id, finish);
        if (!core || !core.send || core.send('figma_request', frame) === false)
          finish({ error: 'agnt is disconnected. Reconnect and try again.' });
      });
    }

    function message(name, saved) {
      var safe = JSON.stringify(name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').slice(0, 60));
      return (
        'Build the component ' +
        safe +
        ' in Figma: export ' +
        saved.slug +
        '.\nUse the figma_export tool: {action:"next", slug:"' +
        saved.slug +
        '"}. It returns one step at a time; run each exactly as given through your Figma MCP tools and pass the result back with {action:"record"} until it says done.\nThe snapshot is in ' +
        saved.dir +
        '. I have reviewed what it contains and want it sent to Figma.'
      );
    }

    function add(parent, tag, text, css) {
      var el = document.createElement(tag);
      if (css) el.style.cssText = css;
      if (text != null) el.textContent = text;
      parent.appendChild(el);
      return el;
    }

    // Keep these names in sync with labels in figmaexport/notes.go.
    function labels(root) {
      var names = Object.create(null),
        same = new Map();

      function first(layer) {
        if (layer.text) return (layer.text.chars.match(/\P{White_Space}+/gu) || []).join(' ');
        for (var child of layer.children || []) {
          var text = first(child);
          if (text) return text;
        }
        return '';
      }

      function quote(text) {
        var chars = Array.from(text);
        if (chars.length > 40) text = chars.slice(0, 40).join('').replace(/ +$/, '') + '...';
        return '"' + text + '"';
      }

      function walk(layer, around) {
        var own = first(layer),
          name = layer.name;
        if (layer.text) name = quote(own);
        else if (own) {
          name += ' ' + quote(own);
          around = own;
        } else if (around) name += ' near ' + quote(around);
        if (!same.has(name)) same.set(name, []);
        same.get(name).push(layer.id);
        (layer.children || []).forEach(function (child) {
          walk(child, around);
        });
      }
      walk(root, '');
      same.forEach(function (ids, name) {
        ids.forEach(function (id, i) {
          names[id] = ids.length === 1 ? name : name + ' (' + (i + 1) + ' of ' + ids.length + ')';
        });
      });
      return names;
    }

    function grouped(limits, tier) {
      var seen = new Map(),
        on = new Map(),
        groups = new Map();
      limits.forEach(function (l) {
        if (l.tier !== tier) return;
        var line = l.property + (l.css ? ': ' + l.css : '') + ' - ' + l.did.replace(/\.$/, '') + '. ' + l.why;
        // Two runs on one text layer can have the same loss.
        var at = JSON.stringify([l.planNode, line]),
          nth = seen.get(at) || 0,
          key = nth + ':' + line;
        seen.set(at, nth + 1);
        if (!on.has(key)) on.set(key, { line: line, layers: [] });
        on.get(key).layers.push(l.planNode);
      });
      on.forEach(function (entry) {
        var key = entry.layers.join(' ');
        if (!groups.has(key)) groups.set(key, { layers: entry.layers, entries: [] });
        groups.get(key).entries.push(entry.line);
      });
      return groups;
    }

    function review(body, result, plan) {
      var snap = result.snapshot,
        texts = [],
        names = labels(plan.root),
        layerNames = new Set(),
        vectors = [];

      function walk(layer) {
        if (layer.name) layerNames.add(layer.name);
        if (layer.text) texts.push(layer.text.chars);
        if (layer.svg) {
          vectors.push(layer);
          var svg = new DOMParser().parseFromString(layer.svg, 'image/svg+xml');
          svg.querySelectorAll('text').forEach(function (t) {
            texts.push(t.textContent);
          });
        }
        (layer.children || []).forEach(walk);
      }
      walk(plan.root);
      add(
        body,
        'p',
        'Your AI sends the text, images, structure and list of differences below to Figma under your account. Typed form values are left out.'
      );
      var approx = plan.limits.filter(function (l) {
        return l.tier === 'approximates';
      }).length;
      add(
        body,
        'strong',
        [[plan.stats.nodes, 'layer'], [result.images.length, 'image'], [vectors.length, 'inline SVG']]
          .map(function (count) {
            return count[0] + ' ' + count[1] + (count[0] === 1 ? '' : 's');
          })
          .join(' · '),
        'display:block'
      );
      if (plan.limits.length) {
        var jump = add(
          body,
          'button',
          approx + (approx === 1 ? ' value' : ' values') + ' approximated · ' + (plan.limits.length - approx) + ' left out. See the list',
          'padding:0;border:0;background:none;color:inherit;font:inherit;font-weight:600;text-decoration:underline;cursor:pointer'
        );
        jump.type = 'button';
        jump.onclick = function () {
          losses.scrollIntoView();
        };
      } else add(body, 'div', 'No known differences. Fonts and positions are checked after the build.');
      add(body, 'div', 'Name: ' + plan.name);
      add(body, 'div', 'Route: ' + snap.path);
      add(
        body,
        'div',
        'CSS variables: ' +
          (plan.vars
            .map(function (v) {
              return v.name + ' (' + v.description + ')';
            })
            .join(', ') || 'None')
      );
      add(body, 'h3', 'Text (' + texts.length + ')');
      var list = add(body, 'ol', null, 'max-height:10rem;overflow:auto;padding-left:24px;white-space:pre-wrap');
      list.tabIndex = 0;
      texts.forEach(function (text) {
        add(list, 'li', text);
      });
      var layers = add(body, 'details');
      add(layers, 'summary', 'Layer names (' + layerNames.size + ')', 'cursor:pointer');
      var entries = add(layers, 'ul');
      layerNames.forEach(function (name) {
        add(entries, 'li', name);
      });
      function preview(url, alt, label, info) {
        var row = add(body, 'div', null, 'display:flex;align-items:center;gap:8px;margin:6px 0');
        var image = add(row, 'img', null, 'width:54px;height:42px;object-fit:contain');
        image.alt = alt;
        image.src = url;
        add(row, 'span', label + ' · ' + info.w + ' × ' + info.h + ' px · ' + info.bytes + ' bytes');
      }
      result.images.forEach(function (asset) {
        var info = plan.images[asset.id];
        preview(asset.dataURL, asset.alt, info.mime, info);
      });
      vectors.forEach(function (layer) {
        var name = names[layer.id];
        preview('data:image/svg+xml,' + encodeURIComponent(layer.svg), name, name, {
          w: layer.w,
          h: layer.h,
          bytes: new Blob([layer.svg]).size
        });
      });
      if (!plan.limits.length) return;
      var losses = add(body, 'h3', 'What will differ in Figma');
      ['does not map', 'approximates'].forEach(function (tier) {
        var groups = grouped(plan.limits, tier);
        if (!groups.size) return;
        add(body, 'h4', tier === 'approximates' ? 'Approximated' : 'Not carried over');
        groups.forEach(function (group) {
          var heading = group.layers.map(function (id) {
            return names[id];
          }).join(', ');
          var details = add(body, 'details');
          add(details, 'summary', heading + ' · ' + group.entries.length, 'cursor:pointer');
          group.entries.forEach(function (line) {
            add(details, 'p', line);
          });
        });
      });
    }

    function open(element) {
      if (current) {
        current.focus();
        return;
      }
      var mount = window.__devtoolGetMountRoot(),
        opener = mount.activeElement || document.activeElement;
      var colors = host.TOKENS.colors;
      var dialog = (current = add(
        mount,
        'dialog',
        null,
        'pointer-events:auto;box-sizing:border-box;width:min(540px,94vw);max-height:92vh;overflow:auto;margin:auto;padding:18px;border:1px solid ' +
          colors.border +
          ';border-radius:12px;background:' +
          colors.surface +
          ';color:' +
          colors.text +
          ';font:14px/1.45 system-ui;overflow-wrap:anywhere;box-shadow:0 16px 64px #0004'
      ));
      dialog.id = '__devtool-figma-dialog';
      dialog.setAttribute('aria-labelledby', '__devtool-figma-title');
      dialog.setAttribute('aria-modal', 'true');
      var title = add(
        dialog,
        'h2',
        'Reading <' + element.localName + (element.classList.length ? '.' + element.classList[0] : '') + '>...',
        'margin:0;font-size:18px'
      );
      title.id = '__devtool-figma-title';
      var rule = '1px solid ' + colors.border;
      var body = add(
        dialog,
        'section',
        null,
        'max-height:42vh;overflow:auto;margin:8px 0;padding:8px 0;border-top:' + rule + ';border-bottom:' + rule
      );
      var form = add(dialog, 'form');
      form.noValidate = true;
      var error = add(dialog, 'div', null, 'color:' + colors.error);
      error.setAttribute('role', 'alert');
      error.id = '__devtool-figma-error';
      var footer = add(
        dialog,
        'div',
        null,
        'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:14px'
      );
      var cancel = footer.appendChild(host.ui.button('Cancel', close));

      function close() {
        if (current !== dialog) return;
        current = null;
        if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('figma-export');
        if (dialog.close) dialog.close();
        dialog.remove();
        if (opener && opener.isConnected) opener.focus();
      }
      dialog.addEventListener('cancel', function (e) {
        e.preventDefault();
        close();
      });
      dialog.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
        if (e.key !== 'Tab') return;
        var items = Array.from(dialog.querySelectorAll('input,textarea,button:enabled,summary,[tabindex="0"]'));
        var first = items[0],
          last = items[items.length - 1];
        if ((e.shiftKey && e.target === first) || (!e.shiftKey && e.target === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      });
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('figma-export', close);
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', '');
      cancel.focus();

      function handoff(text) {
        var ind = window.__devtool_indicator;
        try {
          // The bridge reports delivery only. Ask the visible panel whether Compose was free.
          if (ind && ind.bridge) ind = window.__devtool_context.shellExport('__devtool_indicator');
          var result = ind && ind.composeIfEmpty && ind.composeIfEmpty(text);
          if (result === true) {
            close();
            if (window.__devtool_toast)
              window.__devtool_toast.show('Ready in the agnt panel. Press Send and your AI builds it in Figma.', {
                type: 'success'
              });
            return;
          }
        } catch (e) {
          if (!dialog.isConnected) return;
        }
        title.textContent = 'Copy the request to your AI';
        form.replaceChildren();
        body.replaceChildren();
        footer.replaceChildren(cancel);
        cancel.textContent = 'Close';
        if (result === 'busy') add(body, 'p', 'Compose already has a draft or attachment, so we left it alone.');
        var field = add(body, 'textarea', null, 'box-sizing:border-box;width:100%;height:12rem');
        field.readOnly = true;
        field.value = text;
        field.setAttribute('aria-label', 'Figma request');
        footer.appendChild(
          host.ui.button('Copy', function () {
            field.select();
            Promise.resolve()
              .then(function () {
                return navigator.clipboard.writeText(text);
              })
              .then(
                function () {
                  error.textContent = 'Copied.';
                },
                function () {
                  error.textContent = 'Select and copy the request above.';
                }
              );
          })
        );
        field.focus();
      }
      var last = request('last').catch(function (e) {
        return { error: e.message };
      });
      return Promise.all([
        host.load('figma-capture'),
        host.load('figma-plan'),
        host.load('source').catch(function () {
          return null;
        })
      ])
        .then(function (apis) {
          if (!dialog.isConnected) return;
          return apis[0].capture(element, apis[2]).then(function (result) {
            if (!dialog.isConnected) return;
            var snap = result.snapshot,
              plan = apis[1].build(snap);
            title.textContent = 'Send ' + plan.name + ' to Figma';
            review(body, result, plan);
            var label = add(form, 'label', 'Figma design file link', 'display:block;font-weight:600');
            var input = add(
              label,
              'input',
              null,
              'display:block;box-sizing:border-box;width:100%;margin:4px 0;padding:8px;background:' +
                colors.surface +
                ';color:' +
                colors.text +
                ';border:1px solid ' +
                colors.border +
                ';border-radius:5px'
            );
            input.required = true;
            input.type = 'url';
            input.autocomplete = 'off';
            input.setAttribute('aria-describedby', '__devtool-figma-help __devtool-figma-error');
            add(
              form,
              'div',
              'Open or create a design file in Figma (figma.new) and paste its link. Writing needs a Full seat on a paid Figma plan, edit access to the file, and the Figma MCP server connected to your AI.',
              'font-size:13px'
            ).id = '__devtool-figma-help';
            var edited = false;
            input.oninput = function () {
              edited = true;
              error.textContent = '';
            };
            last.then(function (res) {
              if (!edited && !input.value && res) {
                input.value = res.fileUrl || '';
                if (res.error) error.textContent = res.error;
              }
            });
            var prepare = footer.appendChild(host.ui.button('Prepare request', save));
            prepare.style.background = colors.primary;
            prepare.style.color = 'white';
            form.onsubmit = function (e) {
              e.preventDefault();
              save();
            };

            function save() {
              if (prepare.disabled) return;
              if (!input.value.trim()) {
                error.textContent = 'Enter a Figma design file link.';
                input.focus();
                return;
              }
              prepare.disabled = true;
              input.readOnly = true;
              error.textContent = '';
              request('save', {
                name: plan.name,
                fileUrl: input.value.trim(),
                snapshot: snap,
                plan: plan,
                images: result.images
              }).then(
                function (saved) {
                  if (dialog.isConnected) handoff(message(plan.name, saved));
                },
                function (e) {
                  prepare.disabled = false;
                  input.readOnly = false;
                  error.textContent = e.message === 'The Figma request timed out.'
                    ? 'agnt did not answer in time. The export may have been saved: ask your AI to list the Figma exports before you send again.'
                    : e.message;
                  input.focus();
                }
              );
            }
            input.focus();
          });
        })
        .catch(function (e) {
          title.textContent = 'Cannot prepare this component';
          error.textContent = e.message;
        });
    }
    return { open: open };
  });
})();
