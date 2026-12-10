// The replay worker: matches a page's fetch/XHR against a scenario's
// recordings (worker_bundle.go embeds it). It mirrors the CDP matcher in
// fetch_replay.go: recKey/matchKey, splitPathQuery, queryValuesOf and
// queryDiff (query.go), volatileBodyValue, and take's order (each recording
// answers as many requests as it was recorded for, then the last matching one
// keeps answering). testdata/query_match_cases.json is read by a Go test and
// a vitest test (internal/proxy/scripts/jstest/replay-worker-query.test.js),
// so the two matchers agree on query values.
//
// It MUST contain no backtick and no literal percent character (the bundle
// carries it inside a Go raw string): write a percent as \x25.
var QUEUES = {}, BLOBS = {}, PRESET = '', VERSION = 0, IGNORE_QUERY = [];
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
// unescapeQuery is Go's url.QueryUnescape: "+" is a space, a percent must
// start two hex digits. undefined when it does not.
function unescapeQuery(s){
  s=s.replace(/\+/g,' ');
  if(/\x25(?![0-9a-fA-F]{2})/.test(s)) return undefined;
  try { return decodeURIComponent(s); } catch(e){ return s; }
}
// parseQuery is Go's url.ParseQuery: null when the query does not parse
// (a semicolon in a key, a bad escape), else an object of value arrays in
// order. The "_" cache-buster is dropped, as splitPathQuery drops it.
function parseQuery(q){
  var vals={}, n=0, bad=false;
  q.split('&').forEach(function(kv){
    if(!kv) return;
    if(kv.indexOf(';')>=0){ bad=true; return; }
    var i=kv.indexOf('='), k=i>=0?kv.slice(0,i):kv, v=i>=0?kv.slice(i+1):'';
    k=unescapeQuery(k); v=unescapeQuery(v);
    if(k===undefined||v===undefined){ bad=true; return; }
    if(!Object.prototype.hasOwnProperty.call(vals,k)){ vals[k]=[]; n++; }
    vals[k].push(v);
  });
  if(bad) return null;
  if(Object.prototype.hasOwnProperty.call(vals,'_')){ delete vals['_']; n--; }
  return n?vals:null;
}
// splitURL is the request's origin (when not the page's), templated path
// and parsed query.
function splitURL(rawURL, pageOrigin){
  var origin=originOf(rawURL, pageOrigin);
  if(!pageOrigin || origin===pageOrigin) origin='';
  rawURL=stripOrigin(rawURL);
  var path=rawURL, query='';
  var i=rawURL.indexOf('?'); if(i>=0){ path=rawURL.slice(0,i); query=rawURL.slice(i+1); }
  return {origin:origin, path:templatePath(path), query:query?parseQuery(query):null};
}
function buildKey(method, rawURL, bodySig, pageOrigin){
  var u=splitURL(rawURL, pageOrigin), origin=u.origin, path=u.path;
  var keys=u.query?Object.keys(u.query):[];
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
// Query values (query.go). A recording without kept values (saved before
// they were) matches on its keys alone.
var VOLATILE_QUERY_KEYS = {'_':1, 'ver':1, '_t':1, '_ts':1, 'ts':1, 'timestamp':1,
  'nocache':1, 'cachebuster':1, 'cache_buster':1, 'cb':1, '_dc':1};
var REDACTED_JWT = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJyZWRhY3RlZCI6ImFnbnQifQ.redacted';
function queryIgnored(key){
  var k=key.toLowerCase();
  if(VOLATILE_QUERY_KEYS[k]===1 || k.indexOf('nonce')>=0) return true;
  for(var i=0;i<IGNORE_QUERY.length;i++){
    if(String(IGNORE_QUERY[i]).trim().toLowerCase()===k) return true;
  }
  return false;
}
function isRedactedValue(v){ return v.indexOf('[redacted:')>=0 || v.indexOf(REDACTED_JWT)>=0; }
function isEpochString(s){
  if(!/^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$/.test(s)) return false;
  var v=Number(s);
  return (v>=1e9 && v<1e10) || (v>=1e12 && v<1e13);
}
function randomIDToken(v){ return /^[A-Za-z0-9_-]{10,64}$/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v); }
// volatileQueryValue is volatileBodyValue (fetch_replay.go) for two strings.
function volatileQueryValue(key, rs, as){
  var iso=/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$/;
  if(iso.test(rs) && iso.test(as)) return true;
  if(/(id|uuid|guid|nonce|key)$/i.test(key)){
    var uuid=/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    if(uuid.test(rs) && uuid.test(as)) return true;
    if(randomIDToken(rs) && randomIDToken(as)) return true;
    if(key.toLowerCase().indexOf('nonce')>=0 && rs!=='' && as!=='') return true;
  }
  if(/time|stamp|date|epoch|millis|^ts$|_ts$|_at$/i.test(key) || /[a-z]At$/.test(key)){
    return isEpochString(rs) && isEpochString(as);
  }
  return false;
}
// queryDiff returns the recorded query keys whose values the request does
// not match, sorted; empty when it matches.
function queryDiff(r, actual){
  var rq=r.match.query, diff=[];
  if(!rq) return diff;
  actual=actual||{};
  Object.keys(rq).forEach(function(k){
    if(queryIgnored(k)) return;
    var rvs=rq[k]||[], avs=Object.prototype.hasOwnProperty.call(actual,k)?actual[k]:[];
    if(avs.length!==rvs.length){ diff.push(k); return; }
    for(var i=0;i<rvs.length;i++){
      if(rvs[i]!==avs[i] && !isRedactedValue(rvs[i]) && !volatileQueryValue(k, rvs[i], avs[i])){ diff.push(k); return; }
    }
  });
  diff.sort();
  return diff;
}
// take picks the recording that answers a request (fetch_replay.go take):
// the first in recorded order whose query values match and that has answers
// left; once all are used, the last matching one keeps answering.
function take(m){
  var q=QUEUES[buildKey(m.method, m.url, m.bodySig||'', m.pageOrigin||'')];
  if(!q) return null;
  var query=splitURL(m.url, m.pageOrigin||'').query, last=null;
  for(var i=0;i<q.length;i++){
    var c=q[i];
    if(queryDiff(c.rec, query).length) continue;
    if(c.left>0){ c.left--; return c.rec; }
    last=c;
  }
  return last?last.rec:null;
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
    IGNORE_QUERY=m.payload.ignoreQuery||[];
    (m.payload.recordings||[]).forEach(function(r){
      var k=recKey(r); QUEUES[k]=QUEUES[k]||[];
      QUEUES[k].push({rec:r, left:Math.max(1, r.hits||1)});
    });
    return;
  }
  if(m.type==='match'){
    var r=take(m);
    if(!r){ self.postMessage({type:'reply', id:m.id, miss:true}); return; }
    var body=BLOBS[r.body_ref]||'';
    var mut=mutate(r.status, body);
    self.postMessage({type:'reply', id:m.id, status:mut.status, body:mut.body, headers:r.headers||{}});
  }
};
