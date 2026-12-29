package mocks

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// loopbackURL refuses any URL that is not http(s) on this machine.
func loopbackURL(raw string) error { return checkLoopback(raw, false) }

// loopbackWebhook is loopbackURL for a webhook target, which may carry
// basic-auth credentials: they are sent as the Authorization header (net/http
// does that for a URL with userinfo) and shown only redacted.
func loopbackWebhook(raw string) error { return checkLoopback(raw, true) }

func checkLoopback(raw string, userinfo bool) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("%q is not an http URL", redactedURL(raw))
	}
	if u.User != nil && !userinfo {
		return fmt.Errorf("%q has credentials in it", u.Redacted())
	}
	if !loopbackHost(u.Host) {
		return fmt.Errorf("%q is not on this machine. Mocks only talk to localhost", u.Redacted())
	}
	return nil
}

// redactedURL shows a URL with its password, if any, as xxxxx.
func redactedURL(raw string) string {
	if u, err := url.Parse(raw); err == nil && u.User != nil {
		return u.Redacted()
	}
	return raw
}

func loopbackHost(hostport string) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.TrimSuffix(strings.Trim(host, "[]"), ".")
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

type ctxKey int

const (
	ctxReq ctxKey = iota
	ctxCall
)

// ServeHTTP answers a request on the service's own listener.
func (srv *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// A page elsewhere can point a name it controls at 127.0.0.1; the Host
	// header gives it away.
	if !loopbackHost(r.Host) {
		http.Error(w, "agnt mock: this server answers only as localhost", http.StatusMisdirectedRequest)
		return
	}
	if o := r.Header.Get("Origin"); o != "" {
		// "null" is a sandboxed frame, a file: page or a data: URL: nothing
		// that is the app or a mock page, and anything can make it.
		u, err := url.Parse(o)
		if o == "null" || err != nil || (u.Scheme != "http" && u.Scheme != "https") || !loopbackHost(u.Host) {
			http.Error(w, "agnt mock: refused a request from the web page "+o, http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", o)
		h.Set("Vary", "Origin")
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", r.Header.Get("Access-Control-Request-Method"))
			if v := r.Header.Get("Access-Control-Request-Headers"); v != "" {
				h.Set("Access-Control-Allow-Headers", v)
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	srv.Serve(w, r)
}

// Serve answers a request whose caller has already been checked: the proxy
// hands the browser stand-ins' calls straight here.
func (srv *Server) Serve(w http.ResponseWriter, r *http.Request) {
	began := time.Now()
	gen := srv.set.logGen.Load() // a call that outlives a reset is not logged into the new one
	call := &Call{CrawlNonce: r.Header.Get("X-Agnt-Crawl-Run"), At: srv.set.Now().UTC().Format(time.RFC3339Nano), Service: srv.cfg.Name, Method: r.Method, Path: redact(r.URL.RequestURI())}
	q := &Req{Request: r, Query: r.URL.Query(), Path: map[string]string{}, Form: map[string]any{}}
	reply, refused := srv.checkRequest(q, call)
	if !refused && (srv.serveScript(w, r) || srv.serveTracked(w, r)) {
		return
	}
	var lost bool
	defer func() {
		call.Millis = time.Since(began).Milliseconds()
		call.Notes = q.notes
		for i := range call.Notes {
			call.Notes[i] = redact(call.Notes[i])
		}
		if srv.set.logGen.Load() == gen {
			srv.set.record(call)
		}
		if lost {
			// The caller sees the connection close with no answer. Only once the
			// call is logged: a quick retry would otherwise come before it.
			panicAfter(w)
		}
	}()
	if !refused {
		reply, lost = srv.answer(q, call)
	}
	call.Request = describe(q)
	if q.unsupported {
		call.Supported = false
	}
	if lost {
		return
	}
	call.Status = reply.Status
	body, ctype := reply.Raw, reply.Type
	if body == nil && reply.Body != nil {
		body, ctype = jsonBytes(reply.Body), "application/json"
	}
	call.Response = redactClip(string(body), maxLogged)
	if strings.HasPrefix(ctype, "text/html") {
		call.Response = fmt.Sprintf("(a page, %d bytes)", len(body))
	}
	for k, v := range reply.Header {
		if srv.cfg.File != "" && !customHeaderOK(k) {
			q.Note("header %s left out: a project's own mock may not set it", clip(k, 60))
			continue
		}
		w.Header().Set(k, v)
	}
	if ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	if srv.cfg.File != "" {
		// A project's own mock is not reviewed by agnt allow, and through the
		// proxy it answers on the app's origin, where a page counts as the
		// trusted local browser. Whatever it serves is inert there.
		w.Header().Set("Content-Security-Policy", "sandbox")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}
	w.Header().Set("X-Agnt-Mock", srv.cfg.Name)
	w.WriteHeader(reply.Status)
	w.Write(body)
}

// customHeaderOK says whether a project's own mock may set a header. Cookies
// would land on the app's origin (a cookie is not bound to a port), and the
// rest would undo the protections Serve adds.
func customHeaderOK(k string) bool {
	switch http.CanonicalHeaderKey(k) {
	case "Set-Cookie", "Clear-Site-Data", "Content-Security-Policy", "Content-Security-Policy-Report-Only", "X-Content-Type-Options",
		"Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Service-Worker-Allowed", "Refresh":
		return false
	}
	return true
}

// panicAfter drops the connection with no response. A writer that cannot be
// hijacked (the dev proxy's, or a test recorder) is aborted instead: net/http
// closes the connection on http.ErrAbortHandler without logging it. Writing
// any status would tell the caller the request arrived.
func panicAfter(w http.ResponseWriter) {
	if h, ok := w.(http.Hijacker); ok {
		if conn, _, err := h.Hijack(); err == nil {
			conn.Close()
			return
		}
	}
	panic(http.ErrAbortHandler)
}

// checkRequest runs before any provider operation, script or tracking redirect.
func (srv *Server) checkRequest(q *Req, call *Call) (Reply, bool) {
	limit := maxBody
	if bl, ok := srv.prov.(bodyLimiter); ok {
		limit = bl.bodyLimit(q.URL.Path)
	}
	raw, err := io.ReadAll(io.LimitReader(q.Body, int64(limit)+1))
	if err != nil {
		return srv.prov.Fail(q, FailBadBody, 400, "the request body could not be read"), true
	}
	if len(raw) > limit {
		return srv.prov.Fail(q, FailBadBody, 413, fmt.Sprintf("the request body is over the limit of %d bytes", limit)), true
	}
	if m := liveKey(q.Header, q.URL.RequestURI(), raw); m != "" {
		// A percent-encoded key can evade plain-text redaction.
		call.Path = "(live key removed)"
		call.CrawlNonce = ""
		if f := srv.set.onLiveKey.Load(); f != nil {
			(*f)(srv.cfg.Name, m)
		}
		q.Note("refused: a live key (%s…)", m)
		return srv.prov.Fail(q, FailRefused, 401, "agnt mock: this is a live key ("+m+"…). Mocks never accept live keys. Use a test key; any value starting with the test prefix works here"), true
	}
	q.Raw = raw
	return Reply{}, false
}

// answer handles an admitted request. lost means the caller gets no response.
func (srv *Server) answer(q *Req, call *Call) (reply Reply, lost bool) {
	if err := q.decode(); err != nil {
		return srv.prov.Fail(q, FailBadBody, 400, err.Error()), false
	}

	srv.mu.Lock()
	broken := ""
	if c, ok := srv.prov.(*custom); ok {
		c.refresh()
		broken = c.broken
	}
	op, params := srv.match(q.Method, q.URL.EscapedPath())
	srv.mu.Unlock()
	if broken != "" {
		q.Note("%s is not usable: %s", srv.cfg.File, broken)
		return srv.prov.Fail(q, FailUnsupported, 503, fmt.Sprintf("agnt mock: %s is not usable, so this mock does nothing yet: %s. Fix the file; the next request uses it", srv.cfg.File, broken)), false
	}
	if op == nil {
		msg := fmt.Sprintf("agnt mock: %s %s is not supported by the %s mock. Nothing was done", q.Method, redact(q.URL.Path), srv.prov.Info().Title)
		return srv.prov.Fail(q, FailUnsupported, 501, msg), false
	}
	q.Path = params
	call.Operation, call.Supported = op.Method+" "+op.Path, true
	if !srv.advanced() {
		if info := srv.prov.Info(); info.Pro {
			return srv.proRefused(q, "the "+info.Title+" mock"), false
		}
		if op.Pro {
			return srv.proRefused(q, op.Method+" "+op.Path), false
		}
	}
	if op.Own {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		return detach(op.Do(q)), false
	}

	// Faults are decided once, here, before anything happens. They act out
	// in a fixed order, the way the provider would fail:
	//   - packet_loss: the request never arrives, so nothing is done;
	//   - http_error: the provider refuses (an outage answers before it checks
	//     credentials), so nothing is done;
	//   - otherwise the work is done, then lost_response loses the answer;
	//   - latency delays whatever answer there is, a drop included, after the
	//     work, so a caller that times out on a slow provider finds it done.
	// A matched rule that a stronger one pre-empts gets its hit back and is not
	// named in the call's log. The path is matched without the query string.
	ctx := context.WithValue(context.WithValue(q.Context(), ctxReq, q), ctxCall, op)
	hr := q.Request.Clone(ctx)
	hr.URL = &url.URL{Path: q.URL.Path}
	rules := srv.faults.MatchingRules(hr)
	if len(rules) > 0 && !srv.advanced() {
		// The license is checked per request, as for the Pro mocks. A request
		// a fault would have hit is refused with the Pro message, not
		// answered as if no fault were set: a failure test must not pass
		// because the failure quietly stopped.
		srv.faults.Unapply(rules)
		return srv.proRefused(q, "an injected fault on this mock"), false
	}
	acted, unused := splitFaults(rules)
	srv.faults.Unapply(unused)
	var names []string
	for _, r := range acted {
		names = append(names, r.ID)
	}
	call.Fault = strings.Join(names, ", ")
	delay := srv.faults.GetLatencyDelay(acted)
	wait := func() bool {
		if delay <= 0 {
			return true
		}
		select {
		case <-time.After(delay):
			return true
		case <-q.Context().Done():
			return false
		}
	}
	switch kind := faultKind(acted); kind {
	case proxy.ChaosPacketLoss:
		call.Fault += ": the request was dropped before the mock saw it"
		wait() // a latency fault holds the drop too
		return Reply{}, true
	case proxy.ChaosHTTPError:
		code, msg := srv.faults.GetHTTPError(acted)
		if msg == "" {
			msg = "agnt mock: an injected fault"
		}
		if !wait() {
			return Reply{}, true
		}
		return srv.prov.Fail(q, FailFault, code, msg), false
	}

	// The idempotency key is in flight only while the work runs: a retry
	// during a fault's delay afterwards finds the stored answer, as on the
	// provider, and a dropped request never held it.
	release := func() {}
	if p := srv.prov.Idempotency(); p != nil && strings.Contains(p.Methods, q.Method) {
		if v := q.Header.Get(p.Header); v != "" {
			call.IdempotencyKey = redact(v)
			sum := sha256.Sum256([]byte(v))
			call.keyHash = hex.EncodeToString(sum[:])
			key := p.scoped(op, v)
			srv.mu.Lock()
			inflight := srv.inflight // a reset swaps the map; release in this one
			busy := inflight[key]
			inflight[key] = true
			srv.mu.Unlock()
			if busy {
				// The 409 is the answer; the faults matched for this request
				// did not act on it, so they keep their hits.
				srv.faults.Unapply(acted)
				call.Fault = ""
				return srv.prov.Fail(q, FailInFlight, 409, ""), false
			}
			release = func() {
				srv.mu.Lock()
				delete(inflight, key)
				srv.mu.Unlock()
			}
		}
	}
	defer func() { release() }() // if execute panics
	resp, err := srv.execute(hr)
	release()
	release = func() {}
	if err != nil {
		return srv.prov.Fail(q, FailFault, 500, err.Error()), false
	}
	holder, ok := resp.Body.(*replyBody)
	if !ok {
		return srv.prov.Fail(q, FailFault, 500, "agnt mock: no answer"), false
	}
	call.Replayed = q.replay
	// unseen keeps, in the log, an answer the caller never got: a lost 401
	// did no work, a lost 200 did.
	unseen := func(why string) {
		r := holder.reply
		call.Fault = strings.TrimPrefix(call.Fault+fmt.Sprintf(": %s; it would have been %d", why, r.Status), ": ")
		if b := r.Raw; b != nil || r.Body != nil {
			if b == nil {
				b = jsonBytes(r.Body)
			}
			call.Response = "(not received) " + redactClip(string(b), maxLogged)
		}
	}
	if faultKind(acted) == proxy.ChaosLostResponse {
		unseen("the answer was lost")
		wait() // a latency fault holds the drop too
		return Reply{}, true
	}
	if !wait() {
		unseen("the caller gave up during the delay")
		return Reply{}, true
	}
	if holder.reply.Delay > 0 {
		select {
		case <-time.After(holder.reply.Delay):
		case <-q.Context().Done():
			unseen("the caller gave up during the delay")
			return Reply{}, true
		}
	}
	return holder.reply, false
}

// faultKind is the strongest failure among rules: packet_loss, then
// http_error, then lost_response. Latency combines with any of them.
func faultKind(rules []*proxy.ChaosRule) proxy.ChaosType {
	for _, t := range []proxy.ChaosType{proxy.ChaosPacketLoss, proxy.ChaosHTTPError, proxy.ChaosLostResponse} {
		for _, r := range rules {
			if r.Type == t {
				return t
			}
		}
	}
	return ""
}

// splitFaults separates the rules that act on a request from the ones a
// stronger failure pre-empts: one failure acts (the first rule of the
// strongest kind), plus every latency rule.
func splitFaults(rules []*proxy.ChaosRule) (acted, unused []*proxy.ChaosRule) {
	kind := faultKind(rules)
	took := false
	for _, r := range rules {
		switch {
		case r.Type == proxy.ChaosLatency:
			acted = append(acted, r)
		case r.Type == kind && !took:
			acted, took = append(acted, r), true
		default:
			unused = append(unused, r)
		}
	}
	return acted, unused
}

// replyBody carries a Reply from execute to answer.
type replyBody struct {
	io.Reader
	reply Reply
}

func (*replyBody) Close() error { return nil }

// execute does the work.
func (srv *Server) execute(r *http.Request) (*http.Response, error) {
	q, _ := r.Context().Value(ctxReq).(*Req)
	op, _ := r.Context().Value(ctxCall).(*Op)
	if q == nil || op == nil {
		return nil, errors.New("agnt mock: request lost its context")
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return &http.Response{StatusCode: 200, Body: &replyBody{Reader: http.NoBody, reply: detach(srv.run(q, op))}}, nil
}

// detach copies a reply's body while the lock is held. Handlers return live
// state (a stored refund, a payment), and the body is encoded after the lock
// is released, when a delayed settle (Server.after) may be changing it.
func detach(r Reply) Reply {
	if r.Body != nil {
		r.Body = clone(r.Body)
	}
	return r
}

func (srv *Server) run(q *Req, op *Op) Reply {
	srv.request = q
	defer func() { srv.request = nil }()
	if stop := srv.prov.Before(q); stop != nil {
		return *stop
	}
	if z, ok := srv.prov.(sizer); ok && q.Method != http.MethodGet && z.size() >= maxObjects {
		q.Note("refused: the mock holds %d objects, its limit", z.size())
		return srv.prov.Fail(q, FailRefused, 507, fmt.Sprintf("agnt mock: this mock holds %d objects, its limit. Reset the mocks (the Mocks tab, or the mocks tool's reset) to go on", maxObjects))
	}
	p := srv.prov.Idempotency()
	key := ""
	if p != nil && strings.Contains(p.Methods, q.Method) {
		if v := q.Header.Get(p.Header); v != "" {
			key = p.scoped(op, v)
		}
	}
	if key == "" {
		return op.Do(q)
	}
	sum := sha256.Sum256(append([]byte(q.Method+" "+q.URL.Path+"\n"), q.Raw...))
	print := hex.EncodeToString(sum[:])
	if e := srv.idem[key]; e != nil {
		if p.Compare && e.print != print {
			return srv.prov.Fail(q, FailKeyReuse, 0, "")
		}
		q.replay = true
		reply := e.reply
		if p.Replay != "" {
			h := map[string]string{p.Replay: "true"}
			for k, v := range reply.Header {
				h[k] = v
			}
			reply.Header = h
		}
		return reply
	}
	reply := op.Do(q)
	if p.Save(reply.Status) {
		// Encode now: the state the body points at will change.
		if reply.Body != nil {
			reply.Raw, reply.Type, reply.Body = jsonBytes(reply.Body), "application/json", nil
		}
		if len(srv.keys) >= maxKeys {
			delete(srv.idem, srv.keys[0])
			srv.keys = srv.keys[1:]
		}
		srv.idem[key] = &idemEntry{print, reply}
		srv.keys = append(srv.keys, key)
	}
	return reply
}

// decode reads a form or JSON body into Form (or List).
func (q *Req) decode() error {
	if len(q.Raw) == 0 {
		return nil
	}
	ct, params, _ := mime.ParseMediaType(q.Header.Get("Content-Type"))
	switch {
	case ct == "application/x-www-form-urlencoded":
		v, err := url.ParseQuery(string(q.Raw))
		if err != nil {
			return errors.New("the form body is malformed")
		}
		return q.setForm(v)
	case ct == "multipart/form-data":
		f, err := multipart.NewReader(strings.NewReader(string(q.Raw)), params["boundary"]).ReadForm(maxBody)
		if err != nil {
			return errors.New("the multipart body is malformed")
		}
		defer f.RemoveAll()
		if err := q.setForm(f.Value); err != nil {
			return err
		}
		for name, files := range f.File {
			for _, fh := range files {
				q.Note("%s: attached file %s (%d bytes, not kept)", name, fh.Filename, fh.Size)
			}
		}
		return nil
	case strings.HasSuffix(ct, "json") || ct == "":
		var v any
		if err := json.Unmarshal(q.Raw, &v); err != nil {
			if ct == "" {
				return nil
			}
			return errors.New("the JSON body is malformed")
		}
		switch t := v.(type) {
		case map[string]any:
			q.Form = t
		case []any:
			q.List = t
		}
	}
	return nil
}

// setForm decodes a[b][0]=c keys into nested maps and lists.
func (q *Req) setForm(v url.Values) error {
	f, err := nested(v)
	if err == nil {
		q.Form = f
	}
	return err
}

func nested(v url.Values) (map[string]any, error) {
	root := map[string]any{}
	keys := make([]string, 0, len(v))
	for k := range v {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		parts := []string{k}
		if i := strings.IndexByte(k, '['); i > 0 && strings.HasSuffix(k, "]") {
			parts = append([]string{k[:i]}, strings.Split(k[i+1:len(k)-1], "][")...)
		}
		if len(parts) > 12 {
			return nil, fmt.Errorf("%q is nested too deeply", clip(k, 80))
		}
		vals := v[k]
		// a[]=x&a[]=y, and a plain key given more than once, are lists.
		if parts[len(parts)-1] == "" || (len(vals) > 1 && len(parts) == 1) {
			list := make([]any, len(vals))
			for i, s := range vals {
				list[i] = s
			}
			if parts[len(parts)-1] == "" {
				parts = parts[:len(parts)-1]
			}
			if err := put(root, parts, list); err != nil {
				return nil, err
			}
			continue
		}
		if err := put(root, parts, vals[len(vals)-1]); err != nil {
			return nil, err
		}
	}
	out, _ := lists(root).(map[string]any)
	if out == nil {
		out = root
	}
	return out, nil
}

func put(m map[string]any, path []string, val any) error {
	for i, p := range path {
		if i == len(path)-1 {
			m[p] = val
			return nil
		}
		next, ok := m[p]
		if !ok {
			next = map[string]any{}
			m[p] = next
		}
		nm, ok := next.(map[string]any)
		if !ok {
			return fmt.Errorf("%q is given both as a value and as an object", p)
		}
		m = nm
	}
	return nil
}

// lists turns maps keyed 0..n-1 into slices, below the top level.
func lists(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		return v
	}
	idx := make([]int, 0, len(m))
	for k, c := range m {
		m[k] = lists(c)
		if n, err := strconv.Atoi(k); err == nil && n >= 0 {
			idx = append(idx, n)
		}
	}
	if len(m) == 0 || len(idx) != len(m) {
		return m
	}
	sort.Ints(idx)
	out := make([]any, len(idx))
	for i, n := range idx {
		c, ok := m[strconv.Itoa(n)]
		if !ok {
			return m
		}
		out[i] = c
	}
	return out
}
