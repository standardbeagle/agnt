// Package flowhistory analyses a recorded multi-page flow (proxy.FlowRecording)
// for API waste: duplicate calls, N+1 fetches, and calls whose answer an earlier
// response already held. It is pure: no I/O beyond the store in store.go.
//
// Every rule is conservative and explainable — a finding is raised only on
// evidence it quotes back. See docs/design/2026-12-09-flow-history-pro.md.
package flowhistory

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// Thresholds. Named so tests and docs quote one value.
const (
	// NPlusOneMin is the fewest per-item calls, all drawing their id from one
	// earlier list, that make an N+1 finding.
	NPlusOneMin = 3
	// SubtreeMinKeys is the fewest keys an object must have for "this response
	// was already inside an earlier one" to count — a 1-key object matches by
	// coincidence too easily.
	SubtreeMinKeys = 2
	// AggregateMinItems is the fewest array elements an aggregate rule reads.
	AggregateMinItems = 2
	// maxSubtrees bounds the subtree index built per response.
	maxSubtrees = 20000
	// maxDecodedBody bounds a decompressed body.
	maxDecodedBody = 4 * 1024 * 1024
)

// Finding kinds.
const (
	KindDuplicate   = "duplicate"
	KindNPlusOne    = "n_plus_one"
	KindComputable  = "computable"
	KindRenderStorm = "render_storm"
)

// Finding is one detected waste, with its evidence.
type Finding struct {
	Key         string   `json:"key"` // stable across recordings: kind|template (compare matches on it)
	Kind        string   `json:"kind"`
	Severity    string   `json:"severity"` // warning | info
	Title       string   `json:"title"`
	Template    string   `json:"template,omitempty"`
	Page        string   `json:"page,omitempty"`
	Count       int      `json:"count"`        // calls (or renders) involved
	Avoidable   int      `json:"avoidable"`    // of those, how many a fix removes
	WastedMs    int64    `json:"wasted_ms"`    // summed request time a fix removes
	WastedBytes int64    `json:"wasted_bytes"` // response bytes a fix removes
	Evidence    []string `json:"evidence"`
	Calls       []int    `json:"calls,omitempty"` // recording seq numbers
	Fix         string   `json:"fix"`
}

// PageView is a maximal run of calls made from one page URL.
type PageView struct {
	Index int    `json:"index"`
	URL   string `json:"url"`
	Calls int    `json:"calls"`
}

// Totals summarises the flow's API traffic.
type Totals struct {
	Calls       int   `json:"calls"`
	Navigations int   `json:"navigations"`
	Bytes       int64 `json:"bytes"`
	RequestMs   int64 `json:"request_ms"`
}

// Report is the analysis of one recording.
type Report struct {
	Name     string     `json:"name"`
	Start    time.Time  `json:"start"`
	End      time.Time  `json:"end"`
	Pages    []PageView `json:"pages"`
	Totals   Totals     `json:"totals"`
	Findings []Finding  `json:"findings"`
	// Limits lists every bound the recording or analysis hit — never silent.
	Limits []string `json:"limits,omitempty"`
}

// RenderStorm is a React render storm the page reported during the flow
// (react-renders.js → custom_log kind=react_render_storm).
type RenderStorm struct {
	Component      string   `json:"component"`
	Renders        int      `json:"renders"`
	WindowMs       int64    `json:"window_ms"`
	UnchangedProps int      `json:"unchanged_props"`
	UnstableProps  []string `json:"unstable_props,omitempty"`
	Page           string   `json:"page,omitempty"`
	// What made it render most often: "state", "props", "context" or
	// "unknown", and which. SameValue: it was set to a new object that held
	// the same value. All empty in flows saved before the page reported them.
	TriggerKind   string `json:"trigger_kind,omitempty"`
	TriggerDetail string `json:"trigger_detail,omitempty"`
	SameValue     bool   `json:"same_value,omitempty"`
}

// call is a recorded call with its decoded state.
type call struct {
	proxy.FlowCall
	view    int
	body    []byte // decoded body ("" when not analysable)
	json    any    // parsed JSON, nil when not JSON
	hasJSON bool
	claimed bool // already part of a duplicate or N+1 finding
}

func (c *call) end() time.Time { return c.Start.Add(c.Duration) }

// Analyze runs every rule over rec and folds in the page's render storms.
func Analyze(rec *proxy.FlowRecording, storms []RenderStorm) *Report {
	r := &Report{Name: rec.Name, Start: rec.Start, End: rec.End, Findings: []Finding{}}
	if rec.CallsDropped > 0 {
		r.Limits = append(r.Limits, fmt.Sprintf("%d call(s) not recorded: the recording reached its %d-call cap", rec.CallsDropped, proxy.FlowMaxCalls))
	}
	if rec.InFlight > 0 {
		r.Limits = append(r.Limits, fmt.Sprintf("%d request(s) had not ended when the recording stopped and are not in it", rec.InFlight))
	}
	if rec.BodiesDropped > 0 {
		r.Limits = append(r.Limits, fmt.Sprintf("%d response body(ies) not kept: the recording's %d MB body budget was spent", rec.BodiesDropped, proxy.FlowMaxTotalBody>>20))
	}
	if rec.BodiesCut > 0 {
		r.Limits = append(r.Limits, fmt.Sprintf("%d response body(ies) over %d KB were cut and are not analysed", rec.BodiesCut, proxy.FlowMaxBody>>10))
	}

	calls, undecodable := prepare(rec, r)
	if undecodable > 0 {
		r.Limits = append(r.Limits, fmt.Sprintf("%d response body(ies) in an encoding agnt cannot decode were not analysed", undecodable))
	}

	r.Findings = append(r.Findings, detectNPlusOne(calls)...)
	r.Findings = append(r.Findings, detectDuplicates(calls)...)
	r.Findings = append(r.Findings, detectComputable(calls)...)
	r.Findings = append(r.Findings, stormFindings(storms)...)
	sort.SliceStable(r.Findings, func(i, j int) bool {
		a, b := r.Findings[i], r.Findings[j]
		if a.Severity != b.Severity {
			return a.Severity == "warning"
		}
		return a.WastedMs > b.WastedMs
	})
	return r
}

// prepare orders calls by start, assigns page views, decodes bodies and fills
// the totals.
func prepare(rec *proxy.FlowRecording, r *Report) ([]*call, int) {
	all := make([]*call, 0, len(rec.Calls))
	for _, fc := range rec.Calls {
		all = append(all, &call{FlowCall: fc})
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].Start.Before(all[j].Start) })

	undecodable := 0
	var calls []*call
	cur := -1
	lastNav := ""
	for _, c := range all {
		if c.Kind == proxy.FlowKindNavigation {
			u := normalizePage(c.URL)
			r.Totals.Navigations++
			// The shell and its content frame both load the page: one view.
			if cur >= 0 && u == lastNav && r.Pages[cur].URL == u {
				continue
			}
			r.Pages = append(r.Pages, PageView{Index: len(r.Pages), URL: u})
			cur = len(r.Pages) - 1
			lastNav = u
			continue
		}
		page := normalizePage(c.Page)
		if cur < 0 || (page != "" && page != r.Pages[cur].URL) {
			r.Pages = append(r.Pages, PageView{Index: len(r.Pages), URL: page})
			cur = len(r.Pages) - 1
		}
		c.view = cur
		r.Pages[cur].Calls++
		r.Totals.Calls++
		r.Totals.Bytes += c.Size
		r.Totals.RequestMs += c.Duration.Milliseconds()

		if c.Body != "" && !c.BodyTruncated && !c.BodyDropped {
			b, ok := decodeBody([]byte(c.Body), c.ContentEncoding)
			if !ok {
				undecodable++
			} else {
				c.body = b
				var v any
				dec := json.NewDecoder(bytes.NewReader(b))
				dec.UseNumber()
				if err := dec.Decode(&v); err == nil && !dec.More() {
					c.json, c.hasJSON = v, true
				}
			}
		}
		calls = append(calls, c)
	}
	return calls, undecodable
}

// normalizePage strips agnt's own query parameters (`__agnt…`, `__devtool…`)
// so the shell's and the content frame's view of one page compare equal.
func normalizePage(p string) string {
	if p == "" {
		return ""
	}
	u, err := url.Parse(p)
	if err != nil {
		return p
	}
	q := u.Query()
	changed := false
	for k := range q {
		if strings.HasPrefix(k, "__agnt") || strings.HasPrefix(k, "__devtool") {
			q.Del(k)
			changed = true
		}
	}
	if changed {
		u.RawQuery = q.Encode()
	}
	return u.RequestURI()
}

func decodeBody(b []byte, enc string) ([]byte, bool) {
	var rd io.Reader
	switch strings.ToLower(strings.TrimSpace(enc)) {
	case "", "identity":
		return b, true
	case "gzip", "x-gzip":
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return nil, false
		}
		rd = zr
	case "deflate":
		if zr, err := zlib.NewReader(bytes.NewReader(b)); err == nil {
			rd = zr
		} else {
			rd = flate.NewReader(bytes.NewReader(b))
		}
	default:
		return nil, false
	}
	out, err := io.ReadAll(io.LimitReader(rd, maxDecodedBody+1))
	if err != nil || len(out) > maxDecodedBody {
		return nil, false
	}
	return out, true
}

var (
	reNumeric = regexp.MustCompile(`^\d+$`)
	reUUID    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	reLongHex = regexp.MustCompile(`^[0-9a-fA-F]{16,}$`)
)

func isIDToken(s string) bool {
	return reNumeric.MatchString(s) || reUUID.MatchString(s) || reLongHex.MatchString(s)
}

// templateOf turns id-like path segments and query values into {id} — the
// same convention as audit-api.js — and returns the values it replaced.
func templateOf(method, raw string) (string, []string) {
	u, err := url.Parse(raw)
	if err != nil {
		return method + " " + raw, nil
	}
	var ids []string
	segs := strings.Split(u.Path, "/")
	for i, s := range segs {
		if s != "" && isIDToken(s) {
			ids = append(ids, s)
			segs[i] = "{id}"
		}
	}
	t := strings.Join(segs, "/")
	if u.RawQuery != "" {
		q := u.Query()
		keys := make([]string, 0, len(q))
		for k := range q {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		parts := make([]string, 0, len(keys))
		for _, k := range keys {
			v := q.Get(k)
			if isIDToken(v) {
				ids = append(ids, v)
				v = "{id}"
			}
			parts = append(parts, k+"="+v)
		}
		t += "?" + strings.Join(parts, "&")
	}
	return method + " " + t, ids
}

func ok2xx(c *call) bool { return c.Status >= 200 && c.Status < 300 }

func sumMs(cs []*call) int64 {
	var t int64
	for _, c := range cs {
		t += c.Duration.Milliseconds()
	}
	return t
}

func seqs(cs []*call) []int {
	out := make([]int, len(cs))
	for i, c := range cs {
		out[i] = c.Seq
	}
	return out
}

// ---------------------------------------------------------------- N+1

// listIDs returns, for each array of objects carrying an `id` in v (top level,
// or one level down in an object), its path and id set.
func listIDs(v any) map[string]map[string]bool {
	out := map[string]map[string]bool{}
	collect := func(path string, arr []any) {
		ids := map[string]bool{}
		for _, e := range arr {
			m, ok := e.(map[string]any)
			if !ok {
				return
			}
			id, ok := idString(m["id"])
			if !ok {
				return
			}
			ids[id] = true
		}
		if len(ids) >= NPlusOneMin {
			out[path] = ids
		}
	}
	switch t := v.(type) {
	case []any:
		collect("[]", t)
	case map[string]any:
		for k, f := range t {
			if arr, ok := f.([]any); ok {
				collect(k+"[]", arr)
			}
		}
	}
	return out
}

func idString(v any) (string, bool) {
	switch t := v.(type) {
	case json.Number:
		return t.String(), true
	case string:
		return t, t != ""
	}
	return "", false
}

func detectNPlusOne(calls []*call) []Finding {
	var out []Finding
	for li, list := range calls {
		if !list.hasJSON || !ok2xx(list) || list.claimed {
			continue
		}
		lists := listIDs(list.json)
		if len(lists) == 0 {
			continue
		}
		listTpl, _ := templateOf(list.Method, list.URL)
		// Group later same-view calls by template, keeping those whose single
		// id is in one of this list's id sets.
		type group struct {
			path  string
			calls []*call
		}
		groups := map[string]*group{}
		var order []string
		for _, c := range calls[li+1:] {
			if c.view != list.view {
				continue
			}
			if c.claimed || c.Start.Before(list.Start) {
				continue
			}
			tpl, ids := templateOf(c.Method, c.URL)
			if len(ids) != 1 || tpl == listTpl {
				continue
			}
			for path, set := range lists {
				if set[ids[0]] {
					key := tpl + "\x00" + path
					g := groups[key]
					if g == nil {
						g = &group{path: path}
						groups[key] = g
						order = append(order, key)
					}
					g.calls = append(g.calls, c)
					break
				}
			}
		}
		for _, key := range order {
			g := groups[key]
			if len(g.calls) < NPlusOneMin {
				continue
			}
			tpl := key[:strings.IndexByte(key, 0)]
			var bytesN, maxMs int64
			serial := 0
			for i, c := range g.calls {
				bytesN += c.Size
				if ms := c.Duration.Milliseconds(); ms > maxMs {
					maxMs = ms
				}
				if i > 0 && !c.Start.Before(g.calls[i-1].end()) {
					serial++
				}
				c.claimed = true
			}
			total := sumMs(g.calls)
			span := g.calls[len(g.calls)-1].end().Sub(g.calls[0].Start).Milliseconds()
			ev := []string{
				fmt.Sprintf("%s %s returned %d ids in %s", list.Method, list.URL, len(lists[g.path]), g.path),
				fmt.Sprintf("then %d × %s, each with an id from that list", len(g.calls), tpl),
				fmt.Sprintf("%d ms summed request time, %d ms wall clock, %d bytes", total, span, bytesN),
			}
			if serial > 0 {
				ev = append(ev, fmt.Sprintf("%d of them started only after the previous one finished (serial)", serial))
			}
			out = append(out, Finding{
				Key:         KindNPlusOne + "|" + tpl,
				Kind:        KindNPlusOne,
				Severity:    "warning",
				Title:       fmt.Sprintf("N+1: %d per-item calls after %s", len(g.calls), listTpl),
				Template:    tpl,
				Page:        list.Page,
				Count:       len(g.calls),
				Avoidable:   len(g.calls),
				WastedMs:    total - maxMs,
				WastedBytes: bytesN,
				Evidence:    ev,
				Calls:       append([]int{list.Seq}, seqs(g.calls)...),
				Fix:         fmt.Sprintf("Return the fields the page needs inside %s (embed them in each element), or add one batch endpoint that takes all the ids, and drop the per-item fetches.", listTpl),
			})
		}
	}
	return out
}

// ---------------------------------------------------------------- duplicates

func detectDuplicates(calls []*call) []Finding {
	type grp struct{ calls []*call }
	groups := map[string]*grp{}
	var order []string
	for _, c := range calls {
		if c.claimed || !ok2xx(c) || c.body == nil {
			continue
		}
		if c.Method != "GET" && c.Method != "HEAD" {
			continue
		}
		key := c.Method + " " + c.URL
		g := groups[key]
		if g == nil {
			g = &grp{}
			groups[key] = g
			order = append(order, key)
		}
		g.calls = append(g.calls, c)
	}
	var out []Finding
	for _, key := range order {
		g := groups[key]
		// Byte-identical bodies only: split by body, keep each repeated set.
		byBody := map[string][]*call{}
		var bodies []string
		for _, c := range g.calls {
			b := string(c.body)
			if _, seen := byBody[b]; !seen {
				bodies = append(bodies, b)
			}
			byBody[b] = append(byBody[b], c)
		}
		for _, b := range bodies {
			set := byBody[b]
			if len(set) < 2 {
				continue
			}
			views := map[int]int{}
			samePage := false
			for _, c := range set {
				views[c.view]++
				if views[c.view] > 1 {
					samePage = true
				}
			}
			n := len(set)
			mean := sumMs(set) / int64(n)
			sev, title, fix := "info", fmt.Sprintf("Refetched on %d pages: %s", len(views), key),
				"The response did not change between pages. Cache it on the client (a shared store, or a query cache keyed on the URL) instead of fetching it again on every page."
			if samePage {
				sev = "warning"
				title = fmt.Sprintf("Duplicate call: %s ×%d with the same response", key, n)
				fix = "More than one component (or effect) fetches this on the same page. Fetch it once and share the result (lift it to a parent, a context, or a query cache that de-duplicates in-flight requests)."
			}
			tpl, _ := templateOf(set[0].Method, set[0].URL)
			for _, c := range set {
				c.claimed = true
			}
			out = append(out, Finding{
				Key:         KindDuplicate + "|" + key,
				Kind:        KindDuplicate,
				Severity:    sev,
				Title:       title,
				Template:    tpl,
				Page:        set[0].Page,
				Count:       n,
				Avoidable:   n - 1,
				WastedMs:    int64(n-1) * mean,
				WastedBytes: int64(n-1) * set[0].Size,
				Evidence: []string{
					fmt.Sprintf("%s answered %d times with a byte-identical %d-byte body", key, n, len(b)),
					fmt.Sprintf("across %d page view(s); %d ms mean request time", len(views), mean),
				},
				Calls: seqs(set),
				Fix:   fix,
			})
		}
	}
	return out
}

// ---------------------------------------------------------------- computable

// canon is the canonical JSON text of v (encoding/json sorts map keys).
func canon(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// indexSubtrees maps the canonical text of every proper object subtree of v
// with at least SubtreeMinKeys keys to its path. The root is not indexed: a
// whole-body match is a duplicate, not a derivation.
func indexSubtrees(v any) map[string]string {
	idx := map[string]string{}
	var walk func(v any, path string, root bool)
	walk = func(v any, path string, root bool) {
		if len(idx) >= maxSubtrees {
			return
		}
		switch t := v.(type) {
		case map[string]any:
			if !root && len(t) >= SubtreeMinKeys {
				if _, ok := idx[canon(t)]; !ok {
					idx[canon(t)] = path
				}
			}
			for k, f := range t {
				walk(f, joinPath(path, k), false)
			}
		case []any:
			for i, e := range t {
				walk(e, fmt.Sprintf("%s[%d]", path, i), false)
			}
		}
	}
	walk(v, "", true)
	return idx
}

func joinPath(p, k string) string {
	if p == "" {
		return k
	}
	return p + "." + k
}

// aggregateMatch looks for an array in v whose length, or the sum of one
// numeric field across its elements, equals n. Returns a description.
func aggregateMatch(v any, n json.Number) (string, bool) {
	target := n.String()
	var found string
	var walk func(v any, path string) bool
	walk = func(v any, path string) bool {
		switch t := v.(type) {
		case map[string]any:
			keys := make([]string, 0, len(t))
			for k := range t {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				if walk(t[k], joinPath(path, k)) {
					return true
				}
			}
		case []any:
			p := path + "[]"
			if path == "" {
				p = "[]"
			}
			if len(t) >= AggregateMinItems {
				if fmt.Sprint(len(t)) == target {
					found = fmt.Sprintf("the length of %s", p)
					return true
				}
				if f, ok := numericFieldSum(t, target); ok {
					found = fmt.Sprintf("the sum of %s.%s", p, f)
					return true
				}
			}
			for _, e := range t {
				if walk(e, p) {
					return true
				}
			}
		}
		return false
	}
	return found, walk(v, "")
}

// numericFieldSum returns a field present and numeric on every element whose
// sum renders equal to target.
func numericFieldSum(arr []any, target string) (string, bool) {
	first, ok := arr[0].(map[string]any)
	if !ok {
		return "", false
	}
	keys := make([]string, 0, len(first))
	for k := range first {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		var isum int64
		var fsum float64
		allInt := true
		good := true
		for _, e := range arr {
			m, ok := e.(map[string]any)
			if !ok {
				return "", false
			}
			num, ok := m[k].(json.Number)
			if !ok {
				good = false
				break
			}
			if i, err := num.Int64(); err == nil {
				isum += i
				fsum += float64(i)
			} else if f, err := num.Float64(); err == nil {
				allInt = false
				fsum += f
			} else {
				good = false
				break
			}
		}
		if !good {
			continue
		}
		if allInt && fmt.Sprint(isum) == target {
			return k, true
		}
		if !allInt {
			if tf, err := json.Number(target).Float64(); err == nil && abs(tf-fsum) < 1e-9 {
				return k, true
			}
		}
	}
	return "", false
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

// scalarOf returns the number a response carries: a bare number, or an object
// whose only field is a number.
func scalarOf(v any) (json.Number, string, bool) {
	switch t := v.(type) {
	case json.Number:
		return t, "", true
	case map[string]any:
		if len(t) == 1 {
			for k, f := range t {
				if n, ok := f.(json.Number); ok {
					return n, k, true
				}
			}
		}
	}
	return "", "", false
}

func detectComputable(calls []*call) []Finding {
	var out []Finding
	subIdx := map[*call]map[string]string{}
	for i, c := range calls {
		if c.claimed || !c.hasJSON || !ok2xx(c) {
			continue
		}
		var hit *call
		var how string
		if m, ok := c.json.(map[string]any); ok && len(m) >= SubtreeMinKeys {
			key := canon(m)
			for _, e := range calls[:i] {
				if e.view != c.view || !e.hasJSON || !ok2xx(e) || e.end().After(c.Start) {
					continue
				}
				idx, ok := subIdx[e]
				if !ok {
					idx = indexSubtrees(e.json)
					subIdx[e] = idx
				}
				if p, ok := idx[key]; ok {
					hit, how = e, fmt.Sprintf("the object at %s", p)
					break
				}
			}
		}
		if hit == nil {
			if n, field, ok := scalarOf(c.json); ok && n.String() != "0" && n.String() != "1" {
				for _, e := range calls[:i] {
					if e.view != c.view || !e.hasJSON || !ok2xx(e) || e.end().After(c.Start) {
						continue
					}
					if d, ok := aggregateMatch(e.json, n); ok {
						hit = e
						how = d
						if field != "" {
							how = fmt.Sprintf("%s (returned as %q)", d, field)
						}
						break
					}
				}
			}
		}
		if hit == nil {
			continue
		}
		tpl, _ := templateOf(c.Method, c.URL)
		c.claimed = true
		out = append(out, Finding{
			Key:         KindComputable + "|" + tpl,
			Kind:        KindComputable,
			Severity:    "warning",
			Title:       fmt.Sprintf("Computable call: %s %s", c.Method, c.URL),
			Template:    tpl,
			Page:        c.Page,
			Count:       1,
			Avoidable:   1,
			WastedMs:    c.Duration.Milliseconds(),
			WastedBytes: c.Size,
			Evidence: []string{
				fmt.Sprintf("%s %s returned %s", c.Method, c.URL, abbreviate(string(c.body), 80)),
				fmt.Sprintf("which is %s in %s %s, finished %d ms earlier on the same page", how, hit.Method, hit.URL, c.Start.Sub(hit.end()).Milliseconds()),
			},
			Calls: []int{hit.Seq, c.Seq},
			Fix:   fmt.Sprintf("Derive it from the %s %s response the page already holds instead of requesting it.", hit.Method, hit.URL),
		})
	}
	return out
}

func abbreviate(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// ---------------------------------------------------------------- storms

// triggerName names the storm's trigger. The page's detail for state already
// says so ("state hook 1 (useState)", "state.items").
func triggerName(s RenderStorm) string {
	if s.TriggerKind == "state" {
		return s.TriggerDetail
	}
	return s.TriggerKind + " " + s.TriggerDetail
}

func stormFindings(storms []RenderStorm) []Finding {
	// One finding per component: keep its worst report.
	best := map[string]RenderStorm{}
	var order []string
	for _, s := range storms {
		cur, ok := best[s.Component]
		if !ok {
			order = append(order, s.Component)
		}
		if !ok || s.Renders > cur.Renders {
			best[s.Component] = s
		}
	}
	out := make([]Finding, 0, len(order))
	for _, name := range order {
		s := best[name]
		ev := []string{fmt.Sprintf("<%s> rendered %d times in %d ms", s.Component, s.Renders, s.WindowMs)}
		fix := "Find what re-renders it this often (a state update in a loop, an effect that sets state on every render, a parent that re-renders on every event) and stop it at the source."
		if s.TriggerKind == "state" || s.TriggerKind == "props" || s.TriggerKind == "context" {
			how := "changed"
			if s.SameValue {
				how = "was set to a new object with the same value"
			}
			ev = append(ev, fmt.Sprintf("trigger: %s %s", triggerName(s), how))
		}
		if s.UnchangedProps > 0 {
			ev = append(ev, fmt.Sprintf("%d of those renders had shallow-equal props and unchanged state", s.UnchangedProps))
			fix = fmt.Sprintf("Wrap <%s> in React.memo; %s", s.Component, fix)
		}
		if len(s.UnstableProps) > 0 {
			ev = append(ev, fmt.Sprintf("props that changed identity but not value: %s", strings.Join(s.UnstableProps, ", ")))
			fix += fmt.Sprintf(" Keep %s stable across renders (useCallback / useMemo) so memo can bail out.", strings.Join(s.UnstableProps, ", "))
		}
		out = append(out, Finding{
			Key:       KindRenderStorm + "|" + s.Component,
			Kind:      KindRenderStorm,
			Severity:  "warning",
			Title:     fmt.Sprintf("React render storm: <%s> ×%d in %d ms", s.Component, s.Renders, s.WindowMs),
			Page:      s.Page,
			Count:     s.Renders,
			Avoidable: s.UnchangedProps,
			Evidence:  ev,
			Fix:       fix,
		})
	}
	return out
}
