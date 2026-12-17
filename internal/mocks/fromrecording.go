package mocks

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// Record -> mock: a replaytest scenario or a saved flow recording becomes a
// project mock file (.agnt/mocks/<name>.json) in the custom mock format.
//
// It runs on files the project already has, in the MCP process; nothing is
// sent anywhere. Every value is redacted again before it is written, with the
// built-in rules on whatever the project set (a mock file is meant to be
// committed), and email addresses become synthetic ones. What could not be
// carried over is listed in the file's source section and in the result,
// never dropped silently.

// FromRecordingInput says what to convert.
type FromRecordingInput struct {
	// Dir is the project directory.
	Dir string
	// Scenario or Flow names the recording (exactly one).
	Scenario, Flow string
	// Origin picks the API to stand in for: "https://api.example.com" for a
	// third-party API the page called, "app" for the app's own calls. Empty
	// picks the only other origin there is, else the app's own calls.
	Origin string
	// Name is the mock's name: the file is .agnt/mocks/<name>.json.
	Name string
	// Overwrite replaces an existing file.
	Overwrite bool
	// Rules are the project's own redaction rules, added to the built-in ones.
	Rules replaytest.RedactRules
}

// FromRecordingResult says what was written and what was not.
type FromRecordingResult struct {
	File     string         `json:"file"`
	Origin   string         `json:"origin"`
	Routes   int            `json:"routes"`
	Calls    int            `json:"calls"`
	Origins  []string       `json:"origins_in_recording"`
	Redacted map[string]int `json:"redacted,omitempty"`
	// Left lists calls that are not in the mock, each with why.
	Left []string `json:"left_out,omitempty"`
	// Headers lists response header names that were not carried over.
	Headers []string `json:"headers_dropped,omitempty"`
	// Incomplete is set when the recording itself says it is missing calls
	// or bodies: the mock cannot answer what was never recorded.
	Incomplete []string `json:"incomplete,omitempty"`
	Activate   string   `json:"activate"`
}

// customSource is the file's own account of where it came from. The mock
// does not read it; it is there for the person reading the file.
type customSource struct {
	From       string   `json:"from"`
	Origin     string   `json:"origin"`
	Recorded   string   `json:"recorded,omitempty"`
	Generated  string   `json:"generated"`
	Incomplete []string `json:"incomplete,omitempty"`
	LeftOut    []string `json:"left_out,omitempty"`
	Note       string   `json:"note"`
}

var mockFileName = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,39}$`)

// exchange is one recorded call, whatever recorded it.
type exchange struct {
	origin, method, path, ctype, reqBody, body string
	query                                      map[string][]string
	status                                     int
	headers                                    map[string]string
	binary, cut                                bool
	broken                                     string
	hits                                       int
}

// keptHeaders are response headers a generated mock answers with. Others are
// listed as dropped: transport headers mean nothing from a mock, and cookies
// and security policies are refused for a project's own mock (customHeaderOK).
var keptHeaders = map[string]bool{"Content-Type": true, "Location": true, "Cache-Control": true, "Retry-After": true,
	"Link": true, "Www-Authenticate": true, "Etag": true, "Last-Modified": true, "Content-Language": true}

// FromRecording writes a project mock from a recording.
func FromRecording(in FromRecordingInput) (*FromRecordingResult, error) {
	if in.Dir == "" {
		return nil, errors.New("no project directory: pass directory, or run under agnt run")
	}
	if !mockFileName.MatchString(in.Name) || in.Name == "app" {
		return nil, fmt.Errorf("name %q: use lower-case letters, digits, - and _ (up to 40), starting with a letter; \"app\" is the playbooks' file", in.Name)
	}
	if (in.Scenario == "") == (in.Flow == "") {
		return nil, errors.New("give scenario (a replaytest recording) or flow (a flow recording), one of them")
	}
	res := &FromRecordingResult{Redacted: map[string]int{}}
	var all []exchange
	var from, recorded string
	if in.Scenario != "" {
		sc, err := replaytest.NewStore(in.Dir).LoadScenario(in.Scenario)
		if err != nil {
			return nil, fmt.Errorf("scenario %s: %w", in.Scenario, err)
		}
		from, recorded = "replaytest scenario "+in.Scenario, sc.RecordedAt
		all, res.Incomplete = scenarioExchanges(sc, in.Rules, res.Redacted)
	} else {
		s, err := flowhistory.Load(in.Dir, in.Flow)
		if err != nil {
			return nil, fmt.Errorf("flow %s: %w", in.Flow, err)
		}
		from, recorded = "flow recording "+in.Flow, s.Recording.Start.Format(time.RFC3339)
		all, res.Incomplete = flowExchanges(s, in.Rules, res.Redacted)
	}

	// Which API.
	seen := map[string]bool{}
	for _, e := range all {
		seen[orDefault(e.origin, "app")] = true
	}
	for o := range seen {
		res.Origins = append(res.Origins, o)
	}
	sort.Strings(res.Origins)
	origin := in.Origin
	if origin == "" {
		var others []string
		for _, o := range res.Origins {
			if o != "app" {
				others = append(others, o)
			}
		}
		switch {
		case len(others) == 1:
			origin = others[0]
		case len(others) > 1:
			return nil, fmt.Errorf("the recording called %d other origins; pick one with origin: %s (or \"app\" for the app's own calls)", len(others), strings.Join(others, ", "))
		default:
			origin = "app"
		}
	}
	if !seen[origin] {
		return nil, fmt.Errorf("the recording has no calls to %s; it has: %s", origin, strings.Join(res.Origins, ", "))
	}
	res.Origin = origin
	var calls []exchange
	for _, e := range all {
		if orDefault(e.origin, "app") == origin {
			calls = append(calls, e)
		}
	}
	res.Calls = len(calls)

	routes, left, dropped := buildRoutes(calls)
	res.Left, res.Routes = left, len(routes)
	res.Headers = dropped
	if len(routes) == 0 {
		return nil, fmt.Errorf("none of the %d calls to %s can be a mock route: %s", len(calls), origin, strings.Join(left, "; "))
	}
	emails := emailMapper(res.Redacted)
	for i := range routes {
		routes[i] = emails.route(routes[i])
	}

	f := customFile{Title: "Recorded: " + origin, Routes: routes, Source: &customSource{
		From: from, Origin: origin, Recorded: recorded, Generated: time.Now().UTC().Format(time.RFC3339),
		Incomplete: res.Incomplete, LeftOut: left,
		Note: "Generated by agnt from a recording. Values were redacted and email addresses replaced with example.com ones. Edit freely: this section is not read by the mock.",
	}}
	// The file must load as it is written: check it the way the mock will.
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return nil, err
	}
	var back customFile
	if err := strictJSON(data, &back); err != nil {
		return nil, fmt.Errorf("the generated mock does not read back (an agnt bug): %w", err)
	}
	if err := back.check(); err != nil {
		return nil, fmt.Errorf("the generated mock does not pass its own checks (an agnt bug): %w", err)
	}

	rel := filepath.Join(".agnt", "mocks", in.Name+".json")
	path := filepath.Join(in.Dir, rel)
	if _, err := os.Stat(path); err == nil && !in.Overwrite {
		return nil, fmt.Errorf("%s already exists; pass overwrite: true to replace it", rel)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		tmp.Close()
		return nil, err
	}
	if err := tmp.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return nil, err
	}
	res.File = rel
	res.Activate = fmt.Sprintf("Nothing runs it yet. Add it to .agnt.kdl: mocks { services { %s { file %q } } }, then run `agnt allow` (the .agnt.kdl change needs approval; edits to the JSON file later do not). Point the app at AGNT_MOCK_%s_URL in place of %s.",
		in.Name, filepath.ToSlash(rel), strings.ToUpper(strings.ReplaceAll(in.Name, "-", "_")), originLabel(origin))
	if len(res.Redacted) == 0 {
		res.Redacted = nil
	}
	return res, nil
}

func originLabel(o string) string {
	if o == "app" {
		return "the app's own API"
	}
	return o
}

// scenarioExchanges reads a scenario's data calls, redacting the scenario
// again with the built-in rules on.
func scenarioExchanges(sc *replaytest.Scenario, rules replaytest.RedactRules, counts map[string]int) ([]exchange, []string) {
	rules.DefaultsOff = false
	for k, v := range replaytest.Redact(sc, rules) {
		counts[k] += v
	}
	var out []exchange
	var incomplete []string
	if c := sc.Completeness; c != nil {
		if c.CallsDropped > 0 {
			incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d calls over its cap", c.CallsDropped))
		}
		if c.BodiesDropped > 0 {
			incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d response bodies over its budget", c.BodiesDropped))
		}
		if c.InFlight > 0 {
			incomplete = append(incomplete, fmt.Sprintf("%d calls were still in flight when it stopped", c.InFlight))
		}
		if c.LogOnly {
			incomplete = append(incomplete, "it was made from the traffic log, which keeps at most 10KB of each body")
		}
	}
	for _, r := range sc.Recordings {
		if r.Kind == replaytest.KindDocument {
			continue // a page, not an API call
		}
		e := exchange{origin: r.Match.Origin, method: r.Match.Method, path: r.Match.Path, query: r.Match.Query,
			reqBody: r.RequestBody, status: r.Status, headers: r.Headers, body: sc.Blobs[r.BodyRef],
			binary: r.BodyEncoding == "base64", cut: r.Truncated, broken: r.Unreplayable, hits: max(r.Hits, 1)}
		e.ctype = headerGet(r.Headers, "Content-Type")
		out = append(out, e)
	}
	return out, incomplete
}

// flowExchanges reads a flow recording's calls (saved already redacted; done
// again with the built-in rules on).
func flowExchanges(s *flowhistory.Saved, rules replaytest.RedactRules, counts map[string]int) ([]exchange, []string) {
	rec := s.Recording
	var incomplete []string
	if rec.CallsDropped > 0 {
		incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d calls over its cap", rec.CallsDropped))
	}
	if rec.BodiesDropped > 0 {
		incomplete = append(incomplete, fmt.Sprintf("the recording dropped %d response bodies over its budget", rec.BodiesDropped))
	}
	sc := replaytest.Scenario{Blobs: map[string]string{}}
	for i, c := range rec.Calls {
		if c.Kind != "call" {
			continue
		}
		u, err := url.Parse(c.URL)
		if err != nil {
			continue
		}
		ref := strconv.Itoa(i)
		sc.Blobs[ref] = c.Body
		sc.Recordings = append(sc.Recordings, replaytest.Recording{Match: replaytest.MatchKey{Method: c.Method, Path: replaytest.TemplatePath(u.EscapedPath()), Query: u.Query()},
			RequestBody: c.RequestBody, Status: c.Status, Headers: map[string]string{"Content-Type": c.ContentType}, BodyRef: ref, Truncated: c.BodyTruncated})
		if c.BodyDropped {
			sc.Recordings[len(sc.Recordings)-1].Unreplayable = "its body was not kept (over the recording's budget)"
		}
	}
	rules.DefaultsOff = false
	for k, v := range replaytest.Redact(&sc, rules) {
		counts[k] += v
	}
	var out []exchange
	for _, r := range sc.Recordings {
		out = append(out, exchange{method: r.Match.Method, path: r.Match.Path, query: r.Match.Query, reqBody: r.RequestBody,
			status: r.Status, headers: r.Headers, ctype: r.Headers["Content-Type"], body: sc.Blobs[r.BodyRef],
			cut: r.Truncated, broken: r.Unreplayable, hits: 1})
	}
	return out, incomplete
}

func headerGet(h map[string]string, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

// pathParams turns a templated path (/v1/items/:id/parts/:id) into a route
// path with distinct names (/v1/items/:id/parts/:id2).
func pathParams(p string) string {
	segs := strings.Split(p, "/")
	n := 0
	for i, s := range segs {
		if strings.HasPrefix(s, ":") {
			n++
			name := strings.TrimPrefix(s, ":")
			if name == "" || name == "jwt" {
				name = "id"
			}
			if n > 1 {
				name += strconv.Itoa(n)
			}
			segs[i] = ":" + name
		}
	}
	return strings.Join(segs, "/")
}

type answerKey struct{ status, body, headers string }

// buildRoutes groups calls by method and path and works out what tells their
// answers apart: one answer, a query value, a body field, or the order.
func buildRoutes(calls []exchange) (routes []customRoute, left []string, droppedHeaders []string) {
	type group struct {
		method, path string
		calls        []exchange
	}
	var order []string
	groups := map[string]*group{}
	dropped := map[string]bool{}
	for _, e := range calls {
		what := e.method + " " + e.path
		switch {
		case e.broken != "":
			left = append(left, what+": "+e.broken)
			continue
		case e.cut:
			left = append(left, what+": the recorded body is not the whole response")
			continue
		case e.binary:
			left = append(left, what+": the body is binary, which a mock file cannot hold")
			continue
		case !slices.Contains(methods, strings.ToUpper(e.method)):
			left = append(left, what+": a mock answers "+strings.Join(methods, ", ")+" only")
			continue
		}
		k := strings.ToUpper(e.method) + " " + pathParams(e.path)
		if groups[k] == nil {
			groups[k] = &group{method: strings.ToUpper(e.method), path: pathParams(e.path)}
			order = append(order, k)
		}
		groups[k].calls = append(groups[k].calls, e)
	}
	for _, k := range order {
		g := groups[k]
		answers := make([]customAnswer, len(g.calls))
		keys := make([]answerKey, len(g.calls))
		for i, e := range g.calls {
			answers[i] = recordedAnswer(e, dropped)
			keys[i] = answerKey{strconv.Itoa(answers[i].Status), string(jsonBytes(answers[i].Body)), string(jsonBytes(answers[i].Headers))}
		}
		distinct := map[answerKey]bool{}
		for _, ak := range keys {
			distinct[ak] = true
		}
		base := customRoute{Method: g.method, Path: g.path}
		if len(distinct) == 1 {
			r := base
			r.customAnswer = answers[0]
			routes = append(routes, r)
			continue
		}
		if field, vals := splitBy(g.calls, keys, queryValue); field != "" {
			routes = append(routes, conditional(base, g.calls, answers, vals, func(r *customRoute, v string) {
				r.When = &customWhen{Query: map[string]string{field: v}}
			})...)
			continue
		}
		if field, vals := splitBy(g.calls, keys, bodyValue); field != "" {
			routes = append(routes, conditional(base, g.calls, answers, vals, func(r *customRoute, v string) {
				var x any
				_ = json.Unmarshal([]byte(v), &x)
				r.When = &customWhen{Body: map[string]any{field: x}}
			})...)
			continue
		}
		// Nothing in the request tells them apart: answer in recorded order,
		// a call recorded twice in a row taking two turns, the last repeating.
		r := base
		for i, a := range answers {
			for range min(g.calls[i].hits, 20) {
				r.Responses = append(r.Responses, a)
			}
		}
		routes = append(routes, r)
	}
	for h := range dropped {
		droppedHeaders = append(droppedHeaders, h)
	}
	sort.Strings(droppedHeaders)
	return routes, left, droppedHeaders
}

func conditional(base customRoute, calls []exchange, answers []customAnswer, vals []string, set func(*customRoute, string)) []customRoute {
	var out []customRoute
	done := map[string]bool{}
	for i := range calls {
		if done[vals[i]] {
			continue
		}
		done[vals[i]] = true
		r := base
		r.customAnswer = answers[i]
		set(&r, vals[i])
		out = append(out, r)
	}
	return out
}

// volatileField names fields whose values change on every call (a cache
// buster, a time, a request id, a nonce): they would split recorded calls
// into routes no later request ever matches.
var volatileField = regexp.MustCompile(`(?i)^(_|t|ts|cb|v|ver|version|rev|time|timestamp|date|now|nonce|.*nonce|id|.*[_-]id|.*Id|.*ID|request.?id|trace.?id|idempotency.?key|.*_at|.*At)$`)

// splitBy finds a field whose value, in every call, decides the answer: each
// value always gets the same answer and each answer comes from one value, so
// the routes it writes are the recording's answers, one each. Redacted values
// and volatile fields never decide.
func splitBy(calls []exchange, keys []answerKey, value func(exchange, string) (string, bool)) (string, []string) {
	answers := map[answerKey]bool{}
	for _, k := range keys {
		answers[k] = true
	}
	cands := map[string]bool{}
	for _, e := range calls {
		for _, f := range fieldsOf(e, value) {
			if !volatileField.MatchString(f) {
				cands[f] = true
			}
		}
	}
	names := make([]string, 0, len(cands))
	for f := range cands {
		names = append(names, f)
	}
	sort.Strings(names)
	for _, f := range names {
		vals := make([]string, len(calls))
		byVal := map[string]answerKey{}
		ok := true
		for i, e := range calls {
			v, has := value(e, f)
			if !has || strings.Contains(v, "[redacted") || strings.Contains(v, "agnt-redacted") {
				ok = false
				break
			}
			if prev, seen := byVal[v]; seen && prev != keys[i] {
				ok = false
				break
			}
			byVal[v], vals[i] = keys[i], v
		}
		if ok && len(byVal) == len(answers) {
			return f, vals
		}
	}
	return "", nil
}

func fieldsOf(e exchange, value func(exchange, string) (string, bool)) []string {
	var out []string
	if _, ok := value(e, "\x00query"); ok {
		for k := range e.query {
			out = append(out, k)
		}
		return out
	}
	var m map[string]any
	if json.Unmarshal([]byte(e.reqBody), &m) == nil {
		for k, v := range m {
			switch v.(type) {
			case string, float64, bool:
				out = append(out, k)
			}
		}
	}
	return out
}

func queryValue(e exchange, k string) (string, bool) {
	if k == "\x00query" {
		return "", true
	}
	v, ok := e.query[k]
	if !ok || len(v) != 1 {
		return "", false
	}
	return v[0], true
}

func bodyValue(e exchange, k string) (string, bool) {
	if k == "\x00query" {
		return "", false
	}
	var m map[string]any
	if json.Unmarshal([]byte(e.reqBody), &m) != nil {
		return "", false
	}
	v, ok := m[k]
	if !ok {
		return "", false
	}
	switch v.(type) {
	case string, float64, bool:
		return string(jsonBytes(v)), true
	}
	return "", false
}

// recordedAnswer turns one call's response into a mock answer: JSON stays
// JSON, a value the request sent becomes a placeholder, and any "{{" in the
// recorded text is escaped so it is not read as one.
func recordedAnswer(e exchange, dropped map[string]bool) customAnswer {
	a := customAnswer{Status: e.status, Headers: map[string]string{}}
	if a.Status < 200 || a.Status > 599 {
		a.Status = 200
	}
	for k, v := range e.headers {
		ck := http.CanonicalHeaderKey(k)
		if !keptHeaders[ck] || v == "" {
			dropped[ck] = true
			continue
		}
		a.Headers[ck] = escapeTemplates(v)
	}
	if len(a.Headers) == 0 {
		a.Headers = nil
	}
	if e.body == "" {
		return a
	}
	var reqFields map[string]any
	_ = json.Unmarshal([]byte(e.reqBody), &reqFields)
	var doc any
	if strings.Contains(strings.ToLower(e.ctype), "json") && json.Unmarshal([]byte(e.body), &doc) == nil {
		// The Content-Type comes from the body being JSON.
		delete(a.Headers, "Content-Type")
		if len(a.Headers) == 0 {
			a.Headers = nil
		}
		a.Body = templateEchoes(escapeAll(doc), reqFields)
		if a.Body == nil {
			a.Body = map[string]any{} // a JSON null: answer an empty object rather than nothing
		}
		return a
	}
	if a.Headers == nil {
		a.Headers = map[string]string{}
	}
	if a.Headers["Content-Type"] == "" {
		a.Headers["Content-Type"] = orDefault(e.ctype, "text/plain; charset=utf-8")
	}
	a.Body = escapeTemplates(e.body)
	return a
}

// echoMin is the shortest request value that becomes a placeholder: shorter
// ones ("1", "yes") match by chance.
const echoMin = 4

func templateEchoes(v any, req map[string]any) any {
	if len(req) == 0 {
		return v
	}
	echo := map[string]string{}
	for k, x := range req {
		if s, ok := x.(string); ok && len(s) >= echoMin && !strings.Contains(s, "redacted") && tmplName.MatchString(k) {
			echo[s] = "{{body." + k + "}}"
		}
	}
	var walk func(any) any
	walk = func(v any) any {
		switch t := v.(type) {
		case string:
			if p, ok := echo[t]; ok {
				return p
			}
		case map[string]any:
			for k, x := range t {
				t[k] = walk(x)
			}
		case []any:
			for i, x := range t {
				t[i] = walk(x)
			}
		}
		return v
	}
	return walk(v)
}

var tmplName = regexp.MustCompile(`^[\w-]+$`)

// escapeTemplates keeps recorded text literal: "{{" would start a placeholder.
func escapeTemplates(s string) string {
	return strings.ReplaceAll(s, "{{", "{{literal.open}}")
}

func escapeAll(v any) any {
	switch t := v.(type) {
	case string:
		return escapeTemplates(t)
	case map[string]any:
		m := make(map[string]any, len(t))
		for k, x := range t {
			m[k] = escapeAll(x)
		}
		return m
	case []any:
		for i, x := range t {
			t[i] = escapeAll(x)
		}
		return t
	}
	return v
}

// emails replaces each email address with a synthetic one, the same address
// always becoming the same one, so a recorded flow stays consistent.
type emails struct {
	seen   map[string]string
	counts map[string]int
}

var emailRe = regexp.MustCompile(`[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}`)

func emailMapper(counts map[string]int) *emails {
	return &emails{seen: map[string]string{}, counts: counts}
}

func (m *emails) text(s string) string {
	return emailRe.ReplaceAllStringFunc(s, func(a string) string {
		la := strings.ToLower(a)
		if strings.HasSuffix(la, "@example.com") || strings.HasSuffix(la, ".example.com") {
			return a
		}
		if r, ok := m.seen[la]; ok {
			return r
		}
		r := fmt.Sprintf("user%d@example.com", len(m.seen)+1)
		m.seen[la] = r
		m.counts["email"]++
		return r
	})
}

func (m *emails) value(v any) any {
	switch t := v.(type) {
	case string:
		return m.text(t)
	case map[string]any:
		for k, x := range t {
			t[k] = m.value(x)
		}
	case []any:
		for i, x := range t {
			t[i] = m.value(x)
		}
	}
	return v
}

func (m *emails) answer(a customAnswer) customAnswer {
	a.Body = m.value(a.Body)
	for k, v := range a.Headers {
		a.Headers[k] = m.text(v)
	}
	return a
}

func (m *emails) route(r customRoute) customRoute {
	r.customAnswer = m.answer(r.customAnswer)
	for i := range r.Responses {
		r.Responses[i] = m.answer(r.Responses[i])
	}
	if r.When != nil {
		for k, v := range r.When.Query {
			r.When.Query[k] = m.text(v)
		}
		for k, v := range r.When.Body {
			r.When.Body[k] = m.value(v)
		}
	}
	return r
}
