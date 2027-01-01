// Speaking an annotation.
window.__devtool_part('sketch/voice-notes', [
  'sketch/drawing-state', 'sketch/text-font', 'sketch/sketch-elements', 'sketch/text-editing',
  'sketch/history', 'sketch/gestures', 'sketch/painting', 'sketch/session'
], function(
  drawingState, textFont, sketchElements, textEditing, history, gestures, painting, session
) {
  'use strict';

  var T = window.__devtoolTokens || null;
  var SK_Z = T ? T.z : { overlay: 2147483600, annotation: 2147483620, panel: 2147483644, toast: 2147483645, critical: 2147483647 };
  function kit() { return window.__devtoolKit || null; }

  
  function toggleVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    if (drawingState.sketchState.isVoiceListening) stopVoiceAnnotation();
    else startVoiceAnnotation();
  }

  function startVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    voice.init({
      onResult: handleVoiceResult,
      onError: handleVoiceError,
      onStateChange: handleVoiceStateChange
    });
    drawingState.sketchState.voiceAnnotationPos = {
      x: window.innerWidth / 2 - 50,
      y: window.innerHeight / 2
    };
    voice.start('annotate', drawingState.sketchState.voiceAnnotationPos);
    drawingState.sketchState.isVoiceListening = true;
    updateVoiceButtonState();
    showVoiceIndicator();
  }

  function stopVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    voice.stop();
    drawingState.sketchState.isVoiceListening = false;
    updateVoiceButtonState();
    hideVoiceIndicator();
  }

  function handleVoiceResult(result) {
    if (!result.isFinal) {
      updateVoiceIndicator(result.transcript);
      return;
    }
    if (result.transcript && result.transcript.trim()) {
      var pos = drawingState.sketchState.voiceAnnotationPos || { x: 100, y: 100 };
      var textEl = sketchElements.createElement('text', { x: pos.x, y: pos.y, text: result.transcript.trim(), fontFamily: textFont.HAND_FAMILY });
      textEl.role = 'note';
      textEditing.measureTextEl(textEl);
      sketchElements.addElement(textEl);
      painting.render();
      drawingState.sketchState.voiceAnnotationPos.y += textEl.fontSize + 10;
    }
    stopVoiceAnnotation();
  }

  function handleVoiceError(error) {
    console.error('[DevTool Sketch] Voice error:', error);
    stopVoiceAnnotation();
    hideVoiceIndicator();
    showVoiceIndicator('Error: ' + (error.message || error.error));
    setTimeout(hideVoiceIndicator, 3000);
  }

  function handleVoiceStateChange(state) {
    drawingState.sketchState.isVoiceListening = state.listening;
    updateVoiceButtonState();
    if (!state.listening) hideVoiceIndicator();
  }

  function updateVoiceButtonState() {
    var b = drawingState.sketchState.voiceBtn;
    if (!b) return;
    b.setAttribute('aria-pressed', drawingState.sketchState.isVoiceListening ? 'true' : 'false');
    b.title = drawingState.sketchState.isVoiceListening ? 'Stop dictating (listening…)' : 'Dictate a note';
  }

  function showVoiceIndicator(text) {
    if (!drawingState.sketchState.container) return;
    var existing = drawingState.sketchState.container.querySelector('#__devtool-voice-indicator');
    if (existing) {
      if (text) existing.lastChild.textContent = text;
      return;
    }
    var indicator = document.createElement('div');
    indicator.id = '__devtool-voice-indicator';
    indicator.className = 'agnt-hint';
    indicator.style.cssText = 'top: 80px; bottom: auto; z-index: ' + SK_Z.critical;
    var k = kit();
    if (k) indicator.appendChild(k.icon('message', 16));
    var label = document.createElement('span');
    label.textContent = text || 'Listening…';
    indicator.appendChild(label);
    drawingState.sketchState.container.appendChild(indicator);
  }

  function updateVoiceIndicator(text) {
    var indicator = drawingState.sketchState.container ? drawingState.sketchState.container.querySelector('#__devtool-voice-indicator') : null;
    if (indicator && indicator.lastChild) indicator.lastChild.textContent = text || 'Listening…';
  }

  function hideVoiceIndicator() {
    var indicator = drawingState.sketchState.container ? drawingState.sketchState.container.querySelector('#__devtool-voice-indicator') : null;
    if (indicator && indicator.parentNode) indicator.parentNode.removeChild(indicator);
  }

  // Listen for voice commands from voice module
  document.addEventListener('devtool-voice-command', function(e) {
    if (!drawingState.sketchState.isActive) return;
    var cmd = e.detail;
    if (cmd.tool) {
      gestures.setTool(cmd.tool);
    } else if (cmd.action) {
      switch (cmd.action) {
        case 'undo': history.undo(); break;
        case 'redo': history.redo(); break;
        case 'save': session.saveAndSend(); break;
        case 'clear': history.clearAll(); break;
        case 'close': session.close(); break;
        case 'selectAll': history.selectAll(); break;
        case 'delete': history.deleteSelected(); break;
      }
    } else if (cmd.color) {
      drawingState.sketchState.strokeColor = cmd.color;
      sketchElements.updateSelectedElements({ strokeColor: cmd.color });
    } else if (cmd.strokeWidth) {
      drawingState.sketchState.strokeWidth = cmd.strokeWidth;
      sketchElements.updateSelectedElements({ strokeWidth: cmd.strokeWidth });
    }
    painting.render();
  });

  return {
    toggleVoiceAnnotation: toggleVoiceAnnotation
  };
});
