// Runs in each sample page ahead of agnt's bundle. A static site has no server
// to hold agnt's control socket, so that one address connects to the engine in
// this tab. Every other WebSocket is the browser's own.
(function () {
  'use strict';
  var Real = window.WebSocket, host = window;
  while (!host.__agntLive && host !== host.parent) host = host.parent;
  function Live(url, protocols) {
    if (new URL(url, location.href).pathname !== '/__devtool_metrics') return protocols === undefined ? new Real(url) : new Real(url, protocols);
    var s = new EventTarget(), ch = new MessageChannel(), port = ch.port1;
    s.url = String(url); s.readyState = 0; s.binaryType = 'blob'; s.bufferedAmount = 0; s.extensions = ''; s.protocol = '';
    function emit(type, init) {
      var ev = type === 'message' ? new MessageEvent(type, init) : type === 'close' ? new CloseEvent(type, init) : new Event(type);
      if (typeof s['on' + type] === 'function') s['on' + type](ev);
      s.dispatchEvent(ev);
    }
    s.send = function (d) {
      if (s.readyState === 0) throw new DOMException('Still connecting', 'InvalidStateError');
      if (s.readyState !== 1) return;
      if (d instanceof Blob) d.arrayBuffer().then(function (b) { port.postMessage(b); });
      else port.postMessage(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d);
    };
    s.close = function () { if (s.readyState < 2) { s.readyState = 2; port.postMessage(null); } };
    port.onmessage = function (ev) {
      if (ev.data === true) { s.readyState = 1; emit('open'); }
      else if (ev.data === null) { s.readyState = 3; port.close(); emit('close', { code: 1000, wasClean: true }); }
      else emit('message', { data: ev.data });
    };
    addEventListener('pagehide', s.close);
    // A page the library crawl reads is not a session: its socket never opens.
    if (host.__agntLive && !window.__agntLiveCrawl) host.__agntLive.socket(ch.port2);
    return s;
  }
  Live.prototype = Real.prototype;
  Live.CONNECTING = 0; Live.OPEN = 1; Live.CLOSING = 2; Live.CLOSED = 3;
  window.WebSocket = Live;
})();
