// Groups pending changes, shows them for review and attaches them to the message.
window.__devtool_style_editor_part('attachments', [
  'theme', 'state', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'rule-target',
  'css-variables', 'rule-edits', 'rule-edit-checks', 'rule-edit-panel', 'react-props', 'source-rows',
  'frame-client', 'inspect-panel'
], function(
  theme, state, stylesheets, kit, changeLedger, pageSelection, ruleTarget, cssVariables, ruleEdits,
  ruleEditChecks, ruleEditPanel, reactProps, sourceRows, frameClient, inspectPanel
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var mappingSends = sourceRows.mappingSends;
  var loadingReason = sourceRows.loadingReason;

  function truncateGroupText(text) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Cut to 40 code points, marked with ellipsis.
    var chars = Array.from ? Array.from(s) : s.split('');
    if (chars.length <= 40) return s;
    return chars.slice(0, 40).join('') + '\u2026';
  }

  function describeElementForGroup(element, selector) {
    if (!element || !element.tagName) {
      return { selector: selector || '', tag: '', id: '', classes: [], text: '' };
    }
    var cls = Array.prototype.slice.call(element.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    });
    return {
      selector: selector || changeLedger.safeGenerateSelector(element),
      tag: element.tagName.toLowerCase(),
      id: element.id || '',
      classes: cls,
      text: truncateGroupText(stylesheets.sourceText(element))
    };
  }

  function sourceRuleKey(src) {
    if (!src) return '';
    if (src.selector) {
      return [
        src.selector, src.value || '',
        src.nestedIn || '',
        src.sheet || '',
        src.media || '',
        src.layer || '',
        src.supports || '',
        src.container || '',
        src.via || '',
        src.important ? '1' : '0',
        src.base ? '1' : '0'
      ].join('\x1f');
    }
    if (src.unreadable) return 'unreadable:' + src.unreadable + JSON.stringify(src.unreadableHrefs);
    if (src.none) return 'none';
    return '';
  }

  function changeGroupKey(ch) {
    var normOrig = stylesheets.normaliseCssValue(ch.property, ch.original);
    var normCur = stylesheets.normaliseCssValue(ch.property, ch.current);
    var layersKey = '';
    if (ch.layersOff && ch.layersOff.length) {
      var lp = [];
      for (var i = 0; i < ch.layersOff.length; i++) {
        lp.push((ch.layersOff[i].id || '') + ':' + (ch.layersOff[i].css || '') + ':' + (ch.layersOff[i].index || 0));
      }
      layersKey = lp.join(',');
    }
    return [
      ch.property || '',
      ch.scope || 'inline',
      normOrig,
      normCur,
      sourceRuleKey(ch.source), JSON.stringify(ch.sourceMap),
      ch.resize || '',
      ch.kind || '',
      ch.fixedNote || '',
      JSON.stringify(ch.token || ''),
      ch.fontNote || '',
      ch.tracksNote || '',
      ch.threeDNote || '',
      ch.overriddenAt || '', ch.hiddenBase || '', ch.matchesSource || '', ch.rendered || '', ch.renderedAt || '', ch.box || '',
      ch.seenAt ? String(ch.seenAt) : '',
      ch.overridesRuleEdit || '',
      ch.overridesRuleSelector || '',
      layersKey
    ].join('\x1e');
  }

  // buildGroupedAttachments groups identical per-element changes (compared after
  // CSSOM normalisation) across all ledgers into minimal style-edit blocks.
  function buildGroupedAttachments(forcedGone, mark) {
    sourceRows.annotateWidths();
    var ledgers = changeLedger.allLedgersWithChanges();
    var narrows = changeLedger.narrowOnlyWithChanges();
    if (ledgers.length === 0 && narrows.length === 0) return [];

    // 1. Group identical changes across elements.
    var changeGroups = [];
    var groupByKey = {};
    for (var li = 0; li < ledgers.length; li++) {
      var ledger = ledgers[li];
      var changes = ledger.changes.concat(ledger.requests);
      for (var ci = 0; ci < changes.length; ci++) {
        var ch = changes[ci];
        var key = ch.kind === 'revert' ? 'request:' + li + ':' + ci : changeGroupKey(ch);
        // Unresolved mappings may differ even for identical computed values.
        if (ch.sourceMap && ch.sourceMap.reason === loadingReason) key += ':' + li;
        var grp = groupByKey[key];
        if (!grp) {
          grp = { key: key, change: ch, ledgers: [] };
          groupByKey[key] = grp;
          changeGroups.push(grp);
        }
        if (grp.ledgers.indexOf(ledger) === -1) {
          grp.ledgers.push(ledger);
        }
      }
    }

    // 2. Merge change groups that share the exact same ordered element list
    //    into one style-edit block (preserving change order).
    var blocks = [];
    for (var gi = 0; gi < changeGroups.length; gi++) {
      var cg = changeGroups[gi];
      var merged = null;
      for (var bi = 0; bi < blocks.length; bi++) {
        var blk = blocks[bi];
        if (blk.ledgers.length !== cg.ledgers.length) continue;
        var same = true;
        for (var k = 0; k < blk.ledgers.length; k++) {
          if (blk.ledgers[k] !== cg.ledgers[k]) { same = false; break; }
        }
        if (same) { merged = blk; break; }
      }
      if (merged) {
        merged.changes.push(cg.change);
      } else {
        blocks.push({ ledgers: cg.ledgers.slice(), changes: [cg.change] });
      }
    }

    var selectedCount = state.selection.length > 0 ? state.selection.length : (state.selectedElement ? 1 : 0);
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var cCount = b.changes.length;
      if (b.ledgers.length === 1) {
        var single = b.ledgers[0];
        var isGone = forcedGone === true || !!single.elementGone || (single.element && !single.element.isConnected);
        var afterScreenshotId = isGone ? null : pageSelection.captureElementScreenshot(single.element);
        var selLabel = single.selector || 'element';
        var singleElDesc = (isGone && single.goneElementDesc) ? single.goneElementDesc : stylesheets.elementContext(single.element);
        out.push({
          label: selLabel + ': ' + cCount + ' change' + (cCount !== 1 ? 's' : ''),
          summary: selLabel + ': ' + cCount + ' style change' + (cCount !== 1 ? 's' : ''),
          selector: single.selector,
          element: singleElDesc,
          reactProps: isGone ? undefined : reactContext(single.element),
          changes: b.changes.slice(),
          elementGone: isGone ? true : undefined,
          screenshots: { before: single.beforeScreenshotId, after: afterScreenshotId }
        });
      } else {
        var elDescs = [];
        var anyGone = forcedGone === true;
        for (var ei = 0; ei < b.ledgers.length; ei++) {
          var lg = b.ledgers[ei];
          var lgGone = !!lg.elementGone || (lg.element && !lg.element.isConnected);
          if (lgGone) anyGone = true;
          elDescs.push((lgGone && lg.goneElementDesc) ? lg.goneElementDesc : describeElementForGroup(lg.element, lg.selector));
        }
        var groupSel = (b.ledgers[0].selector || kit.displayName(b.ledgers[0].element, '')) +
          ' (+' + (b.ledgers.length - 1) + ' more)';
        out.push({
          label: b.ledgers.length + ' elements: ' + cCount + ' change' + (cCount !== 1 ? 's' : ''),
          summary: b.ledgers.length + ' elements: ' + cCount + ' style change' + (cCount !== 1 ? 's' : ''),
          selector: groupSel,
          elements: elDescs,
          selection: { selected: Math.max(selectedCount, b.ledgers.length) },
          changes: b.changes.slice(),
          elementGone: anyGone ? true : undefined
        });
      }
      if (mark && !forcedGone) mark(out[out.length - 1], b.ledgers.map(function(l) { return l.element; }));
    }
    for (var ni = 0; ni < narrows.length; ni++) {
      var ne = narrows[ni];
      var ncCount = ne.changes.length;
      var nSel = ne.selector || ne.xpath || 'element';
      var nFp = ne.fingerprint || { tag: '', id: '', classes: [] };
      out.push({
        label: nSel + ': ' + ncCount + ' change' + (ncCount !== 1 ? 's' : ''),
        summary: nSel + ': ' + ncCount + ' style change' + (ncCount !== 1 ? 's' : ''),
        selector: nSel,
        element: {
          tag: nFp.tag || '',
          id: nFp.id || '',
          classes: (nFp.classes || []).slice(),
          text: ne.text || ''
        },
        changes: ne.changes.slice(),
        narrowOnly: true,
        screenshots: { before: null, after: null }
      });
    }
    return out;
  }

  // buildRuleEditAttachments runs the Attach-time toggle check on each pending
  // rule edit and groups pending edits on the same CSSRule object (===) into
  // one style-rule-edit attachment each.
  function buildRuleEditAttachments(runToggleAtAttach, reviewOnly, mark, staging) {
    var pending = ruleEdits.pendingRuleEdits();
    if (pending.length === 0) return { attachments: [], includedRuleEdits: [] };
    var groups = [];
    var included = [];

    for (var i = 0; i < pending.length; i++) {
      // A failed handoff must keep the full selection for a later retry.
      var re = staging ? Object.assign({}, pending[i]) : pending[i];
      var effectiveSnaps = re.memberSnapshots || [];
      var verifiedCount = undefined;
      if (runToggleAtAttach && re.targeted && !reviewOnly) {
        var matches = ruleTarget.queryPageElements(re.resolvedSelector);
        if (matches.length) {
          var checked = ruleEdits.checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, matches, [], re.original);
          if (!checked.partial) verifiedCount = checked.effective.length;
          re.losingMembers = checked.losing;
          effectiveSnaps = checked.effective.map(function(el) { return { element: el, selector: changeLedger.safeGenerateSelector(el) }; });
        }
      } else if (runToggleAtAttach && !re.targeted) {
        var liveMembers = [];
        var keepSet = [];
        for (var mi = 0; mi < effectiveSnaps.length; mi++) {
          var mel = effectiveSnaps[mi].element;
          if (mel && mel.isConnected) {
            liveMembers.push(mel);
            var mLedger = changeLedger.getLedger(mel, false);
            if (mLedger && mLedger.changes) {
              for (var mc = 0; mc < mLedger.changes.length; mc++) {
                if (mLedger.changes[mc].property === re.property && mLedger.changes[mc].overridesRuleEdit === re.id) {
                  keepSet.push(mel);
                  break;
                }
              }
            }
          }
        }
        if (liveMembers.length > 0) {
          var tRes = ruleEdits.checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, liveMembers, keepSet, re.original);
          if (!tRes.partial) verifiedCount = tRes.effective.length;
          if (!reviewOnly && tRes.losing.length > 0) {
            // Attach rechecks every ledger. Never offer edits on a previous selection.
            if (!state.editTarget && re.scope === stylesheets.ruleScope() && liveMembers.length === state.selection.length && liveMembers.every(pageSelection.isInSelection)) {
              ruleEditPanel.showRuleLosingBanner(re.property, re.current, tRes.losing, liveMembers.length, re.rule, re.scope);
            } else {
              kit.showNotice('warning', 'Rule overridden', re.property + ' on ' + re.selector +
                ' no longer wins on ' + tRes.losing.length + (tRes.losing.length === 1 ? ' previously selected element.' : ' previously selected elements.'));
            }
            var nextSnaps = [];
            for (var si = 0; si < effectiveSnaps.length; si++) {
              if (tRes.effective.indexOf(effectiveSnaps[si].element) !== -1) {
                nextSnaps.push(effectiveSnaps[si]);
              }
            }
            effectiveSnaps = nextSnaps;
            re.effectiveMembers = tRes.effective.slice();
            re.losingMembers = tRes.losing.slice();
            re.memberSnapshots = nextSnaps;
          }
          if (tRes.effective.length === 0) continue;
        }
      }

      if (reviewOnly) { included.push(re); continue; }
      var grp = null;
      for (var gi = 0; gi < groups.length; gi++) {
        if (groups[gi].rule === re.rule && groups[gi].scope === re.scope) { grp = groups[gi]; break; }
      }
      if (!grp) {
        var allMatched = ruleTarget.queryPageElements(re.resolvedSelector || re.selector);
        grp = {
          rule: re.rule,
          scope: re.scope,
          selector: re.selector,
          source: re.source,
          matches: allMatched.length || re.matches || effectiveSnaps.length,
          newRule: re.kind === 'new-rule',
          evidence: re.evidence,
          memberSnaps: [],
          memberEls: [],
          changes: []
        };
        groups.push(grp);
      }
      ruleTarget.describeLosses(re);
      if (grp.newRule) {
        effectiveSnaps = ruleTarget.queryPageElements(re.resolvedSelector).slice(0, 20).map(function(el) {
          return { element: el, selector: changeLedger.safeGenerateSelector(el) };
        });
      }
      grp.unreadable = Math.max(grp.unreadable || 0, re.unreadable || 0);
      for (var ms = 0; ms < effectiveSnaps.length; ms++) {
        if (grp.memberEls.indexOf(effectiveSnaps[ms].element) === -1) {
          grp.memberEls.push(effectiveSnaps[ms].element);
          grp.memberSnaps.push(effectiveSnaps[ms].desc || describeElementForGroup(effectiveSnaps[ms].element, effectiveSnaps[ms].selector));
        }
      }
      var tokEl = grp.memberEls.length > 0 && grp.memberEls[0] && grp.memberEls[0].isConnected ? grp.memberEls[0] : null;
      grp.changes.push({
        property: re.property,
        scope: re.scope,
        original: re.original,
        current: re.current,
        token: tokEl ? cssVariables.tokenFor(tokEl, re.current, re.property, re.scope, re.source) : '',
        fontNote: re.fontNote, tracksNote: re.tracksNote, layersOff: re.layersOff, threeDNote: re.threeDNote,
        verifiedCount: verifiedCount, overriddenBy: re.overrides.slice(0, 20), overriddenCount: re.overrides.length,
        hiddenBase: re.hiddenBase, widths: re.widths, overriddenAt: re.overriddenAt, seenAt: re.seenAt,
        source: re.source, sourceMap: re.sourceMap
      });
      included.push(re);
    }

    var atts = [], placements = [];
    for (var ai = 0; ai < groups.length; ai++) {
      var g = groups[ai];
      var cc = g.changes.length;
      var block = {
        type: g.newRule ? 'style-new-rule' : 'style-rule-edit',
        scope: g.scope,
        label: ruleEditPanel.ruleLabel(g) + ': ' + cc + ' rule change' + (cc !== 1 ? 's' : ''),
        summary: ruleEditPanel.ruleLabel(g) + ' (matches ' + g.matches + ' element' + (g.matches === 1 ? '' : 's') + ')',
        selector: g.selector,
        source: g.source,
        matches: g.matches,
        unreadable: g.unreadable,
        members: g.memberSnaps
      };
      if (g.newRule) {
        delete block.source;
        block.declarations = g.changes.map(function(ch) {
          var declaration = { property: ch.property, current: ch.current, scope: ch.scope };
          ['overriddenBy', 'overriddenCount', 'widths', 'seenAt', 'token', 'fontNote', 'tracksNote', 'layersOff', 'threeDNote'].forEach(function(key) {
            if (ch[key]) declaration[key] = ch[key];
          });
          return declaration;
        });
        block.placement = ruleTarget.placementText(g.evidence, g.changes[0].sourceMap, g.matches);
        // The mapper may still be loading when the queue is drained.
        if (g.evidence) placements.push({ block: block, evidence: g.evidence, map: g.changes[0].sourceMap });
      } else block.changes = g.changes;
      if (mark) mark(block, g.memberEls);
      atts.push(block);
    }
    return { attachments: atts, includedRuleEdits: included, placements: placements };
  }

  // Build and return a style-edit (or style-rule-edit) attachment from current changes
  function attachChanges() {
    if (changeLedger.totalPendingChanges() === 0) {
      return null;
    }

    var blocks = buildGroupedAttachments(false);
    if (blocks.length === 0) {
      var rRes = buildRuleEditAttachments(false);
      if (rRes.attachments.length > 0) return rRes.attachments[0];
      return null;
    }
    if (blocks.length === 1) {
      var first = blocks[0];
      return {
        type: 'style-edit',
        selector: first.selector,
        element: first.element,
        elements: first.elements,
        selection: first.selection,
        changes: first.changes,
        narrowOnly: first.narrowOnly,
        screenshots: first.screenshots || { before: state.beforeScreenshotId, after: null }
      };
    }
    return {
      type: 'style-edit',
      selector: state.selector,
      changes: state.changes.slice(),
      screenshots: { before: state.beforeScreenshotId, after: null }
    };
  }

  // Review is read-only. Attach checks the snapshot again before draining.
  function reviewGroups() {
    var groups = [], byHeading = Object.create(null);
    function add(selector, ch, stale, gone, excluded) {
      var scope = ch.scope || 'inline';
      var heading = selector + ' · ' + (scope === 'inline' ? 'base' : scope);
      var group = byHeading[heading];
      if (!group) {
        group = byHeading[heading] = { heading: heading, rows: [] };
        groups.push(group);
      }
      var label = ch.kind === 'revert' ? cssVariables.revertLabel(ch) : (ch.kind === 'remove' ? 'remove element · ' : '') +
        ch.property + ' ' + (ch.original === undefined ? '' : ch.original + ' → ') + ch.current;
      var statuses = [];
      function status(kind, detail) {
        statuses.push({ kind: kind, detail: detail || '' });
      }
      if (ch.hiddenBase) status('hidden');
      if (stale) status('stale', ', excluded');
      else if (excluded) status('excluded', ' (overridden on every match)');
      else if (gone) status('element left the page');
      if (ch.sourceMap && ch.sourceMap.kind === 'unmapped') {
        status('unmapped', ch.sourceMap.reason);
      }
      group.rows.push({ label: label, statuses: statuses });
    }
    if (state.frameClient) {
      state.frameClient.syncedChanges.forEach(function(ch) { add(ch.selector || (ch.elementRef && ch.elementRef.selector) || state.selector, ch); });
      return groups;
    }
    changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges()).forEach(function(l) {
      l.changes.concat(l.requests || []).forEach(function(ch) {
        add(ch.selector || l.selector || l.xpath, ch, false, l.element && !l.element.isConnected);
      });
    });
    var eligible = buildRuleEditAttachments(true, true).includedRuleEdits;
    ruleEdits.pendingRuleEdits().forEach(function(re) {
      add(ruleEditPanel.ruleLabel(re) + ' (' + re.matches + ' matches)', re, false, false, eligible.indexOf(re) < 0);
    });
    return groups;
  }

  function reviewChanges(button, changed) {
    inspectPanel.clearPanelNotice();
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    if (ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.revalidateRuleEdits('attach');
    var groups = reviewGroups();
    var pop = document.createElement('div');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Review changes');
    function cancel() { pop._closeMenu(); button.focus(); }
    var actions = ui.popover(pop, 'Review changes', cancel);
    var heading = pop.firstChild.firstChild;
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', '2');
    heading.tabIndex = -1;
    heading.style.outline = 'none'; // focus lands here only to announce the sheet
    var body = ui.body(pop);
    if (changed) body.appendChild(ui.caption('The changes have updated. Check them again before attaching.'));
    if (!groups.length) body.appendChild(ui.caption('No pending changes.'));
    var commonReason;
    groups.forEach(function(group) {
      group.rows.forEach(function(row) {
        var unmapped = row.statuses.filter(function(s) { return s.kind === 'unmapped'; })[0];
        var reason = unmapped ? unmapped.detail : '';
        if (commonReason === undefined) commonReason = reason;
        else if (reason !== commonReason) commonReason = '';
      });
    });
    if (commonReason) body.appendChild(ui.caption('Unmapped (' + commonReason + ')'));
    groups.forEach(function(group) {
      var header = body.appendChild(document.createElement('strong'));
      header.textContent = group.heading;
      header.style.cssText = 'flex:none;padding:6px 0 3px;border-bottom:1px solid ' + TOKENS.colors.border + ';overflow-wrap:anywhere';
      group.rows.forEach(function(row) {
        var line = body.appendChild(document.createElement('div'));
        line.dataset.reviewRow = '';
        line.tabIndex = 0;
        line.style.cssText = 'flex:none;display:flex;align-items:center;gap:4px;cursor:help';
        line.title = [row.label].concat(row.statuses.map(function(s) {
          return s.kind === 'unmapped' && s.detail ? 'unmapped (' + s.detail + ')' : s.kind + s.detail;
        })).join(' · ');
        line.appendChild(document.createElement('span')).textContent = row.label;
        row.statuses.forEach(function(status) {
          var chip = line.appendChild(document.createElement('span'));
          chip.dataset.reviewStatus = status.kind;
          chip.textContent = status.kind;
          if (status.kind === 'unmapped') chip.title = status.detail;
          else if (status.detail) {
            var detail = chip.appendChild(document.createElement('span'));
            if (status.kind !== 'stale') detail.dataset.reviewDetail = '';
            detail.textContent = status.detail;
          }
          chip.style.cssText = 'flex:0 0 auto;max-width:100%;box-sizing:border-box;font:600 11px/18px system-ui;padding:0 6px;border-radius:9px;' +
            (status.kind === 'unmapped' ? 'background:#f1f5f9;color:#475569' :
              status.kind === 'not previewed' ? 'background:#fef3c7;color:#92400e' : 'background:#fee2e2;color:#991b1b');
        });
      });
    });
    var back = actions.appendChild(ui.button('Cancel', cancel));
    back.dataset.reviewCancel = '';
    var attach = actions.appendChild(ui.button('Attach', function() {
      if (ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.revalidateRuleEdits('attach');
      if (JSON.stringify(groups) !== JSON.stringify(reviewGroups())) return reviewChanges(button, true);
      cancel();
      attachStyleEdits();
    }));
    attach.dataset.reviewSend = '';
    attach.style.cssText += ';background:' + TOKENS.colors.primary + ';color:white;border-color:transparent;font-weight:600';
    attach.disabled = !changeLedger.totalPendingChanges();
    ruleEditPanel.mountRuleEditDialog(pop, button);
    heading.focus();
  }

  function prepareStyleAttachments(gone, staging) {
    var blocks, rules;
    var wait = sourceRows.mapPendingSources(true, function(mark) {
      blocks = buildGroupedAttachments(gone, mark);
      rules = buildRuleEditAttachments(true, false, mark, staging);
    });
    function publish(add) {
      (rules.placements || []).forEach(function(p) { p.block.placement = ruleTarget.placementText(p.evidence, p.map, p.block.matches); });
      blocks.forEach(function(block) { add('style-edit', block); });
      rules.attachments.forEach(function(block) { add(block.type, block); });
    }
    return { wait: wait, rules: rules, publish: publish };
  }

  // Capture an "after" screenshot and add style-edit attachment(s) to the indicator
  function attachStyleEdits(gone) {
    if (state.frameClient && state.frameClient.active) {
      frameClient.sendFrameBarrier('attach');
      return;
    }
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    // Revalidate pending rule edits at Attach; any invalidated rule converts
    // immediately to per-element changes and is included below.
    if (ruleEdits.hasUnattachedRuleEdits()) {
      ruleEditChecks.revalidateRuleEdits('attach');
    }
    var pendingLedgers = changeLedger.allLedgersWithChanges();
    var pendingNarrows = changeLedger.narrowOnlyWithChanges();
    var pendingRules = ruleEdits.pendingRuleEdits();
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0) return;

    var totalChanges = changeLedger.totalPendingChanges();
    var indicator = window.__devtool_indicator;
    if (!indicator || !indicator.addAttachment) {
      // Nowhere to attach to: say so rather than drop the changes.
      console.error('[StyleEditor] agnt\'s message panel is not loaded; ' + totalChanges + ' change(s) were not attached');
      return;
    }

    // Snapshot and drain synchronously, including when close() discards
    // the editor state or a frame immediately sends another operation.
    var batch = prepareStyleAttachments(gone), wait = batch.wait, ruleRes = batch.rules;
    var attachedRuleIds = {};
    for (var ari = 0; ari < ruleRes.includedRuleEdits.length; ari++) {
      ruleRes.includedRuleEdits[ari].attached = true;
      attachedRuleIds[ruleRes.includedRuleEdits[ari].id] = true;
    }
    // After Attach, revalidation stops for attached rule edits.
    if (!ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.stopRuleEditRevalidation();

    // Undoing one of these later changes the page but not the attachment.
    // That covers multi-element steps, queued resizes and moves, state and
    // width edits, rule edits, and token edits.
    var attachedEls = [];
    for (var li = 0; li < pendingLedgers.length; li++) {
      attachedEls.push(pendingLedgers[li].element);
    }
    var attachedNarrowKeys = {};
    for (var ani = 0; ani < pendingNarrows.length; ani++) {
      attachedNarrowKeys[pendingNarrows[ani].key] = true;
    }
    for (var hi = 0; hi < state.history.length; hi++) {
      var he = state.history[hi];
      if (he.attached || he.stale) continue;
      if (he.isRuleEdit && (attachedRuleIds[he.ruleEditId] || (he.subs && he.subs.some(function(s) { return s.type === 'convert'; })))) {
        he.attached = true;
      } else if (he.narrowOnly && attachedNarrowKeys[he.narrowKey]) {
        he.attached = true;
      } else if (he.variable) {
        he.attached = true;
      } else if (he.multi && he.subs) {
        for (var si = 0; si < he.subs.length; si++) {
          if (attachedEls.indexOf(he.subs[si].elementRef) !== -1) {
            he.attached = true;
            break;
          }
        }
      } else if (attachedEls.indexOf(he.element) !== -1 && (!he.resize || he.queued)) {
        he.attached = true;
      }
      if (he.attached) he.sent = he.requests || changeLedger.attachedChangesFor(he);
    }

    for (var cl = 0; cl < state.ledgers.length; cl++) {
      state.ledgers[cl].changes = [];
      state.ledgers[cl].requests = [];
      state.ledgers[cl].originalValues = {};
      delete state.ledgers[cl].elementGone;
      delete state.ledgers[cl].goneElementDesc;
    }
    for (var nck in state.narrowOnly) {
      if (Object.prototype.hasOwnProperty.call(state.narrowOnly, nck) && state.narrowOnly[nck]) {
        state.narrowOnly[nck].changes = [];
        state.narrowOnly[nck].originalValues = {};
      }
    }
    changeLedger.syncPrimaryLedger();
    function send() {
      if (wait) {
        var index = mappingSends.indexOf(send);
        if (index < 0) return;
        mappingSends.splice(index, 1);
        wait.stop();
      }
      batch.publish(indicator.addAttachment);
      inspectPanel.updateAttachButton();
      var btn = state.panel && state.panel.querySelector('#__devtool-style-attach-btn');
      if (btn && !mappingSends.length && !changeLedger.totalPendingChanges()) {
        btn.textContent = 'Attached ' + totalChanges + ' ✓';
        setTimeout(inspectPanel.updateAttachButton, 1600);
      }
    }
    if (!wait) return send();
    send.slots = wait.slots;
    send.complete = wait.ready.then(send);
    mappingSends.push(send);
    inspectPanel.updateAttachButton();
    return send.complete;
  }

  // reactContext: the React component that renders the element and its
  // source location when React's dev build exposes it, for the AI to open
  // the component instead of searching ({component, source} or undefined).
  function reactContext(element) {
    var info = null;
    try { info = reactProps.detectReactComponent(element); } catch (e) { info = null; }
    if (!info || !info.componentName) return undefined;
    var src = '';
    if (info.source && info.source.fileName) {
      src = info.source.fileName + (info.source.lineNumber ? ':' + info.source.lineNumber : '');
    }
    return { component: info.componentName, source: src };
  }

  // attachPending: changes not attached when the editor moves to another
  // element or closes go into the message panel rather than vanish (the
  // page would still show them, with nothing on its way to the AI).
  // An element that left the page (a client-side navigation re-rendered
  // it) still has its changes attached: the user
  // made them, and the page alone no longer shows them. The attachment says
  // the element is gone, and a toast says what happened.
  function attachPending() {
    var pendingLedgers = changeLedger.allLedgersWithChanges();
    var pendingNarrows = changeLedger.narrowOnlyWithChanges();
    var pendingRules = ruleEdits.pendingRuleEdits();
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0) return;
    var goneCount = 0;
    var n = changeLedger.totalPendingChanges();
    for (var i = 0; i < pendingLedgers.length; i++) {
      if (pendingLedgers[i].element && !pendingLedgers[i].element.isConnected) goneCount++;
    }
    var gone = goneCount > 0;
    // No toast for a connected element: it would cover the page being
    // edited. The Attach button reads "Attached N" and the message panel
    // shows the attachment.
    attachStyleEdits(gone);
    if (gone) {
      var toast = window.__devtool_toast;
      var msg = n + ' change' + (n === 1 ? '' : 's') + ' to ' + (state.selector || 'the element') +
        ' were attached, though the element has left the page. Check the attachment before you send it.';
      if (toast && typeof toast.show === 'function') toast.show({ group: 'inspect', type: 'warning', title: 'Element left the page', message: msg });
      else console.warn('[StyleEditor] ' + msg);
    }
  }

  return {
    describeElementForGroup: describeElementForGroup,
    attachChanges: attachChanges,
    reviewChanges: reviewChanges,
    prepareStyleAttachments: prepareStyleAttachments,
    attachStyleEdits: attachStyleEdits,
    attachPending: attachPending
  };
});
