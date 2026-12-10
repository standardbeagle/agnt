package replaytest

import (
	"encoding/json"
	"fmt"
)

// bundlePayload is the JSON handed to the in-page worker at boot.
type bundlePayload struct {
	Recordings   []Recording       `json:"recordings"`
	Blobs        map[string]string `json:"blobs"`
	ActivePreset string            `json:"activePreset"`
	// Version is the scenario's version: it selects the path-templating
	// rule (TemplatePathFor).
	Version int `json:"version"`
}

// GenerateBundle returns the full JavaScript (shim + worker) to inject for a
// replay session in a browser agnt does not drive (a future grid or preload
// lane). agnt's own driver does not use it: it answers requests over CDP
// (fetch_replay.go), which no page CSP can block. Pure function: same inputs
// -> same output.
//
// Limits of the in-page path: it replaces fetch and XMLHttpRequest only (no
// documents, form posts, or worker traffic), matches a request body by its
// signature only, and a page whose CSP forbids blob: workers stops it; each
// request then fails within ASK_TIMEOUT_MS with an error recorded in
// window.__rt_errors, instead of hanging.
//
// The main-thread shim overrides window.fetch and window.XMLHttpRequest to
// delegate every request to a Web Worker (created from a Blob) that holds the
// recordings, the matcher queues, and the fuzz mutator. The worker source is
// embedded as a JSON-quoted JS string literal so it can be carried inside a Go
// raw-string template without backtick/escape collisions.
func GenerateBundle(s *Scenario, preset string) (string, error) {
	payload := bundlePayload{Recordings: s.Recordings, Blobs: s.Blobs, ActivePreset: preset, Version: s.Version}
	if payload.Blobs == nil {
		payload.Blobs = map[string]string{}
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	wsrc, err := json.Marshal(workerJS)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(bundleTemplate, string(data), string(wsrc)), nil
}

// bundleTemplate is the main-thread shim. First %s = boot payload JSON, second
// %s = JSON-quoted worker source string. Any literal percent must be %%.
const bundleTemplate = `(function(){
  var PAYLOAD = %s;
  var workerSrc = %s;
  // ASK_TIMEOUT_MS bounds one request's wait for the worker. A page whose CSP
  // forbids blob: workers (worker-src 'self') never starts it, and every
  // fetch would otherwise wait forever.
  var ASK_TIMEOUT_MS = 10000;
  var pending = {}, seq = 0, broken = '';
  function replayError(msg){
    try { (window.__rt_errors = window.__rt_errors || []).push(msg); } catch(e) {}
    try { console.error(msg); } catch(e) {}
    return new TypeError(msg);
  }
  function breakAll(msg){
    broken = msg;
    for (var id in pending){ var cb = pending[id]; delete pending[id]; cb({error: msg}); }
  }
  var worker = null;
  try {
    var blob = new Blob([workerSrc], {type:'application/javascript'});
    worker = new Worker(URL.createObjectURL(blob));
    worker.onerror = function(){ breakAll('agnt replay: the replay worker failed to start (a Content-Security-Policy worker-src that forbids blob: workers blocks it)'); };
    worker.postMessage({type:'init', payload: PAYLOAD});
    worker.onmessage = function(e){
      var m = e.data;
      if(m && m.type === 'reply'){
        var cb = pending[m.id];
        if(cb){ delete pending[m.id]; cb(m); }
      }
    };
  } catch(e) {
    broken = 'agnt replay: the replay worker could not be created: ' + (e && e.message || e);
  }

  function sigOf(body){
    var c = (window.crypto || self.crypto);
    if(!body || !c || !c.subtle) return Promise.resolve('');
    var bytes = new TextEncoder().encode(body);
    return c.subtle.digest('SHA-256', bytes).then(function(buf){
      var a = new Uint8Array(buf), s = '';
      for(var i=0;i<8;i++){ var h = a[i].toString(16); if(h.length < 2){ h = '0'+h; } s += h; }
      return s;
    });
  }

  // ask resolves with the worker's reply, or rejects with an error that is
  // also recorded in window.__rt_errors: the worker is broken, or did not
  // answer within ASK_TIMEOUT_MS.
  function ask(method, url, body){
    return sigOf(typeof body === 'string' ? body : '').then(function(sig){
      return new Promise(function(resolve, reject){
        if(broken){ reject(replayError(broken)); return; }
        var id = ++seq;
        var timer = setTimeout(function(){
          if(!pending[id]) return;
          delete pending[id];
          reject(replayError('agnt replay: no answer from the replay worker within ' + ASK_TIMEOUT_MS + 'ms for ' + method + ' ' + url));
        }, ASK_TIMEOUT_MS);
        pending[id] = function(m){
          clearTimeout(timer);
          if(m && m.error){ reject(replayError(m.error)); return; }
          resolve(m);
        };
        worker.postMessage({type:'match', id:id, method:method, url:url, bodySig:sig, pageOrigin:(typeof location !== 'undefined' ? location.origin : '')});
      });
    });
  }

  // A null-body status cannot carry a body, not even an empty one: the
  // Response constructor throws a TypeError for one, which would turn every
  // recorded 204 (DELETE/PUT) or 304 (revalidated GET) into a rejected fetch.
  function nullBodyStatus(s){ return s === 204 || s === 205 || s === 304; }

  var origFetch = window.fetch;
  window.fetch = function(input, init){
    var url = (typeof input === 'string') ? input : (input && input.url) || '';
    var method = (init && init.method) || (input && input.method) || 'GET';
    var body = (init && init.body) || '';
    return ask(method, url, typeof body === 'string' ? body : '').then(function(r){
      if(r.miss){
        return new Response('{"__replay_miss":true}', {status:599, headers:{'content-type':'application/json'}});
      }
      return new Response(nullBodyStatus(r.status) ? null : r.body, {status:r.status, headers:r.headers||{}});
    });
  };
  window.fetch.__replay_orig = origFetch;

  var OrigXHR = window.XMLHttpRequest;
  function ReplayXHR(){
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.response = '';
    this.onreadystatechange = null;
    this.onload = null;
    this._method = 'GET';
    this._url = '';
  }
  ReplayXHR.prototype.open = function(method, url){
    this._method = method || 'GET';
    this._url = url || '';
    this.readyState = 1;
    if(this.onreadystatechange) this.onreadystatechange();
  };
  ReplayXHR.prototype.setRequestHeader = function(){};
  ReplayXHR.prototype.getAllResponseHeaders = function(){ return ''; };
  ReplayXHR.prototype.send = function(body){
    var self = this;
    ask(self._method, self._url, typeof body === 'string' ? body : '').then(function(r){
      if(r.miss){
        self.status = 599;
        self.responseText = '{"__replay_miss":true}';
      } else {
        self.status = r.status;
        self.responseText = r.body;
      }
      self.response = self.responseText;
      self.readyState = 4;
      if(self.onreadystatechange) self.onreadystatechange();
      if(self.onload) self.onload();
    }, function(){
      self.status = 0;
      self.readyState = 4;
      if(self.onreadystatechange) self.onreadystatechange();
      if(self.onerror) self.onerror();
    });
  };
  ReplayXHR.prototype.abort = function(){};
  ReplayXHR.__replay_orig = OrigXHR;
  window.XMLHttpRequest = ReplayXHR;

  window.__replay_active = true;
})();`

// workerJS is the Web Worker source. It MUST contain no backtick and no literal
// percent character (so the JSON-quoted form is safe inside fmt.Sprintf). It
// mirrors match.go's recKey/buildKey and the six fuzz presets from fuzz.go.
// buildKey drops scheme, host and fragment first, as the recorder's
// splitPathQuery does: recordings are keyed by path, while Request.url and many
// app fetches are absolute. A request to an origin other than the page's keeps
// that origin in its key (originOf, mirroring recorder.go), so it matches only
// a recording of the same origin. A match message without pageOrigin (an older
// shim) keys every request by path.
const workerJS = `
var QUEUES = {}, BLOBS = {}, PRESET = '', VERSION = 0;
function isOpaqueID(s){
  if (!/^[0-9A-Za-z_-]{8,}$/.test(s)) return false;
  var d = (s.match(/[0-9]/g)||[]).length, l = (s.match(/[A-Za-z]/g)||[]).length;
  return d >= 2 && l >= 1;
}
function templatePath(p){ return p.split('/').map(function(s){
  if (s === '') return s;
  if (/^eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$/.test(s)) return ':jwt';
  if (VERSION < 2) return (/^([0-9]+|[0-9a-zA-Z-]{12,})$/.test(s)) ? ':id' : s;
  if (/^[0-9]+$/.test(s) || /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(s) || isOpaqueID(s)) return ':id';
  return s; }).join('/'); }
function stripOrigin(u){
  var h=u.indexOf('#'); if(h>=0) u=u.slice(0,h);
  var m=/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/[^\/?]*/.exec(u);
  if(m){ u=u.slice(m[0].length); if(u.charAt(0)!=='/') u='/'+u; }
  return u;
}
function originOf(u, pageOrigin){
  var m=/^([a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^\/?#]*)/.exec(u);
  if(!m) return '';
  var scheme=m[1]||((pageOrigin||'').split('//')[0])||'';
  return (scheme.toLowerCase())+'//'+m[2].toLowerCase();
}
function buildKey(method, rawURL, bodySig, pageOrigin){
  var origin=originOf(rawURL, pageOrigin);
  if(!pageOrigin || origin===pageOrigin) origin='';
  rawURL=stripOrigin(rawURL);
  var path=rawURL, query='';
  var i=rawURL.indexOf('?'); if(i>=0){ path=rawURL.slice(0,i); query=rawURL.slice(i+1); }
  path=templatePath(path);
  var keys=[];
  if(query){ query.split('&').forEach(function(kv){ var k=kv.split('=')[0]; if(k && k!=='_') keys.push(k); }); }
  keys.sort();
  var key=method.toUpperCase()+' '+origin+path;
  if(keys.length) key+=' ?'+keys.join(',');
  if(bodySig) key+=' #'+bodySig;
  return key;
}
function recKey(r){
  var keys=(r.match.query_keys||[]).slice().sort();
  var key=r.match.method.toUpperCase()+' '+(r.match.origin||'')+templatePath(r.match.path);
  if(keys.length) key+=' ?'+keys.join(',');
  if(r.request_body_sig) key+=' #'+r.request_body_sig;
  return key;
}
function mutate(status, body){
  if(!PRESET) return {status:status, body:body};
  try {
    if(PRESET==='http_error') return {status:500, body:'{"error":"injected"}'};
    if(PRESET==='truncated_json') return {status:status, body: body.slice(0, Math.max(1, body.length/2|0))};
    var v=JSON.parse(body);
    if(PRESET==='empty_array'){ v=(function e(x){ if(Array.isArray(x)) return []; if(x&&typeof x==='object'){ for(var k in x) x[k]=e(x[k]); } return x; })(v); }
    if(PRESET==='null_fields'){ if(v&&typeof v==='object'){ for(var k in v) v[k]=null; } }
    if(PRESET==='reordered'&&Array.isArray(v)) v.reverse();
    if(PRESET==='type_flip'&&v&&typeof v==='object'){ for(var k in v){ if(typeof v[k]==='number') v[k]='flipped'; else if(typeof v[k]==='string') v[k]=v[k].length; } }
    return {status:status, body:JSON.stringify(v)};
  } catch(e){ return {status:status, body:body}; }
}
self.onmessage=function(e){
  var m=e.data;
  if(m.type==='init'){
    PRESET=m.payload.activePreset||''; BLOBS=m.payload.blobs||{}; VERSION=m.payload.version||0;
    (m.payload.recordings||[]).forEach(function(r){
      var k=recKey(r); var n=r.hits||1; QUEUES[k]=QUEUES[k]||[];
      for(var i=0;i<n;i++) QUEUES[k].push(r);
    });
    return;
  }
  if(m.type==='match'){
    var k=buildKey(m.method, m.url, m.bodySig||'', m.pageOrigin||'');
    var q=QUEUES[k];
    if(!q||!q.length){ self.postMessage({type:'reply', id:m.id, miss:true}); return; }
    var r=q.shift();
    var body=BLOBS[r.body_ref]||'';
    var mut=mutate(r.status, body);
    self.postMessage({type:'reply', id:m.id, status:mut.status, body:mut.body, headers:r.headers||{}});
  }
};`
