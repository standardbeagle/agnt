// The board's requests to the proxy: list, load, save and uploaded images.
window.__devtool_part('board/requests', [
  'board/shared', 'board/model', 'board/sanitize', 'board/render', 'board/redesign-request',
  'board/canvas'
], function(
  shared, model, sanitize, render, redesignRequest, canvas
) {
  'use strict';

  var core = window.__devtool_core;

  
  var pending = {};
  var reqCounter = 0;

  function request(action, params) {
    return new Promise(function(resolve, reject) {
      if (!core || typeof core.send !== 'function' || (core.isConnected && !core.isConnected())) {
        reject(new Error('agnt is not connected, so boards cannot be saved or opened'));
        return;
      }
      var id = 'board_' + Date.now().toString(36) + '_' + (++reqCounter);
      var timer = setTimeout(function() {
        delete pending[id];
        reject(new Error('the board ' + action + ' timed out'));
      }, 15000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      if (core.send('board_request', { request_id: id, action: action, params: params || {} }) === false) {
        clearTimeout(timer);
        delete pending[id];
        reject(new Error('agnt is not connected, so boards cannot be saved or opened'));
      }
    });
  }

  function onResponse(message) {
    if (!message || message.type !== 'board_response') return;
    var data = message.data || message;
    var p = pending[data.request_id];
    if (!p) return;
    clearTimeout(p.timer);
    delete pending[data.request_id];
    if (data.error) p.reject(new Error(data.error));
    else p.resolve(data.result);
  }
  if (core && typeof core.onMessage === 'function') core.onMessage(onResponse);

  function list() { return request('list'); }

  // ---- images ----------------------------------------------------------------
  var assetCache = {};   // path -> data URL
  var assetLoading = {}; // The review waits for the same fetch as the canvas.
  function assetURL(path) {
    if (assetCache[path]) return assetCache[path];
    if (!assetLoading[path]) {
      assetLoading[path] = request('asset_get', { path: path }).then(function(r) {
        delete assetLoading[path];
        if (r && r.data) { assetCache[path] = r.data; if (shared.ed) canvas.paint(); }
      }, function(e) {
        delete assetLoading[path];
        console.warn('[DevTool] board: image ' + path + ' could not be loaded: ' + e.message);
      });
    }
    return null;
  }

  var IMAGE_TYPES = { 'image/png': 1, 'image/jpeg': 1, 'image/gif': 1, 'image/webp': 1 };
  // uploadImage stores a File (or Blob) beside the board and resolves with its
  // asset path.
  function uploadImage(file) {
    if (!file || !IMAGE_TYPES[file.type]) return Promise.reject(new Error('Images must be PNG, JPEG, GIF or WebP'));
    if (file.size > 4 * 1024 * 1024) return Promise.reject(new Error('Images must be 4 MB or smaller'));
    return new Promise(function(resolve, reject) {
      var r = new FileReader();
      r.onload = function() { resolve(r.result); };
      r.onerror = function() { reject(new Error('the image could not be read')); };
      r.readAsDataURL(file);
    }).then(function(dataURL) {
      return request('asset_put', { data: dataURL }).then(function(res) {
        if (!res || typeof res.path !== 'string' || !sanitize.ASSET_RE.test(res.path)) throw new Error('Upload returned an invalid board asset path.');
        assetCache[res.path] = dataURL;
        return res.path;
      });
    });
  }
  // uploadInto uploads a file for a board and applies the result to it. The
  // board counts as uploading until apply returns, so a save that waits on
  // uploadsDone sees the image in the design. apply throws when the result no
  // longer fits, which fails the upload for anyone waiting on it.
  function uploadInto(board, file, apply) {
    board.uploads = (board.uploads || 0) + 1;
    function settle(error) {
      board.uploads--;
      if (error) board.uploadError = error;
      if (board.uploads) return;
      var failed = board.uploadError, waiters = board.uploadWaiters || [];
      board.uploadError = null;
      board.uploadWaiters = [];
      // After the caller's own error message, so the waiter's is the one left.
      setTimeout(function() { waiters.forEach(function(done) { done(failed); }); }, 0);
    }
    return uploadImage(file).then(apply).then(function(value) { settle(null); return value; },
      function(error) { settle(error); throw error; });
  }

  // uploadsDone resolves once no upload is pending, with the last error if
  // one failed. Each upload is bounded by the request timeout.
  function uploadsDone(board) {
    if (!board.uploads) return Promise.resolve(null);
    return new Promise(function(resolve) { (board.uploadWaiters = board.uploadWaiters || []).push(resolve); });
  }
  function imageNode(path, alt) { return model.node('image', { src: path, text: alt || '', style: {} }); }

  function load(slug) {
    return request('get', { slug: slug }).then(function(doc) { return model.normalize(doc); });
  }

  function save(doc, opts) {
    opts = opts || {};
    var d = model.normalize(doc);
    if (d.redesign) d.redesign = Object.assign({}, d.redesign, { diff: redesignRequest.redesignDiff(d) });
    var slug = opts.slug || render.slugify(d.name);
    return Promise.resolve(opts.png || null).then(function(png) {
      return request('save', { slug: slug, doc: d, html: render.toHTML(d), png: png || '', expectedModified: opts.expectedModified });
    });
  }

  return {
    request: request,
    list: list,
    assetCache: assetCache,
    assetLoading: assetLoading,
    assetURL: assetURL,
    IMAGE_TYPES: IMAGE_TYPES,
    uploadImage: uploadImage,
    uploadInto: uploadInto,
    uploadsDone: uploadsDone,
    imageNode: imageNode,
    load: load,
    save: save
  };
});
